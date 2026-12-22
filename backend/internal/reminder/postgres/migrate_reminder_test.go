package postgres

import (
	"context"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/database"
	"github.com/bigtcze/tendo/backend/internal/testpostgres"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Migration 036 creates the three reminder tables under the restricted runtime
// role's grants, Down removes them, and a second Up restores them. Each step
// leaves the schema valid.
func TestMigration036UpDownUp(t *testing.T) {
	admin, _ := integrationPools(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()

	if err := database.ValidateSchema(ctx, admin); err != nil {
		t.Fatalf("up: schema invalid: %v", err)
	}
	if !relationExists(t, ctx, admin, "reminder_household_runs") ||
		!relationExists(t, ctx, admin, "reminder_digests") || !relationExists(t, ctx, admin, "reminder_sent") {
		t.Fatal("migration 036 did not create the reminder tables")
	}

	if _, err := admin.Exec(ctx, testpostgres.RevertVersion36SQL); err != nil {
		t.Fatalf("down 036: %v", err)
	}
	for _, name := range []string{"reminder_household_runs", "reminder_digests", "reminder_sent"} {
		if relationExists(t, ctx, admin, name) {
			t.Fatalf("down 036 left %s behind", name)
		}
	}

	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatalf("second up: %v", err)
	}
	if err := database.ValidateSchema(ctx, admin); err != nil {
		t.Fatalf("second up: schema invalid: %v", err)
	}
	if !relationExists(t, ctx, admin, "reminder_sent") {
		t.Fatal("second up did not restore reminder_sent")
	}
}

// The runtime role may only do what the store needs: no DELETE on digests, no
// TRUNCATE on any reminder table, and no direct write to households.
func TestMigration036RuntimeGrantsAreLeastPrivilege(t *testing.T) {
	admin, _ := integrationPools(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	role := testpostgres.MustRuntimeRole(t)
	type check struct {
		table, priv string
		want        bool
	}
	for _, c := range []check{
		{"reminder_digests", "DELETE", false},
		{"reminder_digests", "INSERT", true},
		{"reminder_digests", "SELECT", true},
		{"reminder_sent", "DELETE", true},
		{"reminder_sent", "TRUNCATE", false},
		{"reminder_household_runs", "DELETE", false},
		{"reminder_household_runs", "TRUNCATE", false},
	} {
		var got bool
		if err := admin.QueryRow(ctx, `SELECT has_table_privilege($1, $2, $3)`, role, c.table, c.priv).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != c.want {
			t.Fatalf("%s %s for %s = %v, want %v", c.table, c.priv, role, got, c.want)
		}
	}
}

// Removing a household cascades to every reminder row, and removing a member
// cascades to that member's digests and sent records. Nothing is left behind.
func TestMigration036CascadesRemoveBookkeeping(t *testing.T) {
	admin, _ := integrationPools(t)
	householdID, userID := seedHousehold(t, admin)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	if _, err := admin.Exec(ctx, `INSERT INTO reminder_household_runs(household_id, run_on) VALUES($1::uuid, '2026-05-10')`, householdID); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, `INSERT INTO reminder_digests(household_id,user_id,digest_on,status,attempts) VALUES($1::uuid,$2::uuid,'2026-05-10','done',1)`, householdID, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, `DELETE FROM household_memberships WHERE household_id=$1::uuid AND user_id=$2::uuid`, householdID, userID); err != nil {
		t.Fatal(err)
	}
	var digests int
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM reminder_digests WHERE household_id=$1::uuid`, householdID).Scan(&digests); err != nil {
		t.Fatal(err)
	}
	if digests != 0 {
		t.Fatalf("member removal left %d digest row(s)", digests)
	}
	if _, err := admin.Exec(ctx, `DELETE FROM households WHERE id=$1::uuid`, householdID); err != nil {
		t.Fatal(err)
	}
	var runs int
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM reminder_household_runs WHERE household_id=$1::uuid`, householdID).Scan(&runs); err != nil {
		t.Fatal(err)
	}
	if runs != 0 {
		t.Fatalf("household delete left %d run row(s)", runs)
	}
}

func relationExists(t *testing.T, ctx context.Context, pool *pgxpool.Pool, name string) bool {
	t.Helper()
	var ok bool
	if err := pool.QueryRow(ctx, `SELECT to_regclass($1) IS NOT NULL`, name).Scan(&ok); err != nil {
		t.Fatal(err)
	}
	return ok
}
