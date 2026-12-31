package httpapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/bigtcze/tendo/backend/internal/identity/oidcprovider"
	"github.com/bigtcze/tendo/backend/internal/platform/httpx"
	"github.com/bigtcze/tendo/backend/internal/platform/httpx/apimodel"
	"github.com/bigtcze/tendo/backend/internal/platform/security"
	"github.com/bigtcze/tendo/backend/internal/testoidc"
	"github.com/go-chi/chi/v5"
)

const oidcTestPassword = "correct horse battery"
const oidcTestPublicURL = "http://tendo.test"

type oidcHTTPFake struct {
	start             identity.OIDCStartResult
	lastStart         identity.OIDCStartParams
	startErr          error
	callback          identity.OIDCCallbackResult
	linked            bool
	pendingStatus     identity.OIDCPendingStatus
	pendingErr        error
	pendingAccount    identity.OIDCPendingAccountResult
	pendingAccountErr error
	pendingLink       identity.OIDCPendingLinkResult
	pendingLinkErr    error
	cancelErr         error
	discardHandle     string
	discardStatus     identity.OIDCPendingStatus
	discardErr        error
}

func (f *oidcHTTPFake) Status() (bool, string) { return true, "Example IdP" }
func (f *oidcHTTPFake) Pending(context.Context, string) (identity.OIDCPendingStatus, error) {
	return f.pendingStatus, f.pendingErr
}
func (f *oidcHTTPFake) CreatePendingAccount(context.Context, string) (identity.OIDCPendingAccountResult, error) {
	return f.pendingAccount, f.pendingAccountErr
}
func (f *oidcHTTPFake) LinkPendingAccount(context.Context, string, string, string) (identity.OIDCPendingLinkResult, error) {
	return f.pendingLink, f.pendingLinkErr
}
func (f *oidcHTTPFake) CancelPending(context.Context, string) error { return f.cancelErr }
func (f *oidcHTTPFake) DiscardAccount(context.Context, string) (string, identity.OIDCPendingStatus, error) {
	return f.discardHandle, f.discardStatus, f.discardErr
}
func (f *oidcHTTPFake) Linked(context.Context, string) (bool, error) { return f.linked, nil }
func (f *oidcHTTPFake) Start(_ context.Context, params identity.OIDCStartParams) (identity.OIDCStartResult, error) {
	f.lastStart = params
	return f.start, f.startErr
}
func (f *oidcHTTPFake) LastStart() identity.OIDCStartParams { return f.lastStart }
func (f *oidcHTTPFake) Callback(context.Context, url.Values, string, string) (identity.OIDCCallbackResult, error) {
	return f.callback, nil
}

type oidcMemRepo struct {
	mu          sync.Mutex
	flows       map[string]identity.OIDCFlow
	identities  map[string]string
	credentials map[string]string
	sessions    map[string]identity.SessionInfo
	pending     map[string]identity.OIDCLoginRequest
	attempts    map[string]int
}

func newOIDCMemRepo() *oidcMemRepo {
	return &oidcMemRepo{flows: map[string]identity.OIDCFlow{}, identities: map[string]string{}, credentials: map[string]string{}, sessions: map[string]identity.SessionInfo{}, pending: map[string]identity.OIDCLoginRequest{}, attempts: map[string]int{}}
}
func (r *oidcMemRepo) InsertFlow(_ context.Context, f identity.OIDCFlow) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(f.PreviousBrowserTokenHash) == 32 {
		for state, old := range r.flows {
			if string(old.BrowserTokenHash) == string(f.PreviousBrowserTokenHash) {
				delete(r.flows, state)
			}
		}
	}
	r.flows[string(f.StateHash)] = f
	return nil
}
func (r *oidcMemRepo) ConsumeFlow(_ context.Context, state, browser []byte, now time.Time, issuer, client string) (identity.OIDCFlow, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	f, ok := r.flows[string(state)]
	if !ok || !bytes.Equal(f.BrowserTokenHash, browser) || f.Issuer != issuer || f.ClientID != client || !f.ExpiresAt.After(now) {
		return identity.OIDCFlow{}, identity.ErrNotFound
	}
	delete(r.flows, string(state))
	return f, nil
}
func (r *oidcMemRepo) FindSession(_ context.Context, hash []byte, now time.Time) (identity.SessionInfo, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	v, ok := r.sessions[string(hash)]
	if !ok || !v.ExpiresAt.After(now) {
		return identity.SessionInfo{}, identity.ErrNotFound
	}
	return v, nil
}
func (r *oidcMemRepo) FindCredential(_ context.Context, user string) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	v, ok := r.credentials[user]
	if !ok {
		return "", identity.ErrNotFound
	}
	return v, nil
}
func (r *oidcMemRepo) LinkAndCreateSession(_ context.Context, f identity.OIDCFlow, v identity.OIDCVerifiedIdentity, s identity.NewSession, revoke []byte) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.sessions[string(revoke)]; !ok {
		return "", identity.ErrOIDCSessionChanged
	}
	key := v.Issuer + "\x00" + v.Subject
	if owner, ok := r.identities[key]; ok && owner != f.UserID {
		return "", identity.ErrOIDCConflict
	}
	for k, owner := range r.identities {
		if owner == f.UserID && strings.HasPrefix(k, v.Issuer+"\x00") && k != key {
			return "", identity.ErrOIDCConflict
		}
	}
	delete(r.sessions, string(revoke))
	r.identities[key] = f.UserID
	id := "oidc-link"
	r.sessions[string(s.TokenHash)] = identity.SessionInfo{ID: id, Principal: identity.Principal{UserID: s.UserID, Login: "owner"}, ExpiresAt: s.ExpiresAt}
	return id, nil
}
func (r *oidcMemRepo) Linked(_ context.Context, user, issuer string) (bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for k, u := range r.identities {
		if u == user && strings.HasPrefix(k, issuer+"\x00") {
			return true, nil
		}
	}
	return false, nil
}

