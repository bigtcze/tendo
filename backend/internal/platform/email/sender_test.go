package email

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"io"
	"math/big"
	"mime"
	"mime/multipart"
	"net"
	"net/mail"
	"net/textproto"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeSMTP is an in-process SMTP server on 127.0.0.1 for transport tests. It
// records the commands and the DATA body that it accepted, and it can be set to
// misbehave at one named stage. It is a test double of the wire protocol only.
type fakeSMTP struct {
	t        *testing.T
	ln       net.Listener
	tlsCfg   *tls.Config
	implicit bool

	// Behavior, set before the first connection.
	noSTARTTLS  bool
	authMechs   string
	rejectStage string // "auth", "mail", "rcpt", "data" or "body"
	replyCode   int    // code for the rejectStage reply
	replyText   string
	greeting    string
	stall       bool
	stallQuit   bool
	failQuit    bool
	noAuth      bool
	// authBeforeTLS also advertises AUTH on an unencrypted connection.
	authBeforeTLS bool

	connected chan struct{} // closed when the first client connects

	once     sync.Once
	first    sync.Once
	mu       sync.Mutex
	commands []string
	data     []byte
	accepted bool
	authLine string
}

// newFakeSMTP starts the server with a certificate for localhost and returns
// it together with the root pool a client must trust.
func newFakeSMTP(t *testing.T, implicit bool) (*fakeSMTP, *x509.CertPool) {
	t.Helper()
	cert, pool := testCertificate(t, "localhost")
	plain, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeSMTP{t: t, ln: plain, implicit: implicit, tlsCfg: &tls.Config{Certificates: []tls.Certificate{cert}}, authMechs: "PLAIN LOGIN", greeting: "220 fake.test ESMTP", connected: make(chan struct{})}
	if implicit {
		f.ln = tls.NewListener(plain, f.tlsCfg)
	}
	t.Cleanup(func() { _ = f.ln.Close() })
	return f, pool
}

// start begins serving. Tests call it after configuring the behavior fields, so
// the goroutine that reads them starts after those writes.
func (f *fakeSMTP) start() {
	f.once.Do(func() { go f.serve() })
}

func (f *fakeSMTP) port() int { return f.ln.Addr().(*net.TCPAddr).Port }

func (f *fakeSMTP) serve() {
	for {
		conn, err := f.ln.Accept()
		if err != nil {
			return
		}
		f.first.Do(func() { close(f.connected) })
		go f.handle(conn)
	}
}

func (f *fakeSMTP) handle(conn net.Conn) {
	defer func() { _ = conn.Close() }()
	if f.stall {
		// Never send the greeting: the client must give up on its deadline.
		<-f.t.Context().Done()
		return
	}
	r := bufio.NewReader(conn)
	w := func(line string) { _, _ = conn.Write([]byte(line + "\r\n")) }
	w(f.greeting)
	tlsOn := f.implicit
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		line = strings.TrimRight(line, "\r\n")
		f.record(line)
		cmd, arg, _ := strings.Cut(line, " ")
		switch strings.ToUpper(cmd) {
		case "EHLO", "HELO":
			w("250-fake.test")
			if !tlsOn && !f.noSTARTTLS {
				w("250-STARTTLS")
			}
			if (tlsOn || f.authBeforeTLS) && !f.noAuth {
				w("250-AUTH " + f.authMechs)
			}
			w("250 SIZE 1000000")
		case "STARTTLS":
			w("220 ready")
			tc := tls.Server(conn, f.tlsCfg)
			if err := tc.Handshake(); err != nil {
				return
			}
			conn, tlsOn = tc, true
			r = bufio.NewReader(conn)
			w = func(line string) { _, _ = conn.Write([]byte(line + "\r\n")) }
		case "AUTH":
			f.mu.Lock()
			f.authLine = arg
			f.mu.Unlock()
			if f.rejectStage == "auth" {
				w(strconv.Itoa(f.replyCode) + " " + f.replyText)
				continue
			}
			w("235 authenticated")
		case "MAIL":
			if f.rejectStage == "mail" {
				w(strconv.Itoa(f.replyCode) + " " + f.replyText)
				continue
			}
			w("250 ok")
		case "RCPT":
			if f.rejectStage == "rcpt" {
				w(strconv.Itoa(f.replyCode) + " " + f.replyText)
				continue
			}
			w("250 ok")
		case "DATA":
			if f.rejectStage == "data" {
				w(strconv.Itoa(f.replyCode) + " " + f.replyText)
				continue
			}
			w("354 go ahead")
			body := readDotBody(r)
			if f.rejectStage == "body" {
				w(strconv.Itoa(f.replyCode) + " " + f.replyText)
				continue
			}
			f.mu.Lock()
			f.data, f.accepted = body, true
			f.mu.Unlock()
			w("250 queued " + f.replyText)
		case "QUIT":
			if f.stallQuit {
				<-f.t.Context().Done()
				return
			}
			if f.failQuit {
				_ = conn.Close()
				return
			}
			w("221 bye")
			return
		default:
			w("502 unimplemented")
		}
	}
}

