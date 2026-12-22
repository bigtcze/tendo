package httpapi

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/bigtcze/tendo/backend/internal/platform/email"
	"github.com/bigtcze/tendo/backend/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

// fakeNotificationService records what the handler asked for. Its send methods
// spend the admit callback exactly as the production service does, so the
// handler's budget wiring is exercised end to end.
type fakeNotificationService struct {
	view        identity.EmailNotificationView
	err         error
	testErr     error
	sendAddress string
	admitCalls  int
	testCalls   int
	startAddr   string
	startLang   string
	startCalls  int
	confirmCode string
	confirms    int
}

func (f *fakeNotificationService) Read(context.Context, string) (identity.EmailNotificationView, error) {
	return f.view, f.err
}

func (f *fakeNotificationService) Update(context.Context, string, identity.EmailNotificationPreferences, int64) (identity.EmailNotificationView, error) {
	return f.view, f.err
}

func (f *fakeNotificationService) StartVerification(_ context.Context, _ string, address, language string, admit identity.EmailNotificationAdmit) (identity.EmailNotificationView, error) {
	f.startCalls++
	f.startAddr, f.startLang = address, language
	if err := admit(address); err != nil {
		return identity.EmailNotificationView{}, err
	}
	f.admitCalls++
	return f.view, f.err
}

func (f *fakeNotificationService) ConfirmVerification(_ context.Context, _ string, code string) (identity.EmailNotificationView, error) {
	f.confirms++
	f.confirmCode = code
	return f.view, f.err
}

// SendTest mirrors the production order: a refusal configured in err happens
// before admit, so it spends nothing; admit runs next; testErr is the send.
func (f *fakeNotificationService) SendTest(_ context.Context, _ string, admit identity.EmailNotificationAdmit) error {
	f.testCalls++
	if f.err != nil {
		return f.err
	}
	if err := admit(f.sendAddress); err != nil {
		return err
	}
	f.admitCalls++
	return f.testErr
}

// notificationRouter mounts the handler the way production does, behind the
// same cookie session the fake accepts for fakeToken.
func notificationRouter(t *testing.T, service emailNotificationService) (*EmailNotificationHandler, http.Handler) {
	t.Helper()
	svc := &fakeSessionService{expires: time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC), principal: identity.Principal{UserID: "u-1", Login: "owner_1"}, signInMethod: identity.SignInPassword}
	sessions := NewSession(svc, "https://tendo.example.test")
	h := NewEmailNotification(service, sessions)
	r := chi.NewRouter()
	h.Register(r)
	return h, r
}

func notificationSignedIn(method, path string) *http.Request {
	req := httptest.NewRequest(method, path, nil)
	// The https origin in notificationRouter makes the cookie __Host-prefixed.
	req.AddCookie(&http.Cookie{Name: "__Host-tendo_session", Value: fakeToken})
	return req
}

// captureLogs points the default logger at a buffer for the duration of one test.
func captureLogs(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })
	return &buf
}

// The test route takes no body. The handler never reads it, so neither a missing
// nor a wrong Content-Type nor any JSON shape can change the answer.
func TestEmailNotificationTestRouteReadsNoBody(t *testing.T) {
	cases := map[string]func(*http.Request){
		"no body, no content type": func(*http.Request) {},
		"json body ignored": func(r *http.Request) {
			r.Header.Set("Content-Type", "application/json")
			r.Body = readerBody(`{"unexpected":true}`)
		},
		"non json content type ignored": func(r *http.Request) {
			r.Header.Set("Content-Type", "text/plain")
			r.Body = readerBody("not json")
		},
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			service := &fakeNotificationService{sendAddress: "owner@example.test"}
			_, router := notificationRouter(t, service)
			req := notificationSignedIn(http.MethodPost, emailNotificationTestPath)
			mutate(req)
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			if rec.Code != http.StatusNoContent {
				t.Fatalf("status=%d body=%s want 204", rec.Code, rec.Body.String())
			}
			if service.testCalls != 1 || service.admitCalls != 1 {
				t.Fatalf("service calls=%d admit=%d want 1 and 1", service.testCalls, service.admitCalls)
			}
			if got := rec.Header().Get("Cache-Control"); got != "no-store" {
				t.Fatalf("Cache-Control=%q", got)
			}
		})
	}
}