func oidcRouter(service oidcService, publicURL string, sessionService sessionService) http.Handler {
	r := chi.NewRouter()
	session := NewSession(sessionService, publicURL)
	session.Register(r)
	NewOIDC(service, session, publicURL).Register(r)
	return r
}

type oidcPasswordVerifierRepo struct{}

func (oidcPasswordVerifierRepo) FindLogin(context.Context, string) (identity.LoginRecord, error) {
	return identity.LoginRecord{}, identity.ErrNotFound
}
func (oidcPasswordVerifierRepo) PruneExpired(context.Context, string, time.Time) error { return nil }
func (oidcPasswordVerifierRepo) CreateVerifiedSession(context.Context, identity.VerifiedSession) (string, error) {
	return "", identity.ErrNotFound
}
func (oidcPasswordVerifierRepo) FindActive(context.Context, []byte, time.Time) (identity.SessionInfo, error) {
	return identity.SessionInfo{}, identity.ErrNotFound
}
func (oidcPasswordVerifierRepo) DeleteByTokenHash(context.Context, []byte) error { return nil }
func (oidcPasswordVerifierRepo) RecordAccountActivity(context.Context, string, time.Time) error {
	return nil
}
func (oidcPasswordVerifierRepo) SetDefaultHousehold(context.Context, string, string) error {
	return nil
}

func newOIDCPasswordVerifier(t *testing.T) *identity.SessionService {
	t.Helper()
	service, err := identity.NewSessionService(oidcPasswordVerifierRepo{}, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	return service
}

func TestOIDCStatusShapes(t *testing.T) {
	for _, tc := range []struct {
		service oidcService
		want    string
	}{{nil, `{"enabled":false}`}, {&oidcHTTPFake{}, `{"displayName":"Example IdP","enabled":true}`}} {
		w := httptest.NewRecorder()
		oidcRouter(tc.service, "http://localhost", &fakeSessionService{}).ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/auth/oidc", nil))
		if w.Code != 200 || strings.TrimSpace(w.Body.String()) != tc.want {
			t.Fatalf("status=%d body=%s", w.Code, w.Body)
		}
	}
}
func TestOIDCLinkCorruptPasswordHashIsUnauthorizedAndDiagnosed(t *testing.T) {
	logs := &bytes.Buffer{}
	repo, _, service, sessions, _ := newRealOIDCHTTP(t, "")
	const corruptHash = "stored-corrupt-hash-secret"
	repo.credentials["user-1"] = corruptHash
	handler := NewOIDC(service, NewSession(sessions, oidcTestPublicURL), oidcTestPublicURL)
	app := httpx.NewAppWithLogger(nil, time.Second, nil, httpx.OriginPolicy{PublicURL: oidcTestPublicURL}, handler.Register, slog.New(slog.NewJSONHandler(logs, nil)))
	const password = "submitted-password-secret"
	r := newOIDCStartHTTPRequest(`{"purpose":"link","currentPassword":"`+password+`"}`, oidcTestPublicURL)
	r.Host = "tendo.test"
	r.AddCookie(&http.Cookie{Name: "tendo_session", Value: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"})
	w := httptest.NewRecorder()
	app.ServeHTTP(w, r)

	if w.Code != http.StatusUnauthorized || oidcStartProblemCode(t, w) != "invalid_credentials:" {
		t.Fatalf("status=%d body=%s", w.Code, w.Body)
	}
	cookies := oidcFlowCookies(w)
	if len(cookies) != 0 || strings.Contains(w.Body.String(), "authorizationUrl") {
		t.Fatalf("flow issued after rejected password: cookies=%v body=%s", cookies, w.Body)
	}
	if len(repo.flows) != 0 {
		t.Fatalf("OIDC flow persisted after rejected password: %d flows", len(repo.flows))
	}
	log := logs.String()
	if strings.Count(log, "password_hash_integrity_fault") != 1 || strings.Count(log, `"level":"ERROR"`) != 1 {
		t.Fatalf("expected exactly one error-level integrity diagnostic: %s", log)
	}
	if strings.Contains(log, corruptHash) || strings.Contains(log, password) {
		t.Fatalf("diagnostic leaked credential material: %s", log)
	}
}

func TestOIDCIdentitySessionAndDisabled(t *testing.T) {
	for _, tc := range []struct {
		name    string
		service oidcService
		cookie  string
		status  int
		body    string
	}{{"disabled", nil, fakeToken, 404, "oidc_disabled"}, {"unauthenticated", &oidcHTTPFake{}, "", 401, "unauthenticated"}, {"linked", &oidcHTTPFake{linked: true}, fakeToken, 200, `{"linked":true}`}} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodGet, "/api/v1/auth/oidc/identity", nil)
			if tc.cookie != "" {
				r.AddCookie(&http.Cookie{Name: "tendo_session", Value: tc.cookie})
			}
			w := httptest.NewRecorder()
			oidcRouter(tc.service, "http://localhost", &fakeSessionService{principal: identity.Principal{UserID: "u", Login: "owner"}}).ServeHTTP(w, r)
			if w.Code != tc.status {
				t.Fatalf("status=%d body=%s", w.Code, w.Body)
			}
			if tc.status == 200 && strings.TrimSpace(w.Body.String()) != tc.body {
				t.Fatalf("body=%s", w.Body)
			}
			if tc.status != 200 && !strings.Contains(w.Body.String(), tc.body) {
				t.Fatalf("body=%s", w.Body)
			}
		})
	}
}
func TestOIDCStartOriginCanonicalDecisionMatchesMiddleware(t *testing.T) {
	tests := []struct {
		name      string
		publicURL string
		scheme    string
		authority string
		origin    string
		want      int
	}{
		{name: "default https port", publicURL: "https://host", scheme: "https", authority: "host", origin: "https://host:443", want: http.StatusOK},
		{name: "uppercase host", publicURL: "https://host", scheme: "https", authority: "host", origin: "https://HOST", want: http.StatusOK},
		{name: "default http port", publicURL: "http://host", scheme: "http", authority: "host", origin: "http://host:80", want: http.StatusOK},
		{name: "other port", publicURL: "https://host", scheme: "https", authority: "host", origin: "https://host:444", want: http.StatusForbidden},
		{name: "other scheme", publicURL: "https://host", scheme: "https", authority: "host", origin: "http://host", want: http.StatusForbidden},
		{name: "other host", publicURL: "https://host", scheme: "https", authority: "host", origin: "https://other", want: http.StatusForbidden},
		{name: "unicode folded host", publicURL: "https://i.example", scheme: "https", authority: "i.example", origin: "https://İ.example", want: http.StatusForbidden},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			newRequest := func() *http.Request {
				r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oidc/start", strings.NewReader(`{"purpose":"login"}`))
				r.Header.Set("Content-Type", "application/json")
				r.Header.Set("Origin", tc.origin)
				r.Host = tc.authority
				if tc.scheme == "https" {
					r.TLS = &tls.ConnectionState{}
				}
				return r
			}

			middlewareApp := httpx.NewAppWithRoutes(nil, time.Second, make(chan struct{}), httpx.OriginPolicy{PublicURL: tc.publicURL}, func(r chi.Router) {
				r.Post("/api/v1/auth/oidc/start", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
			})
			middlewareResponse := httptest.NewRecorder()
			middlewareApp.ServeHTTP(middlewareResponse, newRequest())

			service := &oidcHTTPFake{start: identity.OIDCStartResult{AuthorizationURL: "https://issuer.test", BrowserToken: fakeToken}}
			oidcApp := httpx.NewAppWithRoutes(nil, time.Second, make(chan struct{}), httpx.OriginPolicy{PublicURL: tc.publicURL}, func(r chi.Router) {
				NewOIDC(service, NewSession(&fakeSessionService{}, tc.publicURL), tc.publicURL).Register(r)
			})
			oidcResponse := httptest.NewRecorder()
			oidcApp.ServeHTTP(oidcResponse, newRequest())

			if middlewareResponse.Code != tc.want {
				t.Fatalf("middleware status=%d, want %d; body=%s", middlewareResponse.Code, tc.want, middlewareResponse.Body)
			}
			if oidcResponse.Code != middlewareResponse.Code {
				t.Fatalf("OIDC status=%d differs from middleware status=%d; body=%s", oidcResponse.Code, middlewareResponse.Code, oidcResponse.Body)
			}
		})
	}
}