func readDotBody(r *bufio.Reader) []byte {
	var body []byte
	for {
		line, err := r.ReadString('\n')
		if err != nil || line == ".\r\n" {
			return body
		}
		body = append(body, line...)
	}
}

func (f *fakeSMTP) record(line string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.commands = append(f.commands, line)
}

func (f *fakeSMTP) sawCommand(prefix string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, c := range f.commands {
		if strings.HasPrefix(strings.ToUpper(c), prefix) {
			return true
		}
	}
	return false
}

// testCertificate returns a leaf for name, valid now, and a pool that trusts it.
func testCertificate(t *testing.T, name string) (tls.Certificate, *x509.CertPool) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: name},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		DNSNames: []string{name}, KeyUsage: x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(leaf)
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	pair, err := tls.X509KeyPair(
		pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}),
		pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER}))
	if err != nil {
		t.Fatal(err)
	}
	return pair, pool
}

func settingsFor(f *fakeSMTP, security Security) SMTPSettings {
	return SMTPSettings{
		Host: "localhost", Port: f.port(), Security: security,
		Username: "mailer", Password: "pw-sentinel",
		FromAddress: "noreply@example.test", FromName: "Tendo",
	}
}

func testMessage(text string) Message {
	return Message{To: "member@example.test", Subject: "Hello", Text: "plain " + text, HTML: "<p>html " + text + "</p>"}
}

// sendWith runs one delivery through the given fake server and trust pool.
func sendWith(t *testing.T, f *fakeSMTP, s SMTPSettings, pool *x509.CertPool, msg Message) error {
	t.Helper()
	f.start()
	sender := NewSender(s)
	sender.roots = pool
	return sender.Send(t.Context(), msg)
}

// assertAlternatives parses the multipart body and requires exactly the text
// part followed by the HTML part.
func assertAlternatives(t *testing.T, msg *mail.Message, text, html string) {
	t.Helper()
	mediaType, params, err := mime.ParseMediaType(msg.Header.Get("Content-Type"))
	if err != nil || mediaType != "multipart/alternative" {
		t.Fatalf("Content-Type=%q err=%v", mediaType, err)
	}
	parts := multipart.NewReader(msg.Body, params["boundary"])
	for _, want := range []struct{ contentType, body string }{
		{"text/plain; charset=UTF-8", text}, {"text/html; charset=UTF-8", html},
	} {
		part, err := parts.NextPart()
		if err != nil {
			t.Fatal(err)
		}
		// NextPart decodes quoted-printable.
		body, err := io.ReadAll(part)
		if err != nil || part.Header.Get("Content-Type") != want.contentType || string(body) != want.body {
			t.Fatalf("part %v body=%q err=%v", part.Header, body, err)
		}
	}
	if _, err := parts.NextPart(); !errors.Is(err, io.EOF) {
		t.Fatalf("after the HTML part: %v, want EOF", err)
	}
}

