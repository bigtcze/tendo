package main

import (
	"bufio"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net"
	"net/http"
	"net/http/httptest"
	"net/mail"
	"os"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	identitypostgres "github.com/bigtcze/tendo/backend/internal/identity/postgres"
	"github.com/bigtcze/tendo/backend/internal/platform/config"
	"github.com/bigtcze/tendo/backend/internal/platform/database"
	"github.com/bigtcze/tendo/backend/internal/platform/email"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Composition tests for the notification routes (#841). They build the production
// handler with productionApp over a real PostgreSQL pool, and send through the
// real email.Sender to an in-process plaintext SMTP server on 127.0.0.1. The
// message is decoded from the bytes the server accepted, so the subject, the code
// and the absence of a timestamp are checked on the real wire format.

// notificationSMTP is a minimal plaintext SMTP server. It is a test double of the
// wire protocol only. It records accepted recipients and message data, and it can
// refuse at RCPT or DATA with a fixed reply.
type notificationSMTP struct {
	ln       net.Listener
	rejectAt string // "", "rcpt" or "data"
	mu       sync.Mutex
	rcpts    []string
	bodies   []string
}

// newNotificationSMTP starts the server with its refusal stage fixed before the
// first connection, so no field is written while the handler goroutine reads it.
func newNotificationSMTP(t *testing.T, rejectAt string) *notificationSMTP {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s := &notificationSMTP{ln: ln, rejectAt: rejectAt}
	t.Cleanup(func() { _ = ln.Close() })
	go s.serve()
	return s
}

func (s *notificationSMTP) port() int { return s.ln.Addr().(*net.TCPAddr).Port }

func (s *notificationSMTP) serve() {
	for {
		conn, err := s.ln.Accept()
		if err != nil {
			return
		}
		go s.handle(conn)
	}
}

func (s *notificationSMTP) handle(conn net.Conn) {
	defer func() { _ = conn.Close() }()
	r := bufio.NewReader(conn)
	reply := func(line string) { _, _ = conn.Write([]byte(line + "\r\n")) }
	reply("220 notify.test ESMTP")
	inData := false
	var data strings.Builder
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		line = strings.TrimRight(line, "\r\n")
		if inData {
			if line == "." {
				inData = false
				s.mu.Lock()
				s.bodies = append(s.bodies, data.String())
				s.mu.Unlock()
				if s.rejectAt == "data" {
					reply("554 data refused")
				} else {
					reply("250 queued")
				}
				continue
			}
			data.WriteString(line + "\r\n")
			continue
		}
		upper := strings.ToUpper(line)
		switch {
		case strings.HasPrefix(upper, "EHLO"), strings.HasPrefix(upper, "HELO"):
			reply("250 notify.test")
		case strings.HasPrefix(upper, "MAIL FROM"):
			reply("250 ok")
		case strings.HasPrefix(upper, "RCPT TO"):
			if s.rejectAt == "rcpt" {
				reply("550 recipient refused")
				continue
			}
			s.mu.Lock()
			s.rcpts = append(s.rcpts, line)
			s.mu.Unlock()
			reply("250 ok")
		case upper == "DATA":
			inData = true
			data.Reset()
			reply("354 go ahead")
		case upper == "QUIT":
			reply("221 bye")
			return
		case upper == "RSET", upper == "NOOP":
			reply("250 ok")
		default:
			reply("502 not implemented")
		}
	}
}

func (s *notificationSMTP) messages() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.bodies...)
}

func (s *notificationSMTP) recipients() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.rcpts...)
}

