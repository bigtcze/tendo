package email

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/smtp"
	"net/textproto"
	"strconv"
	"strings"
	"time"
)

const (
	// dialTimeout bounds the TCP connect and, for implicit TLS, its handshake.
	dialTimeout = 10 * time.Second
	// sendTimeout bounds one whole delivery, from connect to the DATA reply.
	sendTimeout = 60 * time.Second
	// quitTimeout bounds the goodbye after the server accepted the message.
	quitTimeout = 5 * time.Second
)

var (
	errUnexpectedReply = errors.New("unexpected reply")
	errNoSTARTTLS      = errors.New("server does not offer STARTTLS")
	errNoPlainAuth     = errors.New("server does not offer AUTH PLAIN")
	errPlaintextAuth   = errors.New("credentials require an encrypted connection")
)

// Error reports one failed delivery stage. Code is the SMTP reply code when the
// server rejected a command (0 otherwise), so a caller can tell a temporary 4xx
// from a permanent 5xx. Server reply text, recipients, subjects, bodies and
// credentials never appear in an Error. Err keeps only non-secret causes such as
// dial, TLS, certificate and context errors, and is available through Unwrap.
type Error struct {
	Stage string
	Code  int
	Err   error
}

func (e *Error) Error() string {
	msg := "smtp " + e.Stage + " failed"
	if e.Code != 0 {
		msg += " with reply code " + strconv.Itoa(e.Code)
	}
	if e.Err != nil {
		msg += ": " + e.Err.Error()
	}
	return msg
}

func (e *Error) Unwrap() error { return e.Err }

// Sender delivers single-recipient messages through one SMTP server. Each Send
// opens its own connection; nothing is kept between messages.
type Sender struct {
	settings SMTPSettings
	// roots overrides the system certificate pool. Only tests set it, to trust
	// a generated test certificate; production always verifies against system roots.
	roots *x509.CertPool
	// The timeouts are the constants above; only tests shorten them.
	dialTimeout, sendTimeout, quitTimeout time.Duration
}

// NewSender returns a Sender for settings that config validation has accepted.
func NewSender(settings SMTPSettings) *Sender {
	return &Sender{settings: settings, dialTimeout: dialTimeout, sendTimeout: sendTimeout, quitTimeout: quitTimeout}
}

// Send builds the message from the configured sender and delivers it to msg.To.
// The whole delivery is bounded by sendTimeout and stops when ctx is done.
//
// After the server accepts the DATA body, the message is delivered. A failure in
// QUIT or the close that follows is ignored on purpose: reporting it would make
// the caller retry and send a duplicate.
func (s *Sender) Send(ctx context.Context, msg Message) error {
	raw, err := buildMessage(s.settings, msg, time.Now())
	if err != nil {
		return &Error{Stage: "message", Err: err}
	}
	ctx, cancel := context.WithTimeout(ctx, s.sendTimeout)
	defer cancel()
	return s.deliver(ctx, msg.To, raw)
}

func (s *Sender) deliver(ctx context.Context, to string, raw []byte) error {
	conn, secure, err := s.connect(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close() }()
	// Closing the raw connection unblocks any pending read or write, including
	// one in the TLS layer, when ctx ends early. The deadline bounds the rest.
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}
	client, err := smtp.NewClient(conn, s.settings.Host)
	if err != nil {
		return stageError(ctx, "greeting", err)
	}
	defer func() { _ = client.Close() }()

	from := s.settings.FromAddress
	if err := client.Hello(from[strings.LastIndexByte(from, '@')+1:]); err != nil {
		return stageError(ctx, "ehlo", err)
	}
	if s.settings.Security == SecurityStartTLS {
		if err := s.startTLS(ctx, client); err != nil {
			return err
		}
		secure = true
	}
	if s.settings.Username != "" {
		if err := s.authenticate(ctx, client, secure); err != nil {
			return err
		}
	}
	if err := s.transfer(ctx, client, to, raw); err != nil {
		return err
	}
	// Accepted: from here on the message counts as delivered. See Send.
	_ = conn.SetDeadline(time.Now().Add(s.quitTimeout))
	_ = client.Quit()
	return nil
}