func TestOIDCStartOriginDuplicatesAndRateLimit(t *testing.T) {
	t.Run("foreign origin", func(t *testing.T) {
		fake := &oidcHTTPFake{start: identity.OIDCStartResult{AuthorizationURL: "https://issuer.test", BrowserToken: fakeToken}}
		r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oidc/start", strings.NewReader(`{"purpose":"login"}`))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", "https://evil.test")
		w := httptest.NewRecorder()
		oidcRouter(fake, oidcTestPublicURL, &fakeSessionService{}).ServeHTTP(w, r)
		if w.Code != 403 {
			t.Fatalf("status=%d body=%s", w.Code, w.Body)
		}
	})
	// The handler itself must reject non-equivalent or non-strict origins even without the middleware in front.
	for _, origin := range []string{"http://tendo.test:8080", "https://tendo.test", "null", "http://tendo.test/", "http://user@tendo.test", "http://tendo.test/path"} {
		t.Run("handler rejects "+origin, func(t *testing.T) {
			fake := &oidcHTTPFake{start: identity.OIDCStartResult{AuthorizationURL: "https://issuer.test", BrowserToken: fakeToken}}
			r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oidc/start", strings.NewReader(`{"purpose":"login"}`))
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("Origin", origin)
			w := httptest.NewRecorder()
			oidcRouter(fake, oidcTestPublicURL, &fakeSessionService{}).ServeHTTP(w, r)
			if w.Code != 403 || !strings.Contains(w.Body.String(), "origin_not_allowed") {
				t.Fatalf("status=%d body=%s", w.Code, w.Body)
			}
			if fake.lastStart != (identity.OIDCStartParams{}) {
				t.Fatalf("service Start called for rejected origin: %#v", fake.lastStart)
			}
		})
	}
	t.Run("duplicate flow cookie treated as absent", func(t *testing.T) {
		fake := &oidcHTTPFake{start: identity.OIDCStartResult{AuthorizationURL: "https://issuer.test", BrowserToken: fakeToken}}
		r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oidc/start", strings.NewReader(`{"purpose":"login"}`))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", oidcTestPublicURL)
		r.AddCookie(&http.Cookie{Name: "tendo_oidc", Value: fakeToken})
		r.AddCookie(&http.Cookie{Name: "tendo_oidc", Value: fakeToken})
		w := httptest.NewRecorder()
		oidcRouter(fake, oidcTestPublicURL, &fakeSessionService{}).ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatalf("status=%d body=%s", w.Code, w.Body)
		}
		if fake.lastStart.PreviousBrowserToken != "" {
			t.Fatalf("duplicate cookies should be treated as absent")
		}
	})
	t.Run("rate limit", func(t *testing.T) {
		h := NewOIDC(&oidcHTTPFake{start: identity.OIDCStartResult{AuthorizationURL: "https://issuer.test", BrowserToken: fakeToken}}, NewSession(&fakeSessionService{}, oidcTestPublicURL), oidcTestPublicURL)
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oidc/start", strings.NewReader(`{"purpose":"login"}`))
		r.Header.Set("Content-Type", "application/json")
		for i := 0; i < 11; i++ {
			w = httptest.NewRecorder()
			h.start(w, r)
		}
		if w.Code != 429 {
			t.Fatalf("status=%d body=%s", w.Code, w.Body)
		}
	})
}
func TestOIDCStartValidationAndProviderFailure(t *testing.T) {
	for _, tc := range []struct {
		body    string
		service oidcService
		status  int
		code    string
	}{{`{"purpose":"invalid"}`, &oidcHTTPFake{}, 422, "purpose"}, {`{"purpose":"login","currentPassword":"secret"}`, &oidcHTTPFake{}, 422, "purpose"}, {`{"purpose":"login"}`, &oidcHTTPFake{startErr: identity.ErrOIDCUnavailable}, 503, "oidc_unavailable"}, {`{"purpose":"login"}`, nil, 404, "oidc_disabled"}} {
		r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oidc/start", strings.NewReader(tc.body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		oidcRouter(tc.service, "http://localhost", &fakeSessionService{}).ServeHTTP(w, r)
		if w.Code != tc.status || !strings.Contains(w.Body.String(), tc.code) {
			t.Fatalf("status=%d body=%s", w.Code, w.Body)
		}
	}
}
func TestOIDCStartCookiePolicy(t *testing.T) {
	for _, tc := range []struct {
		public, name string
		secure       bool
	}{{"http://localhost", "tendo_oidc", false}, {"https://example.test", "__Host-tendo_oidc", true}} {
		fake := &oidcHTTPFake{start: identity.OIDCStartResult{AuthorizationURL: "https://issuer.test/authorize", BrowserToken: fakeToken}}
		r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oidc/start", strings.NewReader(`{"purpose":"login"}`))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		oidcRouter(fake, tc.public, &fakeSessionService{}).ServeHTTP(w, r)
		cookies := w.Result().Cookies()
		if w.Code != 200 || len(cookies) != 1 {
			t.Fatalf("status=%d cookies=%v", w.Code, cookies)
		}
		c := cookies[0]
		if c.Name != tc.name || c.Value != fakeToken || !c.HttpOnly || c.Secure != tc.secure || c.Path != "/" || c.MaxAge != 600 || c.SameSite != http.SameSiteLaxMode || c.Domain != "" {
			t.Fatalf("cookie=%+v", c)
		}
	}
}
func TestOIDCJWKSOutageCallbackUnavailableAndClearsFlow(t *testing.T) {
	repo, provider, _, _, mux := newRealOIDCHTTP(t, "subject-1")
	query, flow := doOIDCStart(t, mux, "login", "")
	provider.Faults.JWKSUnavailable = true
	w := performOIDCCallback(t, provider, mux, query, flow, "")
	if w.Code != http.StatusSeeOther || w.Header().Get("Location") != "/login#oidcError=unavailable" {
		t.Fatalf("status=%d location=%s", w.Code, w.Header().Get("Location"))
	}
	cleared := false
	for _, cookie := range w.Result().Cookies() {
		if cookie.Name == "tendo_oidc" && cookie.MaxAge < 0 {
			cleared = true
		}
		if cookie.Name == "tendo_session" && cookie.Value != "" && cookie.MaxAge >= 0 {
			t.Fatalf("session issued: %+v", cookie)
		}
	}
	if !cleared || len(repo.sessions) != 1 || len(repo.flows) != 0 {
		t.Fatalf("cleared=%v sessions=%d flows=%d", cleared, len(repo.sessions), len(repo.flows))
	}
	for _, cookie := range w.Result().Cookies() {
		if cookie.Name == "tendo_oidc" && (cookie.Value != "" || cookie.Path != "/" || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode || cookie.MaxAge >= 0) {
			t.Fatalf("flow cookie clearing attributes=%+v", cookie)
		}
	}
}