func TestEmailNotificationTestRouteRequiresSessionBeforeService(t *testing.T) {
	service := &fakeNotificationService{}
	_, router := notificationRouter(t, service)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, emailNotificationTestPath, nil))
	if rec.Code != http.StatusUnauthorized || service.testCalls != 0 {
		t.Fatalf("status=%d testCalls=%d want 401 and no service call", rec.Code, service.testCalls)
	}
}

func TestEmailNotificationTestRouteDeliveryFailureIsLoggedWithoutAddress(t *testing.T) {
	logs := captureLogs(t)
	service := &fakeNotificationService{
		sendAddress: "owner@example.test",
		testErr: fmt.Errorf("%w: %w", identity.ErrEmailDeliveryFailed,
			&email.Error{Stage: "rcpt", Code: 550, Err: errors.New("550 owner@example.test mailbox refused")}),
	}
	_, router := notificationRouter(t, service)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, notificationSignedIn(http.MethodPost, emailNotificationTestPath))
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "email_delivery_failed") {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	line := logs.String()
	for _, want := range []string{"user_id=u-1", "kind=test", "outcome=failed", "stage=rcpt", "reply_code=550"} {
		if !strings.Contains(line, want) {
			t.Fatalf("log %q lacks %q", line, want)
		}
	}
	for _, forbidden := range []string{"owner@example.test", "mailbox refused", "550 "} {
		if strings.Contains(line, forbidden) {
			t.Fatalf("log leaks %q: %s", forbidden, line)
		}
	}
}

func TestEmailNotificationTestRouteSuccessIsLogged(t *testing.T) {
	logs := captureLogs(t)
	service := &fakeNotificationService{sendAddress: "owner@example.test"}
	_, router := notificationRouter(t, service)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, notificationSignedIn(http.MethodPost, emailNotificationTestPath))
	if rec.Code != http.StatusNoContent {
		t.Fatalf("status=%d", rec.Code)
	}
	line := logs.String()
	for _, want := range []string{"user_id=u-1", "kind=test", "outcome=sent"} {
		if !strings.Contains(line, want) {
			t.Fatalf("log %q lacks %q", line, want)
		}
	}
	if strings.Contains(line, "owner@example.test") {
		t.Fatalf("success log carries the address: %s", line)
	}
}

func TestEmailNotificationVerificationDeliveryFailureIsLoggedWithoutCode(t *testing.T) {
	logs := captureLogs(t)
	service := &fakeNotificationService{
		err: fmt.Errorf("%w: %w", identity.ErrEmailDeliveryFailed,
			&email.Error{Stage: "data", Code: 451, Err: errors.New("451 try again, code 7KQ2M9XD")}),
	}
	_, router := notificationRouter(t, service)
	req := notificationSignedIn(http.MethodPost, emailNotificationVerificationPath)
	req.Header.Set("Content-Type", "application/json")
	req.Body = readerBody(`{"address":"anna@example.test","language":"en"}`)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status=%d", rec.Code)
	}
	line := logs.String()
	for _, want := range []string{"user_id=u-1", "kind=verification", "outcome=failed", "stage=data", "reply_code=451"} {
		if !strings.Contains(line, want) {
			t.Fatalf("log %q lacks %q", line, want)
		}
	}
	if strings.Contains(line, "7KQ2M9XD") || strings.Contains(line, "anna@example.test") {
		t.Fatalf("log leaks the code or address: %s", line)
	}
}

