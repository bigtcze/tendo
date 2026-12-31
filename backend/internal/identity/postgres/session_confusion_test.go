package postgres

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/identity"
	identityhttp "github.com/bigtcze/tendo/backend/internal/identity/httpapi"
	"github.com/bigtcze/tendo/backend/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

// confusionTables hold every browser session, MCP credential, their audit and
// the account credentials: a refused confused credential must create, use,
// consume, rotate or revoke none of them.
var confusionTables = []string{"user_accounts", "local_credentials", "password_reset_tokens", "user_sessions", "oidc_identities", "oidc_pending_logins",
	"mcp_clients", "mcp_authorization_requests", "mcp_authorization_codes", "mcp_grants", "mcp_access_tokens",
	"mcp_refresh_tokens", "mcp_grant_events"}

// confusionDigest renders every row of every confusion table, all columns, in a
// stable order, so any insert, update or delete changes the result. The account
// activity stamp (ADR 0030) is part of user_accounts and is compared here: a
// refused credential that stamps an account fails the test.
func (e *mcpEnv) confusionDigest(t *testing.T) string {
	t.Helper()
	return e.digestTables(t, "")
}

// confusionDigestAfterAuthentication is the same digest with the acting
// account's last_activity_at left out of user_accounts. It is used only for a
// step that authenticates as actor and then refuses (ADR 0030 stamps the
// caller's own row). Every other account's stamp and every other column stays
// compared.
func (e *mcpEnv) confusionDigestAfterAuthentication(t *testing.T, actor string) string {
	t.Helper()
	return e.digestTables(t, actor)
}

// digestTables renders the confusion tables. A non-empty actor drops only that
// account's last_activity_at from user_accounts; an empty actor compares it.
func (e *mcpEnv) digestTables(t *testing.T, actor string) string {
	t.Helper()
	parts := make([]string, 0, len(confusionTables))
	for _, table := range confusionTables {
		var digest string
		query := `SELECT count(*)::text||':'||coalesce(md5(string_agg(r::text, ',' ORDER BY r::text)), '-') FROM ` + table + ` r`
		var args []any
		if table == "user_accounts" && actor != "" {
			// Only the acting row loses its stamp; every other row keeps it.
			query = `SELECT count(*)::text||':'||coalesce(md5(string_agg(j::text, ',' ORDER BY j::text)), '-') FROM (SELECT CASE WHEN r.id = $1::uuid THEN to_jsonb(r) - 'last_activity_at' ELSE to_jsonb(r) END AS j FROM user_accounts r) s`
			args = []any{actor}
		}
		if err := e.admin.QueryRow(e.ctx, query, args...).Scan(&digest); err != nil {
			t.Fatalf("digest %s: %v", table, err)
		}
		parts = append(parts, table+"="+digest)
	}
	return strings.Join(parts, " ")
}

// newJITOIDCAccount signs a brand-new subject in through the production OIDC
// just-in-time path (ResolveLogin, then CreatePendingAccount), so the account
// has no local credential and its only session is the OIDC session that path
// recorded. It returns the account ID and the session token plaintext.
func (e *mcpEnv) newJITOIDCAccount(t *testing.T, subject, login string) (string, string) {
	t.Helper()
	repo := jitRepo(e.app)
	now := e.clock.now()
	var handle [32]byte
	if _, err := rand.Read(handle[:]); err != nil {
		t.Fatal(err)
	}
	verified := identity.OIDCVerifiedIdentity{Issuer: jitIssuer, Subject: subject, Email: login + "@example.test", EmailVerified: true}
	if outcome := jitResolve(t, repo, verified, handle[:], now, nil); outcome.Resolution != identity.OIDCLoginNeedsPending {
		t.Fatalf("first OIDC login outcome=%+v", outcome)
	}
	token := randomMCPSecret(t)
	hash := sha256.Sum256([]byte(token))
	outcome, err := repo.CreatePendingAccount(e.ctx, identity.OIDCPendingAccountParams{
		HandleHash: handle[:], Issuer: jitIssuer, ClientID: jitClient, Login: login, Now: now,
		Session: identity.NewSession{Method: identity.SignInOIDC, TokenHash: hash[:], CreatedAt: now, ExpiresAt: now.Add(time.Hour)},
	})
	if err != nil {
		t.Fatalf("create OIDC account: %v", err)
	}
	var credentials int
	if err = e.admin.QueryRow(e.ctx, `SELECT count(*) FROM local_credentials WHERE user_id=$1::uuid`, outcome.UserID).Scan(&credentials); err != nil || credentials != 0 {
		t.Fatalf("OIDC-only account local credentials=%d err=%v", credentials, err)
	}
	return outcome.UserID, token
}