func TestOIDCLoginActiveSessionHTTPRejectedBeforeExchange(t *testing.T) {
	repo, provider, _, _, mux := newRealOIDCHTTP(t, "subject-1")
	repo.identities[provider.Issuer()+"\x00subject-1"] = "user-1"
	query, flow := doOIDCStart(t, mux, "login", "")
	ordinary := "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
	sum := sha256.Sum256([]byte(ordinary))
	repo.sessions[string(sum[:])] = identity.SessionInfo{ID: "active-after-start", Principal: identity.Principal{UserID: "user-2"}, ExpiresAt: time.Now().Add(time.Hour)}
	w := performOIDCCallback(t, provider, mux, query, flow, ordinary)
	if w.Code != 303 || w.Header().Get("Location") != "/login#oidcError=session_changed" {
		t.Fatalf("status=%d location=%s", w.Code, w.Header().Get("Location"))
	}
	if _, ok := repo.sessions[string(sum[:])]; !ok {
		t.Fatal("existing session cookie session was changed")
	}
	if len(repo.sessions) != 2 {
		t.Fatalf("unexpected session writes: %d", len(repo.sessions))
	}
}
func TestOIDCDisabledHandlerPaths(t *testing.T) {
	h := oidcRouter(nil, "http://tendo.test", &fakeSessionService{principal: identity.Principal{UserID: "user"}})
	get := httptest.NewRequest(http.MethodGet, "/api/v1/auth/oidc/identity", nil)
	get.AddCookie(&http.Cookie{Name: "tendo_session", Value: fakeToken})
	w := httptest.NewRecorder()
	h.ServeHTTP(w, get)
	if w.Code != 404 || !strings.Contains(w.Body.String(), "oidc_disabled") {
		t.Fatalf("identity: status=%d body=%s", w.Code, w.Body)
	}
	post := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oidc/start", strings.NewReader(`{"purpose":"login"}`))
	post.Header.Set("Content-Type", "application/json")
	post.Header.Set("Origin", "http://tendo.test")
	w = httptest.NewRecorder()
	h.ServeHTTP(w, post)
	if w.Code != 404 {
		t.Fatalf("start: status=%d body=%s", w.Code, w.Body)
	}
	callback := httptest.NewRequest(http.MethodGet, "/api/v1/auth/oidc/callback", nil)
	w = httptest.NewRecorder()
	h.ServeHTTP(w, callback)
	if w.Code != 303 || w.Header().Get("Location") != "/login#oidcError=unavailable" {
		t.Fatalf("callback: status=%d location=%s", w.Code, w.Header().Get("Location"))
	}
	cleared := false
	for _, c := range w.Result().Cookies() {
		if c.Name == "tendo_oidc" && c.MaxAge < 0 {
			cleared = true
		}
	}
	if !cleared {
		t.Fatal("flow cookie was not cleared")
	}
}
func TestOIDCCallbackRedirectHeadersAndMultipleCookies(t *testing.T) {
	fake := &oidcHTTPFake{callback: identity.OIDCCallbackResult{Destination: "/", SessionToken: fakeToken}}
	w := httptest.NewRecorder()
	oidcRouter(fake, "http://localhost", &fakeSessionService{}).ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/auth/oidc/callback?code=secret&state=opaque", nil))
	if w.Code != 303 || w.Header().Get("Location") != "/" || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Referrer-Policy") != "no-referrer" || w.Body.Len() != 0 {
		t.Fatalf("status=%d headers=%v body=%q", w.Code, w.Header(), w.Body.String())
	}
	if len(w.Result().Cookies()) != 2 {
		t.Fatalf("cookies=%v", w.Result().Cookies())
	}
}

