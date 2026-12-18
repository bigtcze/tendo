package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/sha3"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/config"
	"github.com/bigtcze/tendo/backend/internal/platform/database"
	"github.com/bigtcze/tendo/backend/internal/platform/security"
	"github.com/jackc/pgx/v5/pgxpool"
)

// TENDO_TOKEN_DIGEST switch, end to end over real PostgreSQL (#795). The same
// database serves a SHA-256 installation and then the same installation with
// TENDO_TOKEN_DIGEST=sha3-256. The production composition is built twice from
// config.Config, so the test proves the setting reaches the session service.
// Pass criteria: a session issued before the switch is refused after it; a fresh
// login stores the SHA3-256 digest of its token and no SHA-256 row; a password
// change under SHA3-256 succeeds, so the password service shares the session
// digest; and a downgrade back to SHA-256 refuses the SHA3-256 session (the
// symmetric case).
func TestTokenDigestSwitchAgainstPostgres(t *testing.T) {
	appURL, adminURL := os.Getenv("TEST_DATABASE_URL"), os.Getenv("TEST_DATABASE_ADMIN_URL")
	if appURL == "" && adminURL == "" {
		t.Skip("real PostgreSQL integration environment is not configured")
	}
	if appURL == "" || adminURL == "" {
		t.Fatal("TEST_DATABASE_URL and TEST_DATABASE_ADMIN_URL are both required for the token digest composition test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	t.Cleanup(cancel)
	open := func(url string) *pgxpool.Pool {
		pool, err := pgxpool.New(ctx, url)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(pool.Close)
		return pool
	}
	admin, app := open(adminURL), open(appURL)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = admin.Exec(ctx, `TRUNCATE user_accounts, user_sessions, local_credentials CASCADE; UPDATE installation_state SET setup_required=true`)
	})
	if _, err := admin.Exec(ctx, `TRUNCATE user_accounts, user_sessions, local_credentials CASCADE; UPDATE installation_state SET setup_required=false`); err != nil {
		t.Fatal(err)
	}
	hash, err := security.HashPassword("correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	var userID string
	if err := admin.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES ('digest-owner') RETURNING id::text`).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, `INSERT INTO local_credentials(user_id, password_hash) VALUES ($1::uuid, $2)`, userID, hash); err != nil {
		t.Fatal(err)
	}

	sha256App := newDigestApp(t, app, config.Config{PublicURL: foreignPublicURL, DBTimeout: 5 * time.Second})
	before := digestLogin(t, sha256App, "digest-owner")
	if got := tokenHashes(t, ctx, admin, userID); len(got) != 1 || !bytes.Equal(got[0], sha256Of(before)) {
		t.Fatalf("default installation must store the SHA-256 digest; rows=%d", len(got))
	}
	if status := sessionStatus(sha256App, before); status != http.StatusOK {
		t.Fatalf("SHA-256 session before the switch: status %d", status)
	}

	// The operator switches the installation to SHA3-256 on the same database.
	sha3App := newDigestApp(t, app, config.Config{PublicURL: foreignPublicURL, DBTimeout: 5 * time.Second, TokenDigest: security.DigestSHA3256})
	if status := sessionStatus(sha3App, before); status != http.StatusUnauthorized {
		t.Fatalf("old SHA-256 session after the switch: status %d, want 401 (fail closed)", status)
	}
	fresh := digestLogin(t, sha3App, "digest-owner")
	if status := sessionStatus(sha3App, fresh); status != http.StatusOK {
		t.Fatalf("fresh SHA3-256 session: status %d", status)
	}
	rows := tokenHashes(t, ctx, admin, userID)
	var sawSHA3 bool
	for _, row := range rows {
		if bytes.Equal(row, sha3Of(fresh)) {
			sawSHA3 = true
		}
	}
	if !sawSHA3 {
		t.Fatal("fresh login did not store the SHA3-256 digest of its token")
	}
	for _, row := range rows {
		if bytes.Equal(row, sha256Of(fresh)) {
			t.Fatal("fresh login stored a SHA-256 digest of its token")
		}
	}

	// The password-change service shares the session digest: under SHA3-256 a
	// change made with the fresh session succeeds and returns a SHA3 session.
	changed := digestChangePassword(t, sha3App, fresh)
	if status := sessionStatus(sha3App, changed); status != http.StatusOK {
		t.Fatalf("SHA3-256 session after password change: status %d", status)
	}

	// Symmetric case: switching back to the default refuses the SHA3 session.
	if status := sessionStatus(sha256App, changed); status != http.StatusUnauthorized {
		t.Fatalf("SHA3-256 session after switching back to sha256: status %d, want 401", status)
	}
}

// digestChangePassword changes the password through the public route with the
// cookie token and returns the replacement session token.
func digestChangePassword(t *testing.T, app http.Handler, token string) string {
	t.Helper()
	body, err := json.Marshal(map[string]string{"currentPassword": "correct horse battery", "newPassword": "battery staple correct"})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, foreignPublicURL+"/api/v1/auth/password", strings.NewReader(string(body)))
	req.Header.Set("Origin", foreignPublicURL)
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(&http.Cookie{Name: "tendo_session", Value: token})
	w := httptest.NewRecorder()
	app.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("password change status %d body=%s", w.Code, w.Body)
	}
	for _, c := range w.Result().Cookies() {
		if c.Name == "tendo_session" {
			return c.Value
		}
	}
	t.Fatal("password change response carries no tendo_session cookie")
	return ""
}

// newDigestApp builds the production composition on the real pool. The
// fixed public URL keeps the cookie name and origin checks stable.
func newDigestApp(t *testing.T, pool *pgxpool.Pool, cfg config.Config) http.Handler {
	t.Helper()
	app, err := productionApp(cfg, pool, fakeSPA, make(chan struct{}))
	if err != nil {
		t.Fatal(err)
	}
	return app
}

// digestLogin signs in through the public route and returns the cookie token.
func digestLogin(t *testing.T, app http.Handler, login string) string {
	t.Helper()
	body, err := json.Marshal(map[string]string{"login": login, "password": "correct horse battery"})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, foreignPublicURL+"/api/v1/session", strings.NewReader(string(body)))
	req.Header.Set("Origin", foreignPublicURL)
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	app.ServeHTTP(w, req)
	if w.Code != http.StatusCreated && w.Code != http.StatusOK {
		t.Fatalf("login status %d body=%s", w.Code, w.Body)
	}
	for _, c := range w.Result().Cookies() {
		if c.Name == "tendo_session" {
			return c.Value
		}
	}
	t.Fatal("login response carries no tendo_session cookie")
	return ""
}

// sessionStatus reads the current session with the cookie token.
func sessionStatus(app http.Handler, token string) int {
	req := httptest.NewRequest(http.MethodGet, foreignPublicURL+"/api/v1/session", nil)
	req.Header.Set("Origin", foreignPublicURL)
	req.AddCookie(&http.Cookie{Name: "tendo_session", Value: token})
	w := httptest.NewRecorder()
	app.ServeHTTP(w, req)
	return w.Code
}

func tokenHashes(t *testing.T, ctx context.Context, admin *pgxpool.Pool, userID string) [][]byte {
	t.Helper()
	rows, err := admin.Query(ctx, `SELECT token_hash FROM user_sessions WHERE user_id = $1::uuid ORDER BY created_at`, userID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out [][]byte
	for rows.Next() {
		var h []byte
		if err := rows.Scan(&h); err != nil {
			t.Fatal(err)
		}
		out = append(out, h)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

func sha256Of(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

func sha3Of(token string) []byte {
	sum := sha3.Sum256([]byte(token))
	return sum[:]
}