// notificationComposition builds the production handler over the real database.
// smtp nil disables outbound mail. Its settings are not otherwise altered.
func notificationComposition(t *testing.T, smtp *notificationSMTP, port int) (http.Handler, *pgxpool.Pool) {
	t.Helper()
	appURL, adminURL := os.Getenv("TEST_DATABASE_URL"), os.Getenv("TEST_DATABASE_ADMIN_URL")
	if appURL == "" && adminURL == "" {
		// The unit gate runs this package without PostgreSQL; the integration
		// gate (scripts/setup-integration.sh) always supplies both variables.
		t.Skip("real PostgreSQL integration environment is not configured")
	}
	if appURL == "" || adminURL == "" {
		t.Fatal("TEST_DATABASE_URL and TEST_DATABASE_ADMIN_URL are both required for the real PostgreSQL composition tests")
	}
	ctx := t.Context()
	admin, err := pgxpool.New(ctx, adminURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	pool, err := pgxpool.New(ctx, appURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	cfg := config.Config{
		PublicURL:        "http://127.0.0.1",
		SetupToken:       strings.Repeat("A", 43) + "=",
		OIDCIssuer:       "http://127.0.0.1:1",
		OIDCClientID:     "client",
		OIDCClientSecret: "secret",
		OIDCDisplayName:  "Contract IdP",
		DBTimeout:        5 * time.Second,
	}
	if smtp != nil {
		port = smtp.port()
	}
	if port != 0 {
		cfg.SMTP = &email.SMTPSettings{
			Host:        "127.0.0.1",
			Port:        port,
			Security:    email.SecurityNone,
			FromAddress: "noreply@notify.test",
			FromName:    "Tendo",
		}
	}
	app, err := productionApp(cfg, pool, fakeSPA, make(chan struct{}))
	if err != nil {
		t.Fatal(err)
	}
	return app, pool
}

// notificationUser creates a live account with a session. The session token is
// 32 random bytes in unpadded base64url, as the session service requires, and its
// digest is stored the way the service stores it.
func notificationUser(t *testing.T, pool *pgxpool.Pool, login string) string {
	t.Helper()
	ctx := t.Context()
	var id string
	if err := pool.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES($1) RETURNING id::text`, login).Scan(&id); err != nil {
		t.Fatal(err)
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		t.Fatal(err)
	}
	token := base64.RawURLEncoding.EncodeToString(raw)
	digest := sha256.Sum256([]byte(token))
	if _, err := pool.Exec(ctx, `INSERT INTO user_sessions(user_id, token_hash, created_at, expires_at, sign_in_method) VALUES($1::uuid, $2, now(), now()+interval '1 hour', 'password')`, id, digest[:]); err != nil {
		t.Fatal(err)
	}
	return token
}

func notificationRequest(t *testing.T, method, path, token, body string) *http.Request {
	t.Helper()
	req := httptest.NewRequest(method, "http://127.0.0.1"+path, strings.NewReader(body))
	req.Header.Set("Origin", "http://127.0.0.1")
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.AddCookie(&http.Cookie{Name: "tendo_session", Value: token})
	}
	return req
}

// decodedMail is what a recipient's client would show: the headers and the text
// and HTML alternatives, with quoted-printable and encoded words undone.
type decodedMail struct {
	subject string
	text    string
	html    string
}

func decodeNotificationMail(t *testing.T, raw string) decodedMail {
	t.Helper()
	msg, err := mail.ReadMessage(strings.NewReader(raw))
	if err != nil {
		t.Fatalf("message does not parse: %v", err)
	}
	dec := new(mime.WordDecoder)
	subject, err := dec.DecodeHeader(msg.Header.Get("Subject"))
	if err != nil {
		t.Fatalf("subject does not decode: %v", err)
	}
	mediaType, params, err := mime.ParseMediaType(msg.Header.Get("Content-Type"))
	if err != nil || mediaType != "multipart/alternative" {
		t.Fatalf("content type %q: %v", msg.Header.Get("Content-Type"), err)
	}
	out := decodedMail{subject: subject}
	mr := multipart.NewReader(msg.Body, params["boundary"])
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(quotedprintable.NewReader(part))
		if err != nil {
			t.Fatal(err)
		}
		switch {
		case strings.HasPrefix(part.Header.Get("Content-Type"), "text/plain"):
			out.text = string(body)
		case strings.HasPrefix(part.Header.Get("Content-Type"), "text/html"):
			out.html = string(body)
		}
	}
	if out.text == "" || out.html == "" {
		t.Fatalf("message lacks a text or HTML alternative: %+v", out)
	}
	return out
}

// notificationCodePattern matches the exact code alphabet of the service.
var notificationCodePattern = regexp.MustCompile(`\b[2-9A-HJ-KMNP-Z]{8}\b`)

// codeFromText returns the single 8-character code the verification text carries.
func codeFromText(t *testing.T, text string) string {
	t.Helper()
	found := notificationCodePattern.FindAllString(text, -1)
	if len(found) != 1 {
		t.Fatalf("want one code in the verification text, found %v:\n%s", found, text)
	}
	return found[0]
}

// The full path through the production composition: a start sends a real mail
// through email.Sender; the code from that mail confirms the address; a test
// message then goes to the verified address. Every answer and the decoded mail
// content are checked.
func TestEmailNotificationEndToEndThroughProductionComposition(t *testing.T) {
	smtp := newNotificationSMTP(t, "")
	app, pool := notificationComposition(t, smtp, 0)
	token := notificationUser(t, pool, "nt_e2e_user")

	start := httptest.NewRecorder()
	app.ServeHTTP(start, notificationRequest(t, http.MethodPost, "/api/v1/notifications/email/verification", token, `{"address":"Anna.E2E@Example.TEST","language":"cs"}`))
	if start.Code != http.StatusAccepted {
		t.Fatalf("start status=%d body=%s", start.Code, start.Body)
	}
	messages := smtp.messages()
	if len(messages) != 1 {
		t.Fatalf("messages=%d want 1", len(messages))
	}
	if got := smtp.recipients(); len(got) != 1 || !strings.Contains(strings.ToLower(got[0]), "anna.e2e@example.test") {
		t.Fatalf("recipients=%v", got)
	}
	verification := decodeNotificationMail(t, messages[0])
	if verification.subject != "Ověřovací kód pro Tendo" {
		t.Fatalf("subject=%q", verification.subject)
	}
	for _, body := range []string{verification.text, verification.html} {
		if strings.Contains(body, "UTC") || strings.Contains(strings.ToLower(body), "expires at") {
			t.Fatalf("verification mail carries a bare timestamp:\n%s", body)
		}
	}
	code := codeFromText(t, verification.text)

	confirm := httptest.NewRecorder()
	app.ServeHTTP(confirm, notificationRequest(t, http.MethodPost, "/api/v1/notifications/email/address", token, fmt.Sprintf(`{"code":%q}`, code)))
	if confirm.Code != http.StatusOK {
		t.Fatalf("confirm status=%d body=%s", confirm.Code, confirm.Body)
	}
	// The settings version travels in the ETag header, not the body (contract).
	var view struct {
		Destination struct {
			Address string `json:"address"`
			Source  string `json:"source"`
		} `json:"destination"`
	}
	if err := json.Unmarshal(confirm.Body.Bytes(), &view); err != nil {
		t.Fatal(err)
	}
	if view.Destination.Source != "own" || !strings.EqualFold(view.Destination.Address, "anna.e2e@example.test") {
		t.Fatalf("confirmed view=%+v", view)
	}
	if etag := confirm.Header().Get("ETag"); etag != `"3"` {
		t.Fatalf("ETag=%q want \"3\" after the address change", etag)
	}

	test := httptest.NewRecorder()
	app.ServeHTTP(test, notificationRequest(t, http.MethodPost, "/api/v1/notifications/email/test-messages", token, ""))
	if test.Code != http.StatusNoContent {
		t.Fatalf("test status=%d body=%s", test.Code, test.Body)
	}
	if len(smtp.messages()) != 2 {
		t.Fatalf("messages=%d want 2", len(smtp.messages()))
	}
	testMail := decodeNotificationMail(t, smtp.messages()[1])
	if testMail.subject != "Zkušební zpráva z Tenda" {
		t.Fatalf("test subject=%q", testMail.subject)
	}
	for _, claim := range []string{"Upozornění fungují", "Your notifications work"} {
		if strings.Contains(testMail.text, claim) || strings.Contains(testMail.html, claim) {
			t.Fatalf("test mail claims more than delivery: %q", claim)
		}
	}
}

// A rejected recipient is a delivery failure: 503 with the stable code, neither
// the address nor the server's text in the answer, and no challenge left behind.
func TestEmailNotificationRejectedServerLeavesNoPendingChallenge(t *testing.T) {
	smtp := newNotificationSMTP(t, "rcpt")
	app, pool := notificationComposition(t, smtp, 0)
	token := notificationUser(t, pool, "nt_rejected_user")

	rec := httptest.NewRecorder()
	app.ServeHTTP(rec, notificationRequest(t, http.MethodPost, "/api/v1/notifications/email/verification", token, `{"address":"refused@example.test","language":"en"}`))
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "email_delivery_failed") {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "refused@example.test") || strings.Contains(rec.Body.String(), "recipient refused") {
		t.Fatalf("response leaks the address or server text: %s", rec.Body.String())
	}
	var n int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM email_notification_verifications v JOIN user_accounts u ON u.id=v.user_id WHERE u.login='nt_rejected_user'`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("undelivered challenge left behind: rows=%d err=%v", n, err)
	}
}

// An unreachable server is a delivery failure too. The port is closed.
func TestEmailNotificationUnreachableServerIsDeliveryFailure(t *testing.T) {
	probe, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	closedPort := probe.Addr().(*net.TCPAddr).Port
	_ = probe.Close()
	app, pool := notificationComposition(t, nil, closedPort)
	token := notificationUser(t, pool, "nt_unreachable_user")

	rec := httptest.NewRecorder()
	app.ServeHTTP(rec, notificationRequest(t, http.MethodPost, "/api/v1/notifications/email/verification", token, `{"address":"nobody@example.test","language":"en"}`))
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "email_delivery_failed") {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
}

// Disabled SMTP: the settings answer says unavailable, and both sending routes
// answer 409 email_unavailable.
func TestEmailNotificationDisabledSMTPAnswersUnavailable(t *testing.T) {
	app, pool := notificationComposition(t, nil, 0)
	token := notificationUser(t, pool, "nt_disabled_user")

	get := httptest.NewRecorder()
	app.ServeHTTP(get, notificationRequest(t, http.MethodGet, "/api/v1/notifications/email", token, ""))
	if get.Code != http.StatusOK || !strings.Contains(get.Body.String(), `"available":false`) {
		t.Fatalf("get status=%d body=%s", get.Code, get.Body.String())
	}
	start := httptest.NewRecorder()
	app.ServeHTTP(start, notificationRequest(t, http.MethodPost, "/api/v1/notifications/email/verification", token, `{"address":"anna@example.test","language":"en"}`))
	if start.Code != http.StatusConflict || !strings.Contains(start.Body.String(), "email_unavailable") {
		t.Fatalf("start status=%d body=%s", start.Code, start.Body.String())
	}
	test := httptest.NewRecorder()
	app.ServeHTTP(test, notificationRequest(t, http.MethodPost, "/api/v1/notifications/email/test-messages", token, ""))
	if test.Code != http.StatusConflict || !strings.Contains(test.Body.String(), "email_unavailable") {
		t.Fatalf("test status=%d body=%s", test.Code, test.Body.String())
	}
}

// Point 5: an origin the renderer cannot accept is an error from the composition
// root, not a panic.
func TestEmailNotificationRendererErrorReturnsThroughComposition(t *testing.T) {
	// A repository is supplied, so a failure can only come from the renderer.
	// pgxpool.New does not connect, so no database is needed for this check.
	pool, err := pgxpool.New(t.Context(), "postgres://tendo@127.0.0.1:1/tendo?connect_timeout=1")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	repository := identitypostgres.NewEmailNotificationStore(pool, "https://issuer.test")
	cfg := config.Config{PublicURL: "https://tendo.example.test/with/path", SMTP: &email.SMTPSettings{Host: "127.0.0.1", Port: 1, Security: email.SecurityNone}}
	if _, err := newEmailNotificationService(cfg, repository, time.Now); err == nil {
		t.Fatal("a path-bearing public origin must return an error, not succeed")
	}
	valid := cfg
	valid.PublicURL = "https://tendo.example.test"
	if _, err := newEmailNotificationService(valid, repository, time.Now); err != nil {
		t.Fatalf("a valid origin must build the service: %v", err)
	}
}
