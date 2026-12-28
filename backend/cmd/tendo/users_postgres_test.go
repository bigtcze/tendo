package main

import (
	"bytes"
	"crypto/sha256"
	"log/slog"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/bigtcze/tendo/backend/internal/platform/database"
	"github.com/bigtcze/tendo/backend/internal/platform/security"
	"github.com/bigtcze/tendo/backend/internal/testpostgres"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	operatorOldPassword = "old operator password"
	operatorNewPassword = "new operator password"
)

// newOperatorDatabase creates a uniquely named database migrated to the current
// schema. It returns an administrator pool for seeding and the runtime URL the
// operator command reads from DATABASE_URL: the same role and parameters as
// TEST_DATABASE_URL, pointed at the new database.
func newOperatorDatabase(t *testing.T) (*pgxpool.Pool, string) {
	t.Helper()
	adminURL, appURL := os.Getenv("TEST_DATABASE_ADMIN_URL"), os.Getenv("TEST_DATABASE_URL")
	if adminURL == "" && appURL == "" {
		t.Skip("real PostgreSQL integration environment is not configured")
	}
	if adminURL == "" || appURL == "" {
		t.Fatal("TEST_DATABASE_URL and TEST_DATABASE_ADMIN_URL are both required")
	}
	ctx := t.Context()
	base, err := pgxpool.New(ctx, adminURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(base.Close)
	dbName := testpostgres.CreateDatabase(t, ctx, base)
	admin, err := pgxpool.NewWithConfig(ctx, testpostgres.PoolConfigForDatabase(t, adminURL, dbName))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	runtime, err := url.Parse(appURL)
	if err != nil {
		t.Fatal(err)
	}
	runtime.Path = "/" + dbName
	return admin, runtime.String()
}

// runtimeEnv exposes only DATABASE_URL, the way the operator's shell does.
func runtimeEnv(databaseURL string) func(string) string {
	return func(key string) string {
		if key == "DATABASE_URL" {
			return databaseURL
		}
		return ""
	}
}

// seedOperatorAccount inserts a login and, when password is non-empty, its
// local credential. It returns the user ID.
func seedOperatorAccount(t *testing.T, admin *pgxpool.Pool, login, password string) string {
	t.Helper()
	ctx := t.Context()
	var id string
	if err := admin.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES($1) RETURNING id::text`, login).Scan(&id); err != nil {
		t.Fatalf("seed account %s: %v", login, err)
	}
	if password == "" {
		return id
	}
	hash, err := security.HashPassword(password)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, `INSERT INTO local_credentials(user_id, password_hash) VALUES($1::uuid, $2)`, id, hash); err != nil {
		t.Fatalf("seed credential for %s: %v", login, err)
	}
	return id
}

// seedOperatorSession stores one unexpired password session for the account.
// The token itself is never needed: only its digest is persisted.
func seedOperatorSession(t *testing.T, admin *pgxpool.Pool, userID, label string) {
	t.Helper()
	digest := sha256.Sum256([]byte(label))
	if _, err := admin.Exec(t.Context(), `INSERT INTO user_sessions(user_id, token_hash, created_at, expires_at, sign_in_method)
		VALUES($1::uuid, $2, now(), now() + interval '1 day', 'password')`, userID, digest[:]); err != nil {
		t.Fatalf("seed session %s: %v", label, err)
	}
}

func operatorSessionCount(t *testing.T, admin *pgxpool.Pool, userID string) int {
	t.Helper()
	var n int
	if err := admin.QueryRow(t.Context(), `SELECT count(*) FROM user_sessions WHERE user_id=$1::uuid`, userID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func storedPasswordHash(t *testing.T, admin *pgxpool.Pool, userID string) string {
	t.Helper()
	var hash string
	if err := admin.QueryRow(t.Context(), `SELECT password_hash FROM local_credentials WHERE user_id=$1::uuid`, userID).Scan(&hash); err != nil {
		t.Fatalf("read credential for %s: %v", userID, err)
	}
	return hash
}

// captureSlog routes the default logger to a buffer for the test, the way an
// operator's log stream would show the reason for a refusal.
func captureSlog(t *testing.T) *bytes.Buffer {
	t.Helper()
	var logs bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() { slog.SetDefault(previous) })
	return &logs
}

// TestUsersSetPasswordResetsOnlyTheTargetAccount: the operator command replaces
// the stored hash so only the new password signs in, signs out every session of
// the target, and leaves other accounts' sessions alone.
func TestUsersSetPasswordResetsOnlyTheTargetAccount(t *testing.T) {
	admin, databaseURL := newOperatorDatabase(t)
	target := seedOperatorAccount(t, admin, "operator_target", operatorOldPassword)
	seedOperatorSession(t, admin, target, "target-first")
	seedOperatorSession(t, admin, target, "target-second")
	bystander := seedOperatorAccount(t, admin, "operator_bystander", operatorOldPassword)
	seedOperatorSession(t, admin, bystander, "bystander")

	var stdout, stderr bytes.Buffer
	code := runUsers([]string{"set-password", "--login", "operator_target"}, runtimeEnv(databaseURL),
		func() (string, error) { return operatorNewPassword, nil }, &stdout, &stderr)
	if code != 0 {
		t.Fatalf("exit=%d stderr=%q, want 0", code, stderr.String())
	}
	if want := "updated password for operator_target and signed out 2 session(s)"; !strings.Contains(stdout.String(), want) {
		t.Fatalf("stdout=%q, want %q", stdout.String(), want)
	}
	if strings.Contains(stdout.String()+stderr.String(), operatorNewPassword) {
		t.Fatal("the operator's new password was printed")
	}
	hash := storedPasswordHash(t, admin, target)
	if ok, err := security.VerifyPassword(hash, operatorNewPassword); err != nil || !ok {
		t.Fatalf("new password does not verify after reset: ok=%v err=%v", ok, err)
	}
	if ok, _ := security.VerifyPassword(hash, operatorOldPassword); ok {
		t.Fatal("old password still verifies after reset")
	}
	if n := operatorSessionCount(t, admin, target); n != 0 {
		t.Fatalf("target sessions after reset=%d, want 0", n)
	}
	if n := operatorSessionCount(t, admin, bystander); n != 1 {
		t.Fatalf("bystander sessions after another account's reset=%d, want 1", n)
	}
}

// TestUsersSetPasswordRefusalsChangeNothing: an unknown login and an OIDC-only
// account are refused with an operator-actionable reason. The target's
// credential and sessions stay exactly as they were, and an OIDC-only account
// never gains a local password.
func TestUsersSetPasswordRefusalsChangeNothing(t *testing.T) {
	admin, databaseURL := newOperatorDatabase(t)
	target := seedOperatorAccount(t, admin, "operator_target", operatorOldPassword)
	seedOperatorSession(t, admin, target, "target-session")
	oidcOnly := seedOperatorAccount(t, admin, "operator_oidc", "")
	if _, err := admin.Exec(t.Context(), `INSERT INTO oidc_identities(issuer, subject, user_id, created_at)
		VALUES('https://idp.example', 'operator-oidc-subject', $1::uuid, now())`, oidcOnly); err != nil {
		t.Fatal(err)
	}
	seedOperatorSession(t, admin, oidcOnly, "oidc-session")

	for _, tc := range []struct {
		name, login, reason string
	}{
		{name: "unknown login", login: "operator_missing", reason: "no account with that login"},
		{name: "OIDC-only account", login: "operator_oidc", reason: "signs in with OIDC only and has no local password"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var stdout, stderr bytes.Buffer
			code := runUsers([]string{"set-password", "--login", tc.login}, runtimeEnv(databaseURL),
				func() (string, error) { return operatorNewPassword, nil }, &stdout, &stderr)
			if code != 1 || !strings.Contains(stderr.String(), tc.reason) {
				t.Fatalf("exit=%d stderr=%q, want 1 with %q", code, stderr.String(), tc.reason)
			}
			if strings.Contains(stdout.String()+stderr.String(), operatorNewPassword) {
				t.Fatal("the refused new password was printed")
			}
			if ok, err := security.VerifyPassword(storedPasswordHash(t, admin, target), operatorOldPassword); err != nil || !ok {
				t.Fatalf("refused reset changed the target password: ok=%v err=%v", ok, err)
			}
			if n := operatorSessionCount(t, admin, target); n != 1 {
				t.Fatalf("refused reset changed target sessions to %d", n)
			}
			if n := operatorSessionCount(t, admin, oidcOnly); n != 1 {
				t.Fatalf("refused reset signed out the OIDC account: sessions=%d", n)
			}
			var credentials int
			if err := admin.QueryRow(t.Context(), `SELECT count(*) FROM local_credentials WHERE user_id=$1::uuid`, oidcOnly).Scan(&credentials); err != nil || credentials != 0 {
				t.Fatalf("OIDC-only account gained %d local credentials (err=%v)", credentials, err)
			}
		})
	}
}

// TestUsersSetPasswordFailsClosedOnADirtySchema: a database whose migration
// ledger is dirty must not receive a credential write. The operator gets the
// schema reason in the log, and the account is unchanged.
func TestUsersSetPasswordFailsClosedOnADirtySchema(t *testing.T) {
	admin, databaseURL := newOperatorDatabase(t)
	target := seedOperatorAccount(t, admin, "operator_target", operatorOldPassword)
	seedOperatorSession(t, admin, target, "target-session")
	if _, err := admin.Exec(t.Context(), `UPDATE tendo_schema_migrations SET dirty=true
		WHERE version=(SELECT max(version) FROM tendo_schema_migrations)`); err != nil {
		t.Fatal(err)
	}
	logs := captureSlog(t)

	var stdout, stderr bytes.Buffer
	code := runUsers([]string{"set-password", "--login", "operator_target"}, runtimeEnv(databaseURL),
		func() (string, error) { return operatorNewPassword, nil }, &stdout, &stderr)
	if code != 1 {
		t.Fatalf("exit=%d, want 1", code)
	}
	if !strings.Contains(logs.String(), "database schema validation failed") {
		t.Fatalf("log does not name the schema refusal: %s", logs)
	}
	if strings.Contains(logs.String()+stdout.String()+stderr.String(), operatorNewPassword) {
		t.Fatal("the refused new password reached the output")
	}
	if ok, err := security.VerifyPassword(storedPasswordHash(t, admin, target), operatorOldPassword); err != nil || !ok {
		t.Fatalf("dirty-schema refusal changed the password: ok=%v err=%v", ok, err)
	}
	if n := operatorSessionCount(t, admin, target); n != 1 {
		t.Fatalf("dirty-schema refusal signed the target out: sessions=%d", n)
	}
}

// TestUsersSetPasswordNeverLeaksTheRuntimeDSN: an unreachable database is a
// refusal with a fixed message. The runtime DSN's password must not appear in
// the output or the log. No database is needed for this case.
func TestUsersSetPasswordNeverLeaksTheRuntimeDSN(t *testing.T) {
	const dsnSecret = "runtime-secret-value"
	logs := captureSlog(t)
	databaseURL := "postgres://tendo:" + dsnSecret + "@127.0.0.1:1/tendo?sslmode=disable"

	var stdout, stderr bytes.Buffer
	code := runUsers([]string{"set-password", "--login", "operator_target"}, runtimeEnv(databaseURL),
		func() (string, error) { return operatorNewPassword, nil }, &stdout, &stderr)
	if code != 1 {
		t.Fatalf("exit=%d, want 1 for an unreachable database", code)
	}
	if !strings.Contains(logs.String(), "database unavailable") {
		t.Fatalf("log does not name the unavailable database: %s", logs)
	}
	for name, out := range map[string]string{"log": logs.String(), "stdout": stdout.String(), "stderr": stderr.String()} {
		if strings.Contains(out, dsnSecret) || strings.Contains(out, operatorNewPassword) {
			t.Fatalf("%s leaked a credential: %q", name, out)
		}
	}
}