func TestSendSTARTTLSWithAuthDeliversParseableMessage(t *testing.T) {
	f, pool := newFakeSMTP(t, false)
	if err := sendWith(t, f, settingsFor(f, SecurityStartTLS), pool, testMessage("body – č")); err != nil {
		t.Fatal(err)
	}
	if !f.accepted {
		t.Fatal("server did not accept the message")
	}
	if !f.sawCommand("STARTTLS") || !f.sawCommand("AUTH") {
		t.Fatalf("commands=%v, want STARTTLS and AUTH", f.commands)
	}
	msg, err := mail.ReadMessage(strings.NewReader(string(f.data)))
	if err != nil {
		t.Fatal(err)
	}
	if msg.Header.Get("To") != "member@example.test" || msg.Header.Get("Auto-Submitted") != "auto-generated" {
		t.Fatalf("headers=%v", msg.Header)
	}
	if !strings.Contains(msg.Header.Get("Message-Id"), "@example.test>") {
		t.Fatalf("Message-ID=%q", msg.Header.Get("Message-Id"))
	}
	assertAlternatives(t, msg, "plain body – č", "<p>html body – č</p>")
}

func TestSendImplicitTLSDelivers(t *testing.T) {
	f, pool := newFakeSMTP(t, true)
	if err := sendWith(t, f, settingsFor(f, SecurityTLS), pool, testMessage("body")); err != nil {
		t.Fatal(err)
	}
	if !f.accepted {
		t.Fatal("server did not accept the message")
	}
}

func TestSendPlaintextRelayWithoutCredentials(t *testing.T) {
	f, pool := newFakeSMTP(t, false)
	f.noSTARTTLS = true
	s := settingsFor(f, SecurityNone)
	s.Username, s.Password = "", ""
	if err := sendWith(t, f, s, pool, testMessage("body")); err != nil {
		t.Fatal(err)
	}
	if f.sawCommand("AUTH") || f.sawCommand("STARTTLS") {
		t.Fatalf("plaintext relay sent %v", f.commands)
	}
	if !f.accepted {
		t.Fatal("server did not accept the message")
	}
}

// Each case must refuse before MAIL and before any AUTH line.
func TestSendRefusesBeforeEnvelopeWhenTransportIsUnsafe(t *testing.T) {
	for _, tc := range []struct {
		name     string
		security Security
		mutate   func(*fakeSMTP)
		want     string
	}{
		{"STARTTLS not advertised", SecurityStartTLS, func(f *fakeSMTP) { f.noSTARTTLS, f.authBeforeTLS = true, true }, "starttls"},
		{"AUTH not offered over TLS", SecurityTLS, func(f *fakeSMTP) { f.noAuth = true }, "auth"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f, pool := newFakeSMTP(t, tc.security == SecurityTLS)
			tc.mutate(f)
			err := sendWith(t, f, settingsFor(f, tc.security), pool, testMessage("body"))
			var se *Error
			if !errors.As(err, &se) || se.Stage != tc.want {
				t.Fatalf("err=%v, want stage %s", err, tc.want)
			}
			if f.sawCommand("MAIL") || f.sawCommand("AUTH") || f.accepted {
				t.Fatalf("commands after refusal: %v", f.commands)
			}
		})
	}
}

func TestSendRefusesUntrustedCertificate(t *testing.T) {
	for _, security := range []Security{SecurityStartTLS, SecurityTLS} {
		t.Run(string(security), func(t *testing.T) {
			f, _ := newFakeSMTP(t, security == SecurityTLS)
			_, otherPool := testCertificate(t, "other.test")
			err := sendWith(t, f, settingsFor(f, security), otherPool, testMessage("body"))
			var x509Err x509.UnknownAuthorityError
			if !errors.As(err, &x509Err) {
				t.Fatalf("err=%v, want x509 unknown authority", err)
			}
			if f.sawCommand("AUTH") || f.sawCommand("MAIL") {
				t.Fatal("sent credentials or envelope after failed verification")
			}
		})
	}
}