func newRealOIDCHTTP(t *testing.T, subject string) (*oidcMemRepo, *testoidc.Provider, *identity.OIDCService, *fakeSessionService, http.Handler) {
	t.Helper()
	publicURL := oidcTestPublicURL
	callback := publicURL + "/api/v1/auth/oidc/callback"
	provider, err := testoidc.NewWithOptions("", "client", "secret", callback, []string{"subject-1", subject})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(provider.Close)
	if subject != "" {
		provider.Subject = subject
		provider.Subjects = []string{subject}
	}
	repo := newOIDCMemRepo()
	hash, err := security.HashPassword(oidcTestPassword)
	if err != nil {
		t.Fatal(err)
	}
	repo.credentials["user-1"] = hash
	oldToken := "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"
	oldHash := sha256.Sum256([]byte(oldToken))
	repo.sessions[string(oldHash[:])] = identity.SessionInfo{ID: "old-session", Principal: identity.Principal{UserID: "user-1", Login: "owner"}, ExpiresAt: time.Now().Add(time.Hour)}
	providerAdapter := oidcprovider.New(provider.Issuer(), provider.ClientID, provider.ClientSecret, nil, time.Now, true)
	passwordVerifier := newOIDCPasswordVerifier(t)
	service, err := identity.NewOIDCService(repo, providerAdapter, provider.Issuer(), provider.ClientID, "Test IdP", publicURL, time.Now, nil, passwordVerifier.VerifyCurrentPassword)
	if err != nil {
		t.Fatal(err)
	}
	sessions := &fakeSessionService{principal: identity.Principal{UserID: "user-1", Login: "owner"}, expires: time.Now().Add(time.Hour)}
	return repo, provider, service, sessions, oidcRouter(service, publicURL, sessions)
}

