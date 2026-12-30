package postgres

import (
	"testing"

	"context"
	"github.com/bigtcze/tendo/backend/internal/platform/database"
	testpostgres "github.com/bigtcze/tendo/backend/internal/testpostgres"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Migration 038 (#938) on a database of its own: a version 37 pending
// continuation survives the upgrade with a NULL candidate and stays usable,
// the candidate CHECK holds, and Down removes the column without losing rows.

func insertV37Pending(t *testing.T, ctx context.Context, pool *pgxpool.Pool, handle byte) {
	t.Helper()
	hash := make([]byte, 32)
	for i := range hash {
		hash[i] = handle
	}
	if _, err := pool.Exec(ctx, `INSERT INTO oidc_pending_logins(handle_hash,issuer,subject,email,email_verified,client_id,created_at,expires_at)
		VALUES($1,'https://issuer.test','subject-v37',NULL,false,'test-client',now(),now()+interval '5 minutes')`, hash); err != nil {
		t.Fatal(err)
	}
}

func TestMigrationThirtyEightLoginCandidateUpDownUp(t *testing.T) {
	ctx, admin := notificationMigrationFixture(t)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, testpostgres.RevertVersion38SQL); err != nil {
		t.Fatalf("down 38: %v", err)
	}
	var version int
	if err := admin.QueryRow(ctx, `SELECT max(version) FROM tendo_schema_migrations`).Scan(&version); err != nil || version != 37 {
		t.Fatalf("ledger after down=%d err=%v want 37", version, err)
	}
	insertV37Pending(t, ctx, admin, 0x37)

	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatalf("up 37 to 38: %v", err)
	}
	if err := admin.QueryRow(ctx, `SELECT max(version) FROM tendo_schema_migrations`).Scan(&version); err != nil || version != 40 {
		t.Fatalf("ledger after up=%d err=%v want 40", version, err)
	}
	var candidate *string
	var usable bool
	if err := admin.QueryRow(ctx, `SELECT login_candidate, expires_at > now() FROM oidc_pending_logins WHERE subject='subject-v37'`).Scan(&candidate, &usable); err != nil {
		t.Fatalf("pending row after up: %v", err)
	}
	if candidate != nil || !usable {
		t.Fatalf("pre-038 row candidate=%v usable=%t, want NULL and usable", candidate, usable)
	}
	// The CHECK admits a derived candidate and rejects anything the login
	// pattern does not allow.
	if _, err := admin.Exec(ctx, `UPDATE oidc_pending_logins SET login_candidate='anna.novak' WHERE subject='subject-v37'`); err != nil {
		t.Fatalf("valid candidate rejected: %v", err)
	}
	_, err := admin.Exec(ctx, `UPDATE oidc_pending_logins SET login_candidate='Anna Novak' WHERE subject='subject-v37'`)
	requireSQLState(t, err, "23514")

	if _, err := admin.Exec(ctx, testpostgres.RevertVersion38SQL); err != nil {
		t.Fatalf("down 38 with a pending row: %v", err)
	}
	var rows int
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM oidc_pending_logins WHERE subject='subject-v37'`).Scan(&rows); err != nil || rows != 1 {
		t.Fatalf("pending rows after down=%d err=%v want 1", rows, err)
	}
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatalf("re-apply 038: %v", err)
	}
}

// #938 slice B adds the append-only login rename audit to 038. The runtime role
// may read and append it, never rewrite or delete a rename it recorded, and Down
// removes the table with the column.
func TestMigrationThirtyEightLoginRenameAuditGrants(t *testing.T) {
	ctx, admin := notificationMigrationFixture(t)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	var exists bool
	if err := admin.QueryRow(ctx, `SELECT to_regclass('login_renames') IS NOT NULL`).Scan(&exists); err != nil || !exists {
		t.Fatalf("login_renames after up: exists=%t err=%v", exists, err)
	}
	for privilege, want := range map[string]bool{"SELECT": true, "INSERT": true, "UPDATE": false, "DELETE": false} {
		var got bool
		if err := admin.QueryRow(ctx, `SELECT has_table_privilege('tendo', 'login_renames', $1)`, privilege).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Fatalf("tendo %s on login_renames=%t want %t", privilege, got, want)
		}
	}
	if _, err := admin.Exec(ctx, testpostgres.RevertVersion38SQL); err != nil {
		t.Fatalf("down 38: %v", err)
	}
	if err := admin.QueryRow(ctx, `SELECT to_regclass('login_renames') IS NOT NULL`).Scan(&exists); err != nil || exists {
		t.Fatalf("login_renames after down: exists=%t err=%v want absent", exists, err)
	}
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatalf("re-apply 038 for audit: %v", err)
	}
}
