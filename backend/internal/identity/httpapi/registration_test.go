package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/bigtcze/tendo/backend/internal/platform/security"
	"github.com/go-chi/chi/v5"
)

// pendingPrincipal is a self-registered account that has not created its first
// household yet. Every guarded route must refuse it.
var pendingPrincipal = identity.Principal{UserID: "u-1", Login: "anna", OnboardingRequired: true}

type fakeRegistrationService struct {
	available    bool
	availableErr error
	registerErr  error
	registered   identity.RegistrationInput
	onboardErr   error
	onboardedFor string
	onboarded    household.Bootstrap
}

func (f *fakeRegistrationService) Available(context.Context) (bool, error) {
	return f.available, f.availableErr
}
func (f *fakeRegistrationService) Register(_ context.Context, in identity.RegistrationInput) (identity.Session, error) {
	f.registered = in
	if f.registerErr != nil {
		return identity.Session{}, f.registerErr
	}
	return identity.Session{
		Token:        fakeToken,
		Principal:    pendingPrincipal,
		ExpiresAt:    time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC),
		SignInMethod: identity.SignInPassword,
	}, nil
}
func (f *fakeRegistrationService) CompleteOnboarding(_ context.Context, userID string, in household.Bootstrap) (string, error) {
	f.onboardedFor, f.onboarded = userID, in
	if f.onboardErr != nil {
		return "", f.onboardErr
	}
	return "h-1", nil
}

// registrationFixture composes the registration routes next to the session
// routes and one guarded probe, the same way registerAPI does.
func registrationFixture(t *testing.T, reg *fakeRegistrationService, svc *fakeSessionService) (http.Handler, *SessionHandler) {
	t.Helper()
	sessions := NewSession(svc, "http://localhost")
	r := chi.NewRouter()
	sessions.Register(r)
	NewRegistration(reg, sessions).Register(r)
	r.With(sessions.RequireSession).Get("/guarded-probe", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) })
	return r, sessions
}

func pendingCookie() *http.Cookie { return &http.Cookie{Name: "tendo_session", Value: fakeToken} }

func TestOnboardingRequiredRefusesGuardedRoutes(t *testing.T) {
	svc := &fakeSessionService{principal: pendingPrincipal, expires: time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC), signInMethod: identity.SignInPassword}
	mux, _ := registrationFixture(t, &fakeRegistrationService{}, svc)
	probe := httptest.NewRequest(http.MethodGet, "/guarded-probe", nil)
	probe.AddCookie(pendingCookie())
	assertProblem(t, serve(mux, probe), http.StatusForbidden, "onboarding_required")
	if svc.lookupCalls == 0 {
		t.Fatal("guard did not resolve the session")
	}
}

func TestPendingAccountReadsOwnSessionAndSeesFlag(t *testing.T) {
	svc := &fakeSessionService{principal: pendingPrincipal, expires: time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC), signInMethod: identity.SignInPassword}
	mux, _ := registrationFixture(t, &fakeRegistrationService{}, svc)
	w := serve(mux, getRequest(pendingCookie()))
	if w.Code != http.StatusOK {
		t.Fatalf("session read status=%d body=%s", w.Code, w.Body)
	}
	if !strings.Contains(w.Body.String(), `"onboardingRequired":true`) {
		t.Fatalf("session body did not report onboardingRequired=true: %s", w.Body)
	}
}

func TestOnboardingEndpointCompletesForPendingAccount(t *testing.T) {
	reg := &fakeRegistrationService{}
	svc := &fakeSessionService{principal: pendingPrincipal, expires: time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC), signInMethod: identity.SignInPassword}
	mux, _ := registrationFixture(t, reg, svc)
	r := httptest.NewRequest(http.MethodPut, "/api/v1/auth/registration/household", strings.NewReader(`{"householdName":"Home","timezone":"Europe/Prague"}`))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Origin", "http://localhost")
	r.AddCookie(pendingCookie())
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("onboarding status=%d body=%s", w.Code, w.Body)
	}
	if !strings.Contains(w.Body.String(), `"onboardingRequired":false`) {
		t.Fatalf("onboarding response still pending: %s", w.Body)
	}
	// The household was just created, so the session must name it as the default; the principal read before creation
	// has no default at all.
	if !strings.Contains(w.Body.String(), `"defaultHouseholdId":"h-1"`) {
		t.Fatalf("onboarding response does not name the new household as default: %s", w.Body)
	}
	if reg.onboardedFor != "u-1" || reg.onboarded.Name != "Home" {
		t.Fatalf("onboarding got user=%q input=%+v", reg.onboardedFor, reg.onboarded)
	}
}