func TestEmailNotificationVerificationSuccessIsLogged(t *testing.T) {
	logs := captureLogs(t)
	service := &fakeNotificationService{}
	_, router := notificationRouter(t, service)
	req := notificationSignedIn(http.MethodPost, emailNotificationVerificationPath)
	req.Header.Set("Content-Type", "application/json")
	req.Body = readerBody(`{"address":"anna@example.test","language":"en"}`)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	line := logs.String()
	for _, want := range []string{"user_id=u-1", "kind=verification", "outcome=sent"} {
		if !strings.Contains(line, want) {
			t.Fatalf("log %q lacks %q", line, want)
		}
	}
	if strings.Contains(line, "anna@example.test") {
		t.Fatalf("success log carries the address: %s", line)
	}
}

// Refusals that happen before any send are not sends and are not logged.
func TestEmailNotificationRefusedBeforeSendIsNotLogged(t *testing.T) {
	logs := captureLogs(t)
	service := &fakeNotificationService{err: identity.ErrEmailNotificationNoDestination}
	_, router := notificationRouter(t, service)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, notificationSignedIn(http.MethodPost, emailNotificationTestPath))
	if rec.Code != http.StatusConflict {
		t.Fatalf("status=%d", rec.Code)
	}
	if logs.Len() != 0 {
		t.Fatalf("refusal logged: %s", logs.String())
	}
}

func TestNotificationRetryAfterRoundsUpToWholeSeconds(t *testing.T) {
	cases := []struct {
		in   time.Duration
		want int64
	}{
		{time.Nanosecond, 1},
		{400 * time.Millisecond, 1},
		{time.Second, 1},
		{1001 * time.Millisecond, 2},
		{899*time.Second + 400*time.Millisecond, 900},
		{900 * time.Second, 900},
		{0, 1},
	}
	for _, tc := range cases {
		if got := retryAfterSeconds(tc.in); got != tc.want {
			t.Fatalf("retryAfterSeconds(%v)=%d want %d", tc.in, got, tc.want)
		}
	}
}

// Retry-After comes from the bucket that refused, and it rounds up. With 899.4
// seconds left, nearest rounding would tell the client 899 and let it retry
// early.
func TestNotificationRateLimitedRoundsRetryAfterUp(t *testing.T) {
	bucket := newWindowLimiter(1, 15*time.Minute)
	start := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	bucket.now = func() time.Time { return start }
	if !bucket.admitAttempt("u-1") {
		t.Fatal("first attempt refused")
	}
	bucket.now = func() time.Time { return start.Add(600 * time.Millisecond) }
	rec := httptest.NewRecorder()
	notificationRateLimited(rec, bucket, "u-1")
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("status=%d", rec.Code)
	}
	if got := rec.Header().Get("Retry-After"); got != "900" {
		t.Fatalf("Retry-After=%q want 900 (899.4s rounded up)", got)
	}
}

func TestNotificationStartLimitMapsTo429WithItsOwnWindow(t *testing.T) {
	service := &fakeNotificationService{}
	h, router := notificationRouter(t, service)
	h.userStartWindow = newWindowLimiter(1, 15*time.Minute)
	now := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	h.userStartWindow.now = func() time.Time { return now }
	for i, want := range []int{http.StatusAccepted, http.StatusTooManyRequests} {
		req := notificationSignedIn(http.MethodPost, emailNotificationVerificationPath)
		req.Header.Set("Content-Type", "application/json")
		req.Body = readerBody(`{"address":"anna@example.test","language":"en"}`)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != want {
			t.Fatalf("attempt %d status=%d want %d", i+1, rec.Code, want)
		}
		if want == http.StatusTooManyRequests && rec.Header().Get("Retry-After") != "900" {
			t.Fatalf("Retry-After=%q", rec.Header().Get("Retry-After"))
		}
	}
}