func doOIDCStart(t *testing.T, mux http.Handler, purpose string, currentSession string) (url.Values, string) {
	return doOIDCStartWithPrevious(t, mux, purpose, currentSession, "")
}
func doOIDCStartWithPrevious(t *testing.T, mux http.Handler, purpose, currentSession, previous string) (url.Values, string) {
	t.Helper()
	body := `{"purpose":"` + purpose + `"}`
	if purpose == "link" {
		body = `{"purpose":"link","currentPassword":"` + oidcTestPassword + `"}`
	}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oidc/start", strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Origin", oidcTestPublicURL)
	if currentSession != "" {
		r.AddCookie(&http.Cookie{Name: "tendo_session", Value: currentSession})
	}
	if previous != "" {
		r.AddCookie(&http.Cookie{Name: "tendo_oidc", Value: previous})
	}
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != 200 {
		t.Fatalf("start status=%d body=%s", w.Code, w.Body)
	}
	var result struct {
		AuthorizationURL string `json:"authorizationUrl"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	cookie := w.Result().Cookies()[0]
	return mustParseURL(t, result.AuthorizationURL), cookie.Value
}
func mustParseURL(t *testing.T, raw string) url.Values {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return u.Query()
}
func performOIDCCallback(t *testing.T, p *testoidc.Provider, mux http.Handler, authQuery url.Values, flowCookie, oldSession string) *httptest.ResponseRecorder {
	t.Helper()
	authURL := p.Issuer() + "/authorize?" + authQuery.Encode()
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Get(authURL)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusFound {
		b, _ := io.ReadAll(response.Body)
		t.Fatalf("authorize status=%d body=%s", response.StatusCode, b)
	}
	location, err := url.Parse(response.Header.Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodGet, location.RequestURI(), nil)
	r.AddCookie(&http.Cookie{Name: "tendo_oidc", Value: flowCookie})
	if oldSession != "" {
		r.AddCookie(&http.Cookie{Name: "tendo_session", Value: oldSession})
	}
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	return w
}
func TestOIDCLatestFlowAttemptWinsHTTP(t *testing.T) {
	_, p, _, _, mux := newRealOIDCHTTP(t, "subject-1")
	firstQuery, firstCookie := doOIDCStart(t, mux, "login", "")
	secondQuery, secondCookie := doOIDCStartWithPrevious(t, mux, "login", "", firstCookie)
	old := performOIDCCallback(t, p, mux, firstQuery, firstCookie, "")
	if old.Header().Get("Location") != "/login#oidcError=invalid_flow" {
		t.Fatalf("first flow callback=%s", old.Header().Get("Location"))
	}
	if len(secondQuery) == 0 || secondCookie == firstCookie {
		t.Fatal("second flow was not created")
	}
}
func TestOIDCFailureRedirectAndCookies(t *testing.T) {
	for _, tc := range []struct {
		name, subject, location string
		jwksOutage              bool
		wantCookies             []string
	}{
		{name: "unknown identity", subject: "unknown-subject", location: "/login#oidc=continue", wantCookies: []string{"tendo_oidc", "tendo_oidc_pending"}},
		{name: "JWKS outage", subject: "subject-1", location: "/login#oidcError=unavailable", jwksOutage: true, wantCookies: []string{"tendo_oidc"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo, provider, _, _, mux := newRealOIDCHTTP(t, tc.subject)
			if tc.jwksOutage {
				provider.Faults.JWKSUnavailable = true
			}
			query, flow := doOIDCStart(t, mux, "login", "")
			w := performOIDCCallback(t, provider, mux, query, flow, "")
			if w.Code != http.StatusSeeOther || w.Header().Get("Location") != tc.location || w.Body.Len() != 0 || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Referrer-Policy") != "no-referrer" {
				t.Fatalf("status=%d location=%q headers=%v body=%q", w.Code, w.Header().Get("Location"), w.Header(), w.Body.String())
			}
			cookies := w.Result().Cookies()
			if len(cookies) != len(tc.wantCookies) {
				t.Fatalf("cookies=%+v Set-Cookie=%q", cookies, w.Header().Values("Set-Cookie"))
			}
			for index, want := range tc.wantCookies {
				cookie := cookies[index]
				if cookie.Name != want || cookie.Path != "/" || !cookie.HttpOnly || cookie.Secure || cookie.SameSite != http.SameSiteLaxMode {
					t.Fatalf("cookie %d=%+v Set-Cookie=%q", index, cookie, w.Header().Values("Set-Cookie"))
				}
			}
			if cookies[0].Value != "" || cookies[0].MaxAge >= 0 {
				t.Fatalf("flow cookie not cleared: %+v", cookies[0])
			}
			if len(repo.sessions) != 1 || len(repo.flows) != 0 {
				t.Fatalf("failure persisted session or left flow: sessions=%d flows=%d", len(repo.sessions), len(repo.flows))
			}
		})
	}
}

func TestOIDCLoginHTTPRoundTrip(t *testing.T) {
	repo, p, _, _, mux := newRealOIDCHTTP(t, "subject-1")
	repo.identities[p.Issuer()+"\x00subject-1"] = "user-1"
	query, flow := doOIDCStart(t, mux, "login", "")
	w := performOIDCCallback(t, p, mux, query, flow, "")
	if w.Code != 303 || w.Header().Get("Location") != "/" || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Referrer-Policy") != "no-referrer" || w.Body.Len() != 0 {
		t.Fatalf("status=%d headers=%v body=%q", w.Code, w.Header(), w.Body.String())
	}
	cookies := w.Result().Cookies()
	if len(cookies) != 2 {
		t.Fatalf("cookies=%v", cookies)
	}
	var session string
	cleared := false
	for _, c := range cookies {
		if c.Name == "tendo_oidc" && c.MaxAge < 0 && c.Value == "" {
			cleared = true
		}
		if c.Name == "tendo_session" && c.Value != "" {
			session = c.Value
		}
	}
	if !cleared || session == "" {
		t.Fatalf("flow cleared=%v session=%q", cleared, session)
	}
	for _, cookie := range cookies {
		if cookie.Name == "tendo_session" && (cookie.Path != "/" || !cookie.HttpOnly || cookie.Secure || cookie.SameSite != http.SameSiteLaxMode || cookie.MaxAge != int(identity.SessionLifetime/time.Second)) {
			t.Fatalf("session cookie attributes=%+v", cookie)
		}
	}
	sum := sha256.Sum256([]byte(session))
	if _, ok := repo.sessions[string(sum[:])]; !ok {
		t.Fatal("new session not stored")
	}
}
func TestOIDCLinkHTTPRoundTripRevokesOldSession(t *testing.T) {
	repo, p, _, _, mux := newRealOIDCHTTP(t, "subject-1")
	old := "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"
	query, flow := doOIDCStart(t, mux, "link", old)
	w := performOIDCCallback(t, p, mux, query, flow, old)
	if w.Code != 303 || w.Header().Get("Location") != "/account#oidc=connected" || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Referrer-Policy") != "no-referrer" || w.Body.Len() != 0 {
		t.Fatalf("status=%d headers=%v body=%q", w.Code, w.Header(), w.Body.String())
	}
	var session string
	cookies := w.Result().Cookies()
	for _, c := range cookies {
		if c.Name == "tendo_session" {
			session = c.Value
		}
	}
	if len(cookies) != 2 || session == "" {
		t.Fatalf("missing new session or flow clearing cookie: %+v", cookies)
	}
	for _, cookie := range cookies {
		if cookie.Name == "tendo_oidc" && (cookie.Value != "" || cookie.MaxAge >= 0 || cookie.Path != "/" || !cookie.HttpOnly || cookie.SameSite != http.SameSiteLaxMode) {
			t.Fatalf("flow cookie clearing attributes=%+v", cookie)
		}
		if cookie.Name == "tendo_session" && (cookie.Path != "/" || !cookie.HttpOnly || cookie.Secure || cookie.SameSite != http.SameSiteLaxMode || cookie.MaxAge != int(identity.SessionLifetime/time.Second)) {
			t.Fatalf("session cookie attributes=%+v", cookie)
		}
	}
	oldHash := sha256.Sum256([]byte(old))
	if _, ok := repo.sessions[string(oldHash[:])]; ok {
		t.Fatal("old session remains active")
	}
	newHash := sha256.Sum256([]byte(session))
	if _, ok := repo.sessions[string(newHash[:])]; !ok {
		t.Fatal("new session not stored")
	}
	linked, err := repo.Linked(context.Background(), "user-1", p.Issuer())
	if err != nil || !linked {
		t.Fatalf("linked=%v err=%v", linked, err)
	}
}
func TestOIDCUnknownIdentitySetsOnlyPendingCookie(t *testing.T) {
	_, p, _, _, mux := newRealOIDCHTTP(t, "unknown-subject")
	query, flow := doOIDCStart(t, mux, "login", "")
	w := performOIDCCallback(t, p, mux, query, flow, "")
	if w.Code != 303 || w.Header().Get("Location") != "/login#oidc=continue" || w.Body.Len() != 0 {
		t.Fatalf("status=%d location=%s body=%q", w.Code, w.Header().Get("Location"), w.Body.String())
	}
	var pending *http.Cookie
	for _, c := range w.Result().Cookies() {
		switch c.Name {
		case "tendo_session":
			t.Fatalf("session cookie set for an unlinked identity: %+v", c)
		case "tendo_oidc_pending":
			pending = c
		}
	}
	if pending == nil || pending.Value == "" || pending.MaxAge != 600 || pending.Path != "/" || !pending.HttpOnly || pending.Secure || pending.SameSite != http.SameSiteLaxMode {
		t.Fatalf("pending cookie=%+v", pending)
	}
}
func TestOIDCRedirectURIIgnoresForgedHost(t *testing.T) {
	_, p, _, _, mux := newRealOIDCHTTP(t, "subject-1")
	body := `{"purpose":"login"}`
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oidc/start", strings.NewReader(body))
	r.RemoteAddr = "203.0.113.10:1234"
	r.Host = "forged.test"
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Origin", oidcTestPublicURL)
	r.Header.Set("X-Forwarded-Host", "attacker.test")
	r.Header.Set("X-Forwarded-Proto", "https")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != 200 {
		t.Fatalf("status=%d body=%s", w.Code, w.Body)
	}
	var out struct {
		AuthorizationURL string `json:"authorizationUrl"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &out)
	u, _ := url.Parse(out.AuthorizationURL)
	if got := u.Query().Get("redirect_uri"); got != oidcTestPublicURL+"/api/v1/auth/oidc/callback" {
		t.Fatalf("redirect_uri=%q", got)
	}
	_ = p
}
func TestOIDCCallbackRequestLogOmitsSecrets(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, nil))
	callback := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Location", "/login#oidcError=invalid_flow")
		w.WriteHeader(http.StatusSeeOther)
	})
	wrapped := httpx.NewAppWithLogger(nil, time.Second, nil, httpx.OriginPolicy{PublicURL: oidcTestPublicURL}, func(r chi.Router) { r.Get("/api/v1/auth/oidc/callback", callback) }, logger)
	r := httptest.NewRequest(http.MethodGet, "http://tendo.test/api/v1/auth/oidc/callback?code=private-code&state=private-state", nil)
	r.AddCookie(&http.Cookie{Name: "tendo_oidc", Value: "private-cookie"})
	response := httptest.NewRecorder()
	wrapped.ServeHTTP(response, r)
	if response.Code != http.StatusSeeOther {
		t.Fatalf("status=%d", response.Code)
	}
	for _, secret := range []string{"private-code", "private-state", "private-cookie", "code="} {
		if strings.Contains(logs.String(), secret) {
			t.Fatalf("request log contains %q: %s", secret, logs.String())
		}
	}
}