func TestSendRefusesHostnameMismatch(t *testing.T) {
	for _, security := range []Security{SecurityStartTLS, SecurityTLS} {
		t.Run(string(security), func(t *testing.T) {
			f, pool := newFakeSMTP(t, security == SecurityTLS)
			s := settingsFor(f, security)
			s.Host = "127.0.0.1" // the certificate is issued for localhost only
			err := sendWith(t, f, s, pool, testMessage("body"))
			var hostErr x509.HostnameError
			if !errors.As(err, &hostErr) {
				t.Fatalf("err=%v, want hostname error", err)
			}
			if f.sawCommand("AUTH") || f.sawCommand("MAIL") {
				t.Fatal("sent credentials or envelope after hostname mismatch")
			}
		})
	}
}

// A malformed reply can carry arbitrary server text, which must not surface.
func TestSendMalformedReplyIsRedacted(t *testing.T) {
	f, pool := newFakeSMTP(t, false)
	f.greeting = "reply-sentinel member@example.test"
	err := sendWith(t, f, settingsFor(f, SecurityStartTLS), pool, testMessage("body"))
	if !errors.Is(err, errUnexpectedReply) || strings.Contains(err.Error(), "sentinel") || strings.Contains(err.Error(), "member@") {
		t.Fatalf("err=%v, want an unexpected reply without its text", err)
	}
}

// A reply's text can echo the recipient or content, so it must never surface.
func TestSendRejectionExposesOnlyReplyCode(t *testing.T) {
	const echoed = "echo member@example.test Subject Hello plain private-body"
	for _, tc := range []struct {
		reject, stage string
		code          int
	}{
		{"auth", "auth", 535}, {"mail", "mail", 451}, {"rcpt", "rcpt", 550}, {"data", "data", 451}, {"body", "data", 554},
	} {
		t.Run(tc.reject, func(t *testing.T) {
			f, pool := newFakeSMTP(t, false)
			f.rejectStage, f.replyCode, f.replyText = tc.reject, tc.code, echoed
			err := sendWith(t, f, settingsFor(f, SecurityStartTLS), pool, testMessage("private-body"))
			var se *Error
			if !errors.As(err, &se) {
				t.Fatalf("err=%v, want *Error", err)
			}
			if se.Stage != tc.stage || se.Code != tc.code {
				t.Fatalf("stage=%s code=%d, want %s %d", se.Stage, se.Code, tc.stage, tc.code)
			}
			var reply *textproto.Error
			if errors.As(err, &reply) {
				t.Fatal("server reply is reachable through the wrapper")
			}
			for _, leak := range []string{echoed, "member@example.test", "private-body", "Hello", "pw-sentinel", "mailer"} {
				if strings.Contains(err.Error(), leak) {
					t.Fatalf("error leaked %q: %v", leak, err)
				}
			}
		})
	}
}