// confusionRouter composes the production session and password-change
// handlers over the real PostgreSQL services on env's clock.
func (e *mcpEnv) confusionRouter(t *testing.T) (http.Handler, *identity.SessionService, *identity.PasswordChangeService) {
	t.Helper()
	sessions, err := identity.NewSessionService(New(e.app, nil), e.clock.now)
	if err != nil {
		t.Fatal(err)
	}
	change, err := identity.NewPasswordChangeService(NewPasswordChangeRepository(e.app), e.clock.now)
	if err != nil {
		t.Fatal(err)
	}
	change.SetPasswordHasher(func(password string) (string, error) { return "hash:" + password, nil })
	change.SetPasswordVerifier(fakeCredentialVerifier)
	sessionHandler := identityhttp.NewSession(sessions, "http://localhost")
	r := chi.NewRouter()
	sessionHandler.Register(r)
	identityhttp.NewPasswordChange(change, sessionHandler).Register(r)
	return r, sessions, change
}

// confusionRequest sends one request with token as the only tendo_session
// cookie, from its own client address so no rate limit is shared.
func confusionRequest(h http.Handler, method, path, body, token string, seq int) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	r.AddCookie(&http.Cookie{Name: "tendo_session", Value: token})
	r = httpx.WithRequestMetadata(r, httpx.RequestMetadata{ClientIP: fmt.Sprintf("198.51.100.%d", seq)})
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func problemCode(t *testing.T, w *httptest.ResponseRecorder) string {
	t.Helper()
	var body struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("problem body %q: %v", w.Body, err)
	}
	return body.Code
}

// clearsSessionCookie reports whether the response expires the session cookie.
func clearsSessionCookie(w *httptest.ResponseRecorder) bool {
	for _, c := range w.Result().Cookies() {
		if c.Name == "tendo_session" && c.Value == "" && c.MaxAge < 0 {
			return true
		}
	}
	return false
}

const confusionPasswordBody = `{"currentPassword":"mcp-test","newPassword":"a brand new long password"}`