// Every bucket is wired to its own route: with a budget of one, the first request
// passes, the second is refused with that bucket's Retry-After, and a later one passes.
func TestNotificationEveryBudgetRefusesItsRoute(t *testing.T) {
	const startBody, startCase = `{"address":"anna@example.test","language":"en"}`, `{"address":"Anna@example.test","language":"en"}`
	const settingsBody, codeBody = `{"enabled":true,"advanceReminder":false,"language":"en"}`, `{"code":"ABCDEFGH"}`
	cases := []struct {
		name, method, path  string
		firstBody, nextBody string
		bucket              func(*EmailNotificationHandler) *limiter
	}{
		{"settings per account", http.MethodPut, emailNotificationPath, settingsBody, settingsBody, func(h *EmailNotificationHandler) *limiter { return h.userSettings }},
		{"start per client", http.MethodPost, emailNotificationVerificationPath, startBody, startBody, func(h *EmailNotificationHandler) *limiter { return h.clientStart }},
		{"start per account and window", http.MethodPost, emailNotificationVerificationPath, startBody, startBody, func(h *EmailNotificationHandler) *limiter { return h.userStartWindow }},
		{"start per account and day", http.MethodPost, emailNotificationVerificationPath, startBody, startBody, func(h *EmailNotificationHandler) *limiter { return h.userStartDay }},
		{"start per destination in any letter case", http.MethodPost, emailNotificationVerificationPath, startBody, startCase, func(h *EmailNotificationHandler) *limiter { return h.destinationStart }},
		{"confirm per client", http.MethodPost, emailNotificationAddressPath, codeBody, codeBody, func(h *EmailNotificationHandler) *limiter { return h.clientConfirm }},
		{"confirm per account", http.MethodPost, emailNotificationAddressPath, codeBody, codeBody, func(h *EmailNotificationHandler) *limiter { return h.userConfirm }},
		{"test per client", http.MethodPost, emailNotificationTestPath, "", "", func(h *EmailNotificationHandler) *limiter { return h.clientTest }},
		{"test per account", http.MethodPost, emailNotificationTestPath, "", "", func(h *EmailNotificationHandler) *limiter { return h.userTestWindow }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			service := &fakeNotificationService{sendAddress: "anna@example.test"}
			h, router := notificationRouter(t, service)
			now := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
			// Changed in place: the client buckets are bound when the routes register.
			bucket := tc.bucket(h)
			bucket.maxAttempts, bucket.window = 1, 7*time.Minute
			bucket.now = func() time.Time { return now }
			send := func(body string) *httptest.ResponseRecorder {
				req := notificationSignedIn(tc.method, tc.path)
				req.Header.Set("Content-Type", "application/json")
				req.Header.Set("If-Match", `"1"`)
				req.Body = readerBody(body)
				rec := httptest.NewRecorder()
				router.ServeHTTP(rec, req)
				return rec
			}
			if first := send(tc.firstBody); first.Code >= 300 {
				t.Fatalf("first status=%d body=%s", first.Code, first.Body)
			}
			second := send(tc.nextBody)
			if second.Code != http.StatusTooManyRequests || second.Header().Get("Retry-After") != "420" {
				t.Fatalf("second status=%d Retry-After=%q", second.Code, second.Header().Get("Retry-After"))
			}
			now = now.Add(7 * time.Minute)
			if later := send(tc.firstBody); later.Code >= 300 {
				t.Fatalf("after the window status=%d", later.Code)
			}
		})
	}
}

// A refused test (here: outbound email unavailable) must not spend the test
// budget. The service calls admit only after its availability and destination
// checks, so the bucket stays untouched.
func TestNotificationTestBudgetNotSpentWhenRefusedBeforeSend(t *testing.T) {
	service := &fakeNotificationService{sendAddress: "owner@example.test", testErr: nil}
	h, router := notificationRouter(t, service)
	h.userTestWindow = newWindowLimiter(1, 15*time.Minute)
	now := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	h.userTestWindow.now = func() time.Time { return now }
	service.err = identity.ErrEmailNotificationUnavailable
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, notificationSignedIn(http.MethodPost, emailNotificationTestPath))
	if rec.Code != http.StatusConflict {
		t.Fatalf("unavailable status=%d", rec.Code)
	}
	if got := h.userTestWindow.retryAfter("u-1"); got != 0 {
		t.Fatalf("refused test spent the budget: retryAfter=%v", got)
	}
}