// connect opens the TCP connection, performing the TLS handshake first for
// implicit TLS. It reports whether the connection is already encrypted.
func (s *Sender) connect(ctx context.Context) (net.Conn, bool, error) {
	addr := net.JoinHostPort(s.settings.Host, strconv.Itoa(s.settings.Port))
	// The dial timeout covers the TCP connect and, for implicit TLS, the handshake.
	dialCtx, cancel := context.WithTimeout(ctx, s.dialTimeout)
	defer cancel()
	if s.settings.Security == SecurityTLS {
		tlsDialer := &tls.Dialer{Config: s.tlsConfig()}
		conn, err := tlsDialer.DialContext(dialCtx, "tcp", addr)
		if err != nil {
			return nil, false, stageError(ctx, "connect", err)
		}
		return conn, true, nil
	}
	var dialer net.Dialer
	conn, err := dialer.DialContext(dialCtx, "tcp", addr)
	if err != nil {
		return nil, false, stageError(ctx, "connect", err)
	}
	return conn, false, nil
}

// startTLS upgrades the connection. It refuses a server that does not advertise
// STARTTLS, so nothing (including credentials) is sent in plaintext.
func (s *Sender) startTLS(ctx context.Context, client *smtp.Client) error {
	if ok, _ := client.Extension("STARTTLS"); !ok {
		return &Error{Stage: "starttls", Err: errNoSTARTTLS}
	}
	return stageError(ctx, "starttls", client.StartTLS(s.tlsConfig()))
}

// authenticate sends AUTH PLAIN. The check on secure is enforced here, not only
// in the configuration, because smtp.PlainAuth permits plaintext to localhost.
func (s *Sender) authenticate(ctx context.Context, client *smtp.Client, secure bool) error {
	if !secure {
		return &Error{Stage: "auth", Err: errPlaintextAuth}
	}
	ok, mechanisms := client.Extension("AUTH")
	if !ok || !offersMechanism(mechanisms, "PLAIN") {
		return &Error{Stage: "auth", Err: errNoPlainAuth}
	}
	auth := smtp.PlainAuth("", s.settings.Username, s.settings.Password, s.settings.Host)
	return stageError(ctx, "auth", client.Auth(auth))
}

// transfer sends the envelope and the DATA body. The only errors it returns are
// ones before the server accepts the body.
func (s *Sender) transfer(ctx context.Context, client *smtp.Client, to string, raw []byte) error {
	if err := client.Mail(s.settings.FromAddress); err != nil {
		return stageError(ctx, "mail", err)
	}
	if err := client.Rcpt(to); err != nil {
		return stageError(ctx, "rcpt", err)
	}
	return stageError(ctx, "data", writeData(client, raw))
}

// writeData sends the body. On a write error it returns without closing the
// writer, because Close would end the DATA section and deliver a truncated message.
func writeData(client *smtp.Client, raw []byte) error {
	w, err := client.Data()
	if err != nil {
		return err
	}
	if _, err := w.Write(raw); err != nil {
		return err
	}
	return w.Close()
}

func (s *Sender) tlsConfig() *tls.Config {
	return &tls.Config{
		ServerName: s.settings.Host,
		MinVersion: tls.VersionTLS12,
		RootCAs:    s.roots,
	}
}

// stageError classifies a failure from one stage. An SMTP reply keeps only its
// code, so the server's text (which can echo addresses or content) is dropped.
// A protocol error is reported without its text. Other errors come from the
// network, TLS, or the context, and their text carries no secret.
func stageError(ctx context.Context, stage string, err error) error {
	if err == nil {
		return nil
	}
	var reply *textproto.Error
	if errors.As(err, &reply) {
		return &Error{Stage: stage, Code: reply.Code}
	}
	if ctx.Err() != nil {
		return &Error{Stage: stage, Err: ctx.Err()}
	}
	// The socket deadline is set from the context deadline, so it can fire a moment
	// before the context timer marks ctx done. Report that as the deadline.
	var netErr net.Error
	if _, hasDeadline := ctx.Deadline(); hasDeadline && errors.As(err, &netErr) && netErr.Timeout() {
		return &Error{Stage: stage, Err: context.DeadlineExceeded}
	}
	var protocol textproto.ProtocolError
	if errors.As(err, &protocol) {
		return &Error{Stage: stage, Err: errUnexpectedReply}
	}
	return &Error{Stage: stage, Err: err}
}

func offersMechanism(advertised, want string) bool {
	for _, mechanism := range strings.Fields(advertised) {
		if strings.EqualFold(mechanism, want) {
			return true
		}
	}
	return false
}
