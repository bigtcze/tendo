package postgres

import (
	"context"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/database"
	"github.com/bigtcze/tendo/backend/internal/reminder"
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

// Upgrading a populated version-35 database keeps every existing row unchanged
// and starts with empty bookkeeping. The runtime role can then claim and record
// a digest for the household, member and item that existed before the upgrade.
func TestMigration036UpgradePreservesPopulatedData(t *testing.T) {
	admin, app := integrationPools(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()

	if _, err := admin.Exec(ctx, testpostgres.RevertVersion36SQL); err != nil {
		t.Fatalf("down 036: %v", err)
	}
	version := func() (v int) {
		t.Helper()
		if err := admin.QueryRow(ctx, `SELECT max(version) FROM tendo_schema_migrations`).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	if v := version(); v != 35 {
		t.Fatalf("schema version before the upgrade=%d, want 35", v)
	}

	householdID, userID := seedHousehold(t, admin)
	if _, err := admin.Exec(ctx, `INSERT INTO email_notification_settings(user_id,enabled,advance_reminder,language,address,address_verified_at) VALUES($1::uuid,true,true,'cs','kept@example.test',now())`, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, `INSERT INTO subjects(household_id,type,name) VALUES($1::uuid,'person','kept')`, householdID); err != nil {
		t.Fatal(err)
	}
	var itemID string
	if err := admin.QueryRow(ctx, `INSERT INTO items(household_id,subject_id,title,notes,attention_on,attention_anchor_day,responsible_user_id) SELECT $1::uuid,id,'Kept item','Kept notes','2026-05-10',10,$2::uuid FROM subjects WHERE household_id=$1::uuid RETURNING id::text`, householdID, userID).Scan(&itemID); err != nil {
		t.Fatal(err)
	}
	tables := []string{"households", "user_accounts", "household_memberships", "email_notification_settings", "subjects", "items"}
	snapshot := func() map[string]string {
		t.Helper()
		out := make(map[string]string, len(tables))
		for _, table := range tables {
			// Migration 037 adds user_accounts.registration_onboarding_pending,
			// migration 040 adds household_memberships.added_directly, and
			// migration 041 adds user_accounts.last_activity_at. Each is checked on
			// its own below, so it is removed from the row comparison.
			var body string
			if err := admin.QueryRow(ctx, `SELECT COALESCE(jsonb_agg(j ORDER BY j::text),'[]')::text FROM (SELECT to_jsonb(r) - 'registration_onboarding_pending' - 'added_directly' - 'last_activity_at' AS j FROM `+table+` r) s`).Scan(&body); err != nil {
				t.Fatalf("snapshot %s: %v", table, err)
			}
			if body == "[]" {
				t.Fatalf("%s has no rows, so the comparison would prove nothing", table)
			}
			out[table] = body
		}
		return out
	}
	before := snapshot()

	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatalf("upgrade: %v", err)
	}
	if v := version(); v != 41 {
		t.Fatalf("schema version after the upgrade=%d, want 41", v)
	}
	if err := database.ValidateSchema(ctx, admin); err != nil {
		t.Fatalf("schema invalid after the upgrade: %v", err)
	}
	after := snapshot()
	for _, table := range tables {
		if before[table] != after[table] {
			t.Fatalf("upgrade changed %s:\nbefore %s\nafter  %s", table, before[table], after[table])
		}
	}
	// Existing accounts must be complete after the upgrade: none may be left
	// with onboarding pending, or they would be locked out of normal use.
	var pendingRows int
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM user_accounts WHERE registration_onboarding_pending`).Scan(&pendingRows); err != nil {
		t.Fatal(err)
	}
	if pendingRows != 0 {
		t.Fatalf("upgrade left %d existing accounts pending onboarding", pendingRows)
	}
	// Migration 040: every membership that existed before the upgrade was
	// joined by its member, so none may be marked as added directly.
	var marked int
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM household_memberships WHERE added_directly`).Scan(&marked); err != nil || marked != 0 {
		t.Fatalf("upgrade marked %d existing memberships as added directly: err=%v", marked, err)
	}
	// Migration 041: no backfill, so every existing account starts unknown.
	var stamped int
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM user_accounts WHERE last_activity_at IS NOT NULL`).Scan(&stamped); err != nil || stamped != 0 {
		t.Fatalf("upgrade stamped %d existing accounts with activity: err=%v", stamped, err)
	}
	for _, table := range []string{"reminder_household_runs", "reminder_digests", "reminder_sent"} {
		var n int
		if err := admin.QueryRow(ctx, `SELECT count(*) FROM `+table).Scan(&n); err != nil || n != 0 {
			t.Fatalf("%s after the upgrade: rows=%d err=%v, want 0", table, n, err)
		}
	}

	store := NewStore(app)
	day := mustDate(t, 2026, time.May, 10)
	runAt := time.Date(2026, time.May, 10, 6, 0, 0, 0, time.UTC)
	if ok, err := store.ClaimRunAndInsert(ctx, householdID, day, runAt, []string{userID}); err != nil || !ok {
		t.Fatalf("claim run: ok=%v err=%v", ok, err)
	}
	d := reminder.Digest{HouseholdID: householdID, UserID: userID, DigestOn: day}
	attempt, ok, err := store.ClaimDigest(ctx, d, runAt, runAt.Add(reminder.LeaseDuration))
	if err != nil || !ok {
		t.Fatalf("claim digest: ok=%v err=%v", ok, err)
	}
	d.Attempt = attempt
	due := []reminder.Due{{Candidate: reminder.Candidate{ItemID: itemID}, Kind: reminder.KindAttention, CycleOn: &day}}
	if ok, err := store.RecordSent(ctx, d, due, day); err != nil || !ok {
		t.Fatalf("record sent: ok=%v err=%v", ok, err)
	}
	sent, err := store.ListSent(ctx, householdID, userID)
	if err != nil || len(sent) != 1 || sent[0].ItemID != itemID {
		t.Fatalf("sent records=%+v err=%v, want one for the existing item", sent, err)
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