func TestNotificationErrorMapping(t *testing.T) {
	cases := []struct {
		err    error
		status int
		code   string
	}{
		{identity.ErrEmailNotificationVersionStale, http.StatusPreconditionFailed, "precondition_failed"},
		{identity.ErrEmailNotificationUnavailable, http.StatusConflict, "email_unavailable"},
		{identity.ErrEmailNotificationNoDestination, http.StatusConflict, "verified_address_required"},
		{identity.ErrEmailDeliveryFailed, http.StatusServiceUnavailable, "email_delivery_failed"},
		{identity.ErrUnauthenticated, http.StatusUnauthorized, "unauthenticated"},
		{errors.New("database down"), http.StatusServiceUnavailable, "unavailable"},
	}
	for _, tc := range cases {
		service := &fakeNotificationService{err: tc.err}
		_, router := notificationRouter(t, service)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, notificationSignedIn(http.MethodGet, emailNotificationPath))
		if rec.Code != tc.status || !strings.Contains(rec.Body.String(), tc.code) {
			t.Fatalf("err=%v status=%d body=%s want %d %s", tc.err, rec.Code, rec.Body.String(), tc.status, tc.code)
		}
	}
}

func TestNotificationCodeInvalidIsFieldError(t *testing.T) {
	service := &fakeNotificationService{err: identity.ErrEmailNotificationCodeInvalid}
	_, router := notificationRouter(t, service)
	req := notificationSignedIn(http.MethodPost, emailNotificationAddressPath)
	req.Header.Set("Content-Type", "application/json")
	req.Body = readerBody(`{"code":"7KQ2M9XD"}`)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	body := rec.Body.String()
	if rec.Code != http.StatusUnprocessableEntity || !strings.Contains(body, `"field":"code"`) || !strings.Contains(body, "invalid_or_expired") {
		t.Fatalf("status=%d body=%s", rec.Code, body)
	}
}

func TestNotificationReadSetsNoStoreAndETag(t *testing.T) {
	service := &fakeNotificationService{view: identity.EmailNotificationView{Available: true, Version: 4, Preferences: identity.EmailNotificationPreferences{Language: "cs"}}}
	_, router := notificationRouter(t, service)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, notificationSignedIn(http.MethodGet, emailNotificationPath))
	if rec.Code != http.StatusOK || rec.Header().Get("ETag") != httpx.ETag(4) || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("status=%d etag=%q cache=%q", rec.Code, rec.Header().Get("ETag"), rec.Header().Get("Cache-Control"))
	}
	if !strings.Contains(rec.Body.String(), `"language":"cs"`) || strings.Contains(rec.Body.String(), `"address"`) {
		t.Fatalf("body=%s", rec.Body.String())
	}
}

func TestNotificationStrictBodiesRejectUnknownKeys(t *testing.T) {
	service := &fakeNotificationService{}
	_, router := notificationRouter(t, service)
	req := notificationSignedIn(http.MethodPost, emailNotificationVerificationPath)
	req.Header.Set("Content-Type", "application/json")
	req.Body = readerBody(`{"address":"anna@example.test","language":"en","extra":1}`)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest || service.startCalls != 0 {
		t.Fatalf("status=%d startCalls=%d want 400 and no service call", rec.Code, service.startCalls)
	}
}

func TestNotificationUpdateRequiresIfMatch(t *testing.T) {
	service := &fakeNotificationService{}
	_, router := notificationRouter(t, service)
	req := notificationSignedIn(http.MethodPut, emailNotificationPath)
	req.Header.Set("Content-Type", "application/json")
	req.Body = readerBody(`{"enabled":true,"advanceReminder":false,"language":"en"}`)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusPreconditionRequired {
		t.Fatalf("status=%d want 428", rec.Code)
	}
}

func readerBody(s string) io.ReadCloser { return io.NopCloser(strings.NewReader(s)) }