// A server that never answers must not hold the send past the sender's own
// limits: the dial timeout covers an implicit TLS handshake, the send timeout
// everything after the connect. The later caller deadline only keeps a missing
// limit from hanging the suite; the elapsed check then fails.
func TestSendStalledServerIsBounded(t *testing.T) {
	for _, tc := range []struct {
		security Security
		stage    string
		shorten  func(*Sender)
	}{
		{SecurityTLS, "connect", func(s *Sender) { s.dialTimeout = 50 * time.Millisecond }},
		{SecurityStartTLS, "greeting", func(s *Sender) { s.sendTimeout = time.Second }},
	} {
		t.Run(tc.stage, func(t *testing.T) {
			f, pool := newFakeSMTP(t, tc.security == SecurityTLS)
			f.stall = true
			f.start()
			s := settingsFor(f, tc.security)
			s.Host = "127.0.0.1" // localhost may try ::1 first, whose refusal can win over the timeout
			sender := NewSender(s)
			sender.roots = pool
			tc.shorten(sender)
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			start := time.Now()
			err := sender.Send(ctx, testMessage("body"))
			var se *Error
			if !errors.As(err, &se) || se.Stage != tc.stage || !errors.Is(err, context.DeadlineExceeded) {
				t.Fatalf("err=%v, want deadline exceeded at %s", err, tc.stage)
			}
			if elapsed := time.Since(start); elapsed > 5*time.Second {
				t.Fatalf("stalled send took %s", elapsed)
			}
		})
	}
}

// After acceptance a server that hangs on QUIT must not hold the caller.
func TestSendStalledQUITIsBoundedSuccess(t *testing.T) {
	f, pool := newFakeSMTP(t, false)
	f.stallQuit = true
	f.start()
	sender := NewSender(settingsFor(f, SecurityStartTLS))
	sender.roots = pool
	sender.quitTimeout = 50 * time.Millisecond
	start := time.Now()
	if err := sender.Send(t.Context(), testMessage("body")); err != nil {
		t.Fatalf("send after acceptance: %v", err)
	}
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("stalled QUIT took %s", elapsed)
	}
}

// Cancellation must stop a send that is blocked on the server, promptly.
func TestSendCancellationStopsBlockedConnection(t *testing.T) {
	f, pool := newFakeSMTP(t, false)
	f.stall = true
	f.start()
	sender := NewSender(settingsFor(f, SecurityStartTLS))
	sender.roots = pool
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { done <- sender.Send(ctx, testMessage("body")) }()
	select {
	case <-f.connected:
	case <-time.After(5 * time.Second):
		t.Fatal("client did not connect")
	}
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("err=%v, want canceled", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("cancellation did not stop the send")
	}
}

// QUIT is sent only after the server accepted the body, so a failing QUIT is not
// an error: reporting it would make the caller send a duplicate.
func TestSendSucceedsWhenQUITFailsAfterAcceptance(t *testing.T) {
	f, pool := newFakeSMTP(t, false)
	f.failQuit = true
	if err := sendWith(t, f, settingsFor(f, SecurityStartTLS), pool, testMessage("body")); err != nil {
		t.Fatalf("send after acceptance: %v", err)
	}
	if !f.accepted {
		t.Fatal("server did not accept the message")
	}
}

// The sender refuses credentials over plaintext even if config were bypassed.
func TestSendRefusesCredentialsOnPlaintextConnection(t *testing.T) {
	f, pool := newFakeSMTP(t, false)
	f.noSTARTTLS, f.authBeforeTLS = true, true
	err := sendWith(t, f, settingsFor(f, SecurityNone), pool, testMessage("body"))
	if !errors.Is(err, errPlaintextAuth) {
		t.Fatalf("err=%v, want the plaintext credential refusal", err)
	}
	if f.sawCommand("AUTH") || f.sawCommand("MAIL") || f.accepted {
		t.Fatalf("sent credentials or envelope in plaintext: %v", f.commands)
	}
}

// The credentials are sent only as the AUTH PLAIN response, after TLS is active.
func TestSendAuthPlainCarriesCredentialsOnlyAfterTLS(t *testing.T) {
	f, pool := newFakeSMTP(t, false)
	if err := sendWith(t, f, settingsFor(f, SecurityStartTLS), pool, testMessage("body")); err != nil {
		t.Fatal(err)
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(f.authLine, "PLAIN "))
	if err != nil || string(raw) != "\x00mailer\x00pw-sentinel" {
		t.Fatalf("AUTH PLAIN payload=%q err=%v", raw, err)
	}
}