func TestOnboardingRetryAfterCompletionIsConflict(t *testing.T) {
	reg := &fakeRegistrationService{onboardErr: identity.ErrOnboardingComplete}
	svc := &fakeSessionService{principal: identity.Principal{UserID: "u-1", Login: "anna"}, expires: time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC), signInMethod: identity.SignInPassword}
	mux, _ := registrationFixture(t, reg, svc)
	r := httptest.NewRequest(http.MethodPut, "/api/v1/auth/registration/household", strings.NewReader(`{"householdName":"Home","timezone":"Europe/Prague"}`))
	r.Header.Set("Content-Type", "application/json")
	r.AddCookie(pendingCookie())
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	assertProblem(t, w, http.StatusConflict, "onboarding_complete")
}

func TestRegistrationCreateReturnsCreatedSessionWithPendingFlag(t *testing.T) {
	reg := &fakeRegistrationService{available: true}
	svc := &fakeSessionService{principal: pendingPrincipal, expires: time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC), signInMethod: identity.SignInPassword}
	mux, _ := registrationFixture(t, reg, svc)
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/registration", strings.NewReader(`{"login":"anna","password":"correct horse battery"}`))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Origin", "http://localhost")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != http.StatusCreated || w.Header().Get("Location") != "/api/v1/session" {
		t.Fatalf("create status=%d location=%q body=%s", w.Code, w.Header().Get("Location"), w.Body)
	}
	if !strings.Contains(w.Body.String(), `"onboardingRequired":true`) {
		t.Fatalf("created session not pending: %s", w.Body)
	}
}

func TestRegistrationCreateDisabledIsNotFound(t *testing.T) {
	reg := &fakeRegistrationService{registerErr: identity.ErrRegistrationDisabled}
	mux, _ := registrationFixture(t, reg, &fakeSessionService{})
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/registration", strings.NewReader(`{"login":"anna","password":"correct horse battery"}`))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	assertProblem(t, w, http.StatusNotFound, "registration_disabled")
}

// TestRegistrationCreateErrorContract: each refusal answers its own status and
// code and never creates a session cookie. A rate-limited attempt carries
// Retry-After, and a validation names the field.
func TestRegistrationCreateErrorContract(t *testing.T) {
	for _, tc := range []struct {
		name       string
		err        error
		status     int
		code       string
		retryAfter string
		noCookie   bool
	}{
		{"password work limit", security.ErrPasswordWorkLimit, http.StatusTooManyRequests, "rate_limited", "60", true},
		{"invalid login", &identity.ValidationError{Field: "login", Code: "invalid_value"}, http.StatusUnprocessableEntity, "invalid_value", "", true},
		{"unknown fault", errors.New("pq: connection refused at 10.0.0.9"), http.StatusServiceUnavailable, "unavailable", "", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reg := &fakeRegistrationService{registerErr: tc.err}
			mux, _ := registrationFixture(t, reg, &fakeSessionService{})
			r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/registration", strings.NewReader(`{"login":"anna","password":"correct horse battery"}`))
			r.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, r)
			assertProblem(t, w, tc.status, tc.code)
			if got := w.Header().Get("Retry-After"); got != tc.retryAfter {
				t.Fatalf("Retry-After=%q want %q", got, tc.retryAfter)
			}
			if tc.noCookie && w.Header().Get("Set-Cookie") != "" {
				t.Fatalf("refused registration set a session cookie: %q", w.Header().Get("Set-Cookie"))
			}
			if strings.Contains(w.Body.String(), "10.0.0.9") {
				t.Fatalf("driver text leaked: %s", w.Body)
			}
		})
	}
}