// TestOIDCValidationProblemMatchesGeneratedModel decodes the OIDC 422 body into
// the generated model. oapi-codegen v2.8.0 types the `const: 422` status as the
// OIDCValidationProblemStatus enum; the wire value must remain the integer 422.
func TestOIDCValidationProblemMatchesGeneratedModel(t *testing.T) {
	for body, field := range map[string]apimodel.OIDCValidationProblemField{
		`{"purpose":"invalid"}`: apimodel.OIDCValidationProblemFieldPurpose,
		`{"purpose":"link"}`:    apimodel.OIDCValidationProblemFieldCurrentPassword,
	} {
		r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oidc/start", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		oidcRouter(&oidcHTTPFake{}, "http://localhost", &fakeSessionService{}).ServeHTTP(w, r)
		var got apimodel.OIDCValidationProblem
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		if w.Code != 422 || got.Status != apimodel.N422 || !got.Status.Valid() || got.Code != apimodel.OIDCValidationProblemCodeInvalidValue || !got.Code.Valid() || got.Field != field || !strings.Contains(w.Body.String(), `"status":422`) {
			t.Fatalf("%s: status=%d body=%s", body, w.Code, w.Body)
		}
	}
	if apimodel.OIDCValidationProblemStatus(400).Valid() {
		t.Fatal("generated status enum accepted a non-422 value")
	}
}

// --- V4-10 pending continuation and first-login decision table ---

