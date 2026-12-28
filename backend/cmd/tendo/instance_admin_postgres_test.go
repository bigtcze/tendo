package main

import (
	"strings"
	"testing"

	"github.com/bigtcze/tendo/backend/internal/platform/database"
	"github.com/jackc/pgx/v5/pgxpool"
)

// grantRows counts instance-administrator grants for the account.
func grantRows(t *testing.T, admin *pgxpool.Pool, userID string) int {
	t.Helper()
	var n int
	if err := admin.QueryRow(t.Context(), `SELECT count(*) FROM instance_admins WHERE user_id=$1::uuid`, userID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// setSetupRequired flips the single installation row. A completed installation
// is the precondition for granting an administrator.
func setSetupRequired(t *testing.T, admin *pgxpool.Pool, required bool) {
	t.Helper()
	if _, err := admin.Exec(t.Context(), `UPDATE installation_state SET setup_required=$1 WHERE singleton=true`, required); err != nil {
		t.Fatal(err)
	}
}

// TestInstanceAdminGrantCommandPersistsOnceAndReportsRepeats: the recovery
// command grants an existing account once, reports a repeat as already granted
// without writing a second row, and refuses an unknown login without creating a
// grant.
func TestInstanceAdminGrantCommandPersistsOnceAndReportsRepeats(t *testing.T) {
	admin, databaseURL := newOperatorDatabase(t)
	setSetupRequired(t, admin, false)
	owner := seedOperatorAccount(t, admin, "recovery_owner", "")
	env := runtimeEnv(databaseURL)

	if code := runInstanceAdmin([]string{"grant", "--login", "recovery_owner"}, env); code != 0 {
		t.Fatalf("first grant exit=%d, want 0", code)
	}
	if n := grantRows(t, admin, owner); n != 1 {
		t.Fatalf("grants after first grant=%d, want 1", n)
	}
	if code := runInstanceAdmin([]string{"grant", "--login", "recovery_owner"}, env); code != 0 {
		t.Fatalf("repeat grant exit=%d, want 0", code)
	}
	if n := grantRows(t, admin, owner); n != 1 {
		t.Fatalf("repeat grant wrote a second row: grants=%d", n)
	}

	logs := captureSlog(t)
	if code := runInstanceAdmin([]string{"grant", "--login", "recovery_missing"}, env); code != 1 {
		t.Fatalf("unknown login exit=%d, want 1", code)
	}
	if !strings.Contains(logs.String(), "instance administrator grant failed") {
		t.Fatalf("unknown login was not reported: %s", logs)
	}
	var grants int
	if err := admin.QueryRow(t.Context(), `SELECT count(*) FROM instance_admins`).Scan(&grants); err != nil || grants != 1 {
		t.Fatalf("unknown login changed grants: count=%d err=%v, want 1", grants, err)
	}
}

// TestInstanceAdminGrantCommandRefusesBeforeSetupCompletes: an installation
// whose setup has not finished must not accept a grant. The refusal leaves no
// grant behind, so the first owner is still created only by setup.
func TestInstanceAdminGrantCommandRefusesBeforeSetupCompletes(t *testing.T) {
	admin, databaseURL := newOperatorDatabase(t)
	setSetupRequired(t, admin, true)
	account := seedOperatorAccount(t, admin, "recovery_pending", "")

	logs := captureSlog(t)
	if code := runInstanceAdmin([]string{"grant", "--login", "recovery_pending"}, runtimeEnv(databaseURL)); code != 1 {
		t.Fatalf("grant before setup exit=%d, want 1", code)
	}
	if !strings.Contains(logs.String(), "instance administrator grant failed") {
		t.Fatalf("pre-setup refusal was not reported: %s", logs)
	}
	if n := grantRows(t, admin, account); n != 0 {
		t.Fatalf("grant before setup completed: grants=%d", n)
	}
}

// TestInstanceAdminStartupWarningReadsTheRealInstallation: the startup warning
// reads the same installation facts the grant command writes. It reports a
// completed installation with no administrator and goes quiet after a grant.
func TestInstanceAdminStartupWarningReadsTheRealInstallation(t *testing.T) {
	admin, databaseURL := newOperatorDatabase(t)
	setSetupRequired(t, admin, false)
	owner := seedOperatorAccount(t, admin, "warning_owner", "")
	pool := startupWarningPool(t, databaseURL)

	logs := captureSlog(t)
	warnMissingInstanceAdmin(t.Context(), pool)
	if !strings.Contains(logs.String(), "no instance administrator is configured") {
		t.Fatalf("missing administrator was not warned: %s", logs)
	}

	logs.Reset()
	if code := runInstanceAdmin([]string{"grant", "--login", "warning_owner"}, runtimeEnv(databaseURL)); code != 0 {
		t.Fatalf("grant exit=%d, want 0", code)
	}
	warnMissingInstanceAdmin(t.Context(), pool)
	if strings.Contains(logs.String(), "no instance administrator is configured") {
		t.Fatalf("warning persisted after a grant: %s", logs)
	}
	if n := grantRows(t, admin, owner); n != 1 {
		t.Fatalf("grants=%d after startup check, want 1", n)
	}
}

// startupWarningPool opens the runtime pool the startup check uses. It is
// migrated already by newOperatorDatabase, so the schema is current.
func startupWarningPool(t *testing.T, databaseURL string) *pgxpool.Pool {
	t.Helper()
	pool, err := pgxpool.New(t.Context(), databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := database.ValidateSchema(t.Context(), pool); err != nil {
		t.Fatalf("startup schema check: %v", err)
	}
	return pool
}