// TestOnboardingRefusalContract: a pending account's onboarding answers its
// refusals with the documented status and leaves no half-set state. An
// unauthenticated answer also clears the session cookie, so the browser stops
// presenting a dead session.
func TestOnboardingRefusalContract(t *testing.T) {
	for _, tc := range []struct {
		name        string
		err         error
		status      int
		code        string
		clearCookie bool
	}{
		{"session no longer valid", identity.ErrUnauthenticated, http.StatusUnauthorized, "unauthenticated", true},
		{"invalid household name", &identity.ValidationError{Field: "householdName", Code: "invalid_value"}, http.StatusUnprocessableEntity, "invalid_value", false},
		{"unknown persistence fault", errors.New("pq: could not serialize access at 10.0.0.9"), http.StatusServiceUnavailable, "unavailable", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reg := &fakeRegistrationService{onboardErr: tc.err}
			svc := &fakeSessionService{principal: pendingPrincipal, expires: time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC), signInMethod: identity.SignInPassword}
			mux, _ := registrationFixture(t, reg, svc)
			r := httptest.NewRequest(http.MethodPut, "/api/v1/auth/registration/household", strings.NewReader(`{"householdName":"Home","timezone":"Europe/Prague"}`))
			r.Header.Set("Content-Type", "application/json")
			r.AddCookie(pendingCookie())
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, r)
			assertProblem(t, w, tc.status, tc.code)
			cookie := w.Header().Get("Set-Cookie")
			if tc.clearCookie != (strings.Contains(cookie, "Max-Age=0") || strings.Contains(cookie, "Max-Age=-1")) {
				t.Fatalf("Set-Cookie=%q, clearCookie=%v", cookie, tc.clearCookie)
			}
			if strings.Contains(w.Body.String(), "10.0.0.9") {
				t.Fatalf("driver text leaked: %s", w.Body)
			}
			if strings.Contains(w.Body.String(), `"onboardingRequired":false`) {
				t.Fatalf("refused onboarding returned a completed session: %s", w.Body)
			}
		})
	}
}

// TestRegistrationCreateIsRateLimitedPerClient: after the per-client admission
// budget is spent, the next attempt is refused with 429 and never reaches the
// registration service, so the refused attempt creates nothing.
func TestRegistrationCreateIsRateLimitedPerClient(t *testing.T) {
	reg := &fakeRegistrationService{}
	mux, _ := registrationFixture(t, reg, &fakeSessionService{})
	post := func() *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/registration", strings.NewReader(`{"login":"anna","password":"correct horse battery"}`))
		r.Header.Set("Content-Type", "application/json")
		r.RemoteAddr = "192.0.2.55:4321"
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	for i := range 5 {
		if w := post(); w.Code == http.StatusTooManyRequests {
			t.Fatalf("attempt %d refused before the budget was spent", i+1)
		}
	}
	reg.registered = identity.RegistrationInput{}
	w := post()
	assertProblem(t, w, http.StatusTooManyRequests, "rate_limited")
	if got := w.Header().Get("Retry-After"); got != "60" {
		t.Fatalf("Retry-After=%q want 60", got)
	}
	if reg.registered.Login != "" {
		t.Fatalf("refused attempt reached the registration service: %+v", reg.registered)
	}
}

func TestRegistrationLoginTakenIsConflict(t *testing.T) {
	reg := &fakeRegistrationService{registerErr: identity.ErrLoginUnavailable}
	mux, _ := registrationFixture(t, reg, &fakeSessionService{})
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/registration", strings.NewReader(`{"login":"anna","password":"correct horse battery"}`))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	assertProblem(t, w, http.StatusConflict, "login_unavailable")
}

func TestRegistrationStatusReportsAvailability(t *testing.T) {
	for _, open := range []bool{true, false} {
		mux, _ := registrationFixture(t, &fakeRegistrationService{available: open}, &fakeSessionService{})
		w := serve(mux, httptest.NewRequest(http.MethodGet, "/api/v1/auth/registration", nil))
		want := `"enabled":false`
		if open {
			want = `"enabled":true`
		}
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), want) {
			t.Fatalf("open=%v status=%d body=%s", open, w.Code, w.Body)
		}
	}
}

func TestRegistrationStatusFailsClosedOnError(t *testing.T) {
	mux, _ := registrationFixture(t, &fakeRegistrationService{availableErr: errors.New("db down")}, &fakeSessionService{})
	assertProblem(t, serve(mux, httptest.NewRequest(http.MethodGet, "/api/v1/auth/registration", nil)), http.StatusServiceUnavailable, "unavailable")
}