func (r *oidcMemRepo) ResolveLogin(_ context.Context, req identity.OIDCLoginRequest) (identity.OIDCLoginOutcome, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	key := req.Verified.Issuer + "\x00" + req.Verified.Subject
	if user, linked := r.identities[key]; linked {
		r.sessions[string(req.Session.TokenHash)] = identity.SessionInfo{ID: "resolved", Principal: identity.Principal{UserID: user, Login: "owner"}, ExpiresAt: req.Session.ExpiresAt}
		return identity.OIDCLoginOutcome{Resolution: identity.OIDCLoginSignedIn, Invitation: identity.OIDCInvitationNone}, nil
	}
	r.pending[string(req.PendingHandleHash)] = req
	return identity.OIDCLoginOutcome{Resolution: identity.OIDCLoginNeedsPending}, nil
}

func (r *oidcMemRepo) ReadPendingLogin(_ context.Context, handle []byte, now time.Time, issuer, client string) (identity.OIDCPendingStatus, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	pending, found := r.pending[string(handle)]
	if !found || !pending.PendingExpiresAt.After(now) || pending.Verified.Issuer != issuer || pending.ClientID != client {
		return identity.OIDCPendingStatus{}, identity.ErrOIDCPendingNotFound
	}
	return identity.OIDCPendingStatus{ExpiresAt: pending.PendingExpiresAt, EmailVerified: pending.Verified.EmailVerified, Invitation: len(pending.InviteTokenHash) > 0}, nil
}

func (r *oidcMemRepo) consumePending(handle []byte, now time.Time, issuer, client string) (identity.OIDCLoginRequest, bool) {
	pending, found := r.pending[string(handle)]
	if !found || !pending.PendingExpiresAt.After(now) || pending.Verified.Issuer != issuer || pending.ClientID != client {
		return identity.OIDCLoginRequest{}, false
	}
	delete(r.pending, string(handle))
	return pending, true
}

func (r *oidcMemRepo) CreatePendingAccount(_ context.Context, params identity.OIDCPendingAccountParams) (identity.OIDCPendingAccountOutcome, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	pending, found := r.consumePending(params.HandleHash, params.Now, params.Issuer, params.ClientID)
	if !found {
		return identity.OIDCPendingAccountOutcome{}, identity.ErrOIDCPendingNotFound
	}
	key := pending.Verified.Issuer + "\x00" + pending.Verified.Subject
	if _, linked := r.identities[key]; linked {
		return identity.OIDCPendingAccountOutcome{}, identity.ErrOIDCConflict
	}
	userID := "jit-" + params.Login
	r.identities[key] = userID
	r.sessions[string(params.Session.TokenHash)] = identity.SessionInfo{ID: "pending", Principal: identity.Principal{UserID: userID, Login: params.Login}, ExpiresAt: params.Session.ExpiresAt}
	return identity.OIDCPendingAccountOutcome{UserID: userID, Login: params.Login, Invitation: identity.OIDCInvitationNone}, nil
}

func (r *oidcMemRepo) LinkPendingAccount(_ context.Context, params identity.OIDCPendingLinkParams) (identity.OIDCPendingLinkOutcome, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	pending, found := r.consumePending(params.HandleHash, params.Now, params.Issuer, params.ClientID)
	if !found {
		return identity.OIDCPendingLinkOutcome{}, identity.ErrOIDCPendingNotFound
	}
	if r.credentials[params.UserID] != params.VerifiedPasswordHash {
		return identity.OIDCPendingLinkOutcome{}, identity.ErrInvalidCredentials
	}
	key := pending.Verified.Issuer + "\x00" + pending.Verified.Subject
	if _, linked := r.identities[key]; linked {
		return identity.OIDCPendingLinkOutcome{Conflict: true}, nil
	}
	r.identities[key] = params.UserID
	r.sessions[string(params.Session.TokenHash)] = identity.SessionInfo{ID: "pending", Principal: identity.Principal{UserID: params.UserID, Login: "owner"}, ExpiresAt: params.Session.ExpiresAt}
	return identity.OIDCPendingLinkOutcome{UserID: params.UserID, Login: "owner", Invitation: identity.OIDCInvitationNone, EmailSaved: pending.Verified.EmailVerified}, nil
}

func (r *oidcMemRepo) RecordPendingFailure(_ context.Context, handle []byte, _ time.Time) (bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, found := r.pending[string(handle)]; !found {
		return false, nil
	}
	r.attempts[string(handle)]++
	if r.attempts[string(handle)] >= 5 {
		delete(r.pending, string(handle))
		return true, nil
	}
	return false, nil
}

func (r *oidcMemRepo) CancelPendingLogin(_ context.Context, handle []byte) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.pending, string(handle))
	return nil
}

func (r *oidcMemRepo) FindPendingInvitation(_ context.Context, _ []byte, _ time.Time) (bool, error) {
	return false, nil
}

func (r *oidcMemRepo) DiscardOIDCAccount(_ context.Context, params identity.OIDCDiscardParams) (identity.OIDCPendingStatus, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if params.UserID != "jit-user" {
		return identity.OIDCPendingStatus{}, identity.ErrOIDCAccountNotDiscardable
	}
	r.pending[string(params.HandleHash)] = identity.OIDCLoginRequest{
		Verified:         identity.OIDCVerifiedIdentity{Issuer: params.Issuer, Subject: "subject-1"},
		ClientID:         params.ClientID,
		PendingExpiresAt: params.ExpiresAt,
	}
	for hash, info := range r.sessions {
		if info.Principal.UserID == params.UserID {
			delete(r.sessions, hash)
		}
	}
	return identity.OIDCPendingStatus{ExpiresAt: params.ExpiresAt}, nil
}

func (r *oidcMemRepo) FindLogin(_ context.Context, login string) (identity.LoginRecord, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for userID, hash := range r.credentials {
		if userID == "user-1" && login == "owner" {
			return identity.LoginRecord{Principal: identity.Principal{UserID: userID, Login: login}, PasswordHash: hash}, nil
		}
	}
	return identity.LoginRecord{}, identity.ErrNotFound
}