// TestSessionConfusionAgainstPostgres is the end-to-end session-confusion
// matrix of SECURITY "Authorization invariants", ADR 0018 (the recorded session
// kind is authoritative) and ADR 0023 (an MCP grant is never a browser session,
// and a session is never a bearer): an MCP OAuth
// credential is never a browser session, a browser session is never an MCP
// credential, and a real OIDC session can never change a local password. Every
// credential is real and live (issued through the production MCP flow or the
// production OIDC just-in-time path), every refusal is pinned to its exact
// status and code, and every refusal is proved to have written nothing.
func TestSessionConfusionAgainstPostgres(t *testing.T) {
	env := newMCPEnv(t)
	router, sessions, change := env.confusionRouter(t)

	localUser, localSession := env.newAccount(t, "confusion_local")
	tokens, err := env.exchange(env.issue(t, localUser, localSession))
	if err != nil {
		t.Fatalf("exchange: %v", err)
	}
	// A confused PATCH /api/v1/session would move this default and change
	// user_accounts, so that row is caught by the digest as well as the status.
	var house string
	if err = env.admin.QueryRow(env.ctx, `INSERT INTO households(name,timezone) VALUES('confusion home','UTC') RETURNING id::text`).Scan(&house); err != nil {
		t.Fatal(err)
	}
	if _, err = env.admin.Exec(env.ctx, `INSERT INTO household_memberships(user_id,household_id,role) VALUES($1::uuid,$2::uuid,'admin')`, localUser, house); err != nil {
		t.Fatal(err)
	}
	oidcUser, oidcSession := env.newJITOIDCAccount(t, "subject-confusion", "member-confusion1")

	// Every credential is live before the matrix runs, so each refusal below is
	// about the credential's kind, not about a dead token.
	if _, err = env.svc.VerifyAccessToken(env.ctx, tokens.AccessToken); err != nil {
		t.Fatalf("issued access token does not verify: %v", err)
	}
	for _, s := range []struct {
		token, user string
		kind        identity.SignInMethod
	}{{localSession, localUser, identity.SignInPassword}, {oidcSession, oidcUser, identity.SignInOIDC}} {
		info, lookupErr := sessions.Lookup(env.ctx, s.token)
		if lookupErr != nil || info.Principal.UserID != s.user || info.SignInMethod != s.kind {
			t.Fatalf("session of %s: info=%+v err=%v", s.user, info, lookupErr)
		}
	}

	seq := 0
	next := func() int { seq++; return seq }

	t.Run("MCP tokens are not browser sessions", func(t *testing.T) {
		for _, mcp := range []struct{ name, token string }{
			{"access token", tokens.AccessToken},
			{"refresh token", tokens.RefreshToken},
		} {
			if _, lookupErr := sessions.Lookup(env.ctx, mcp.token); !errors.Is(lookupErr, identity.ErrUnauthenticated) {
				t.Fatalf("%s as a session lookup: %v", mcp.name, lookupErr)
			}
			for _, call := range []struct{ method, path, body string }{
				{http.MethodGet, "/api/v1/session", ""},
				{http.MethodPatch, "/api/v1/session", `{"defaultHouseholdId":"` + house + `"}`},
				{http.MethodPost, "/api/v1/auth/password", confusionPasswordBody},
			} {
				before := env.confusionDigest(t)
				w := confusionRequest(router, call.method, call.path, call.body, mcp.token, next())
				if w.Code != http.StatusUnauthorized || problemCode(t, w) != "unauthenticated" || !clearsSessionCookie(w) {
					t.Fatalf("%s as cookie on %s %s: status=%d body=%s set-cookie=%v", mcp.name, call.method, call.path, w.Code, w.Body, w.Header().Values("Set-Cookie"))
				}
				if after := env.confusionDigest(t); after != before {
					t.Fatalf("%s as cookie on %s %s wrote state:\nbefore %s\nafter  %s", mcp.name, call.method, call.path, before, after)
				}
			}
			// Signing out with an MCP token as the cookie deletes no session
			// and revokes no grant: it names no browser session at all.
			before := env.confusionDigest(t)
			if w := confusionRequest(router, http.MethodDelete, "/api/v1/session", "", mcp.token, next()); w.Code != http.StatusNoContent {
				t.Fatalf("%s as cookie on sign-out: status=%d body=%s", mcp.name, w.Code, w.Body)
			}
			if after := env.confusionDigest(t); after != before {
				t.Fatalf("%s as cookie on sign-out wrote state:\nbefore %s\nafter  %s", mcp.name, before, after)
			}
		}
	})

	t.Run("browser sessions are not MCP credentials", func(t *testing.T) {
		for _, s := range []struct{ name, token string }{
			{"password session", localSession},
			{"OIDC session", oidcSession},
		} {
			before := env.confusionDigest(t)
			if _, verifyErr := env.svc.VerifyAccessToken(env.ctx, s.token); !errors.Is(verifyErr, identity.ErrMCPInvalidToken) {
				t.Fatalf("%s as bearer: %v", s.name, verifyErr)
			}
			if _, refreshErr := env.refresh(s.token); !errors.Is(refreshErr, identity.ErrMCPInvalidGrant) {
				t.Fatalf("%s as refresh token: %v", s.name, refreshErr)
			}
			if _, exchangeErr := env.exchange(s.token); !errors.Is(exchangeErr, identity.ErrMCPInvalidGrant) {
				t.Fatalf("%s as authorization code: %v", s.name, exchangeErr)
			}
			// RFC 7009: an unknown token is a silent success that revokes nothing.
			if revokeErr := env.svc.RevokeToken(env.ctx, identity.MCPTokenRevocation{Token: s.token, ClientID: mcpTestClientID}); revokeErr != nil {
				t.Fatalf("%s as revocation token: %v", s.name, revokeErr)
			}
			if after := env.confusionDigest(t); after != before {
				t.Fatalf("%s as an MCP credential wrote state:\nbefore %s\nafter  %s", s.name, before, after)
			}
		}
	})

	t.Run("a real OIDC session cannot change a local password", func(t *testing.T) {
		// The HTTP request authenticates the OIDC session, so it stamps that
		// account's last_activity_at (ADR 0030) before the refusal. That one
		// caller-owned stamp is the only change allowed; every other column of
		// every row, and every other account's stamp, must stay byte-identical.
		before := env.confusionDigestAfterAuthentication(t, oidcUser)
		w := confusionRequest(router, http.MethodPost, "/api/v1/auth/password", confusionPasswordBody, oidcSession, next())
		if w.Code != http.StatusForbidden || problemCode(t, w) != "local_session_required" || len(w.Header().Values("Set-Cookie")) != 0 {
			t.Fatalf("OIDC session password change: status=%d body=%s set-cookie=%v", w.Code, w.Body, w.Header().Values("Set-Cookie"))
		}
		if after := env.confusionDigestAfterAuthentication(t, oidcUser); after != before {
			t.Fatalf("refused OIDC password change wrote state:\nbefore %s\nafter  %s", before, after)
		}
		// A caller that misreports the session kind still meets the account's
		// missing local credential inside the service. The service path does not
		// authenticate through HTTP and stamps nothing, so every column is exact.
		info, lookupErr := sessions.Lookup(env.ctx, oidcSession)
		if lookupErr != nil {
			t.Fatal(lookupErr)
		}
		exact := env.confusionDigest(t)
		if _, changeErr := change.ChangePassword(env.ctx, identity.ChangePasswordInput{
			Principal: info.Principal, SignInMethod: identity.SignInPassword, SessionToken: oidcSession,
			CurrentPassword: "mcp-test", NewPassword: "a brand new long password",
		}); !errors.Is(changeErr, identity.ErrLocalSessionRequired) {
			t.Fatalf("misreported OIDC session change: %v", changeErr)
		}
		if after := env.confusionDigest(t); after != exact {
			t.Fatalf("misreported OIDC change wrote state:\nbefore %s\nafter  %s", exact, after)
		}
		// The refusal signed nobody out: the OIDC session still resolves.
		if w = confusionRequest(router, http.MethodGet, "/api/v1/session", "", oidcSession, next()); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"signInMethod":"oidc"`) {
			t.Fatalf("OIDC session after the refusal: status=%d body=%s", w.Code, w.Body)
		}
	})

	// The refusals revoked nothing: the MCP grant, the password session and the
	// OIDC session all still work.
	if _, err = env.svc.VerifyAccessToken(env.ctx, tokens.AccessToken); err != nil {
		t.Fatalf("access token after the matrix: %v", err)
	}
	if g := env.grantOf(t, localUser); g.revoked {
		t.Fatalf("grant revoked by a refused confusion: %+v", g)
	}
	for _, token := range []string{localSession, oidcSession} {
		if _, err = sessions.Lookup(env.ctx, token); err != nil {
			t.Fatalf("session lost by a refused confusion: %v", err)
		}
	}
	// Last, because it rotates the pair: the refresh token was live throughout,
	// so its refusals as a cookie were about its kind.
	if _, err = env.refresh(tokens.RefreshToken); err != nil {
		t.Fatalf("refresh token after the matrix: %v", err)
	}
}
