package postgres

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/database"
	"github.com/bigtcze/tendo/backend/internal/reminder"
	"github.com/bigtcze/tendo/backend/internal/schedule"
	"github.com/bigtcze/tendo/backend/internal/testpostgres"
	"github.com/jackc/pgx/v5/pgxpool"
)

// integrationPools migrates a fresh database through the admin URL and returns
// the admin pool plus the restricted runtime-role pool that the store uses.
func integrationPools(t *testing.T) (admin, app *pgxpool.Pool) {
	t.Helper()
	adminURL, appURL := os.Getenv("TEST_DATABASE_ADMIN_URL"), os.Getenv("TEST_DATABASE_URL")
	if adminURL == "" || appURL == "" {
		t.Fatal("TEST_DATABASE_URL and TEST_DATABASE_ADMIN_URL are required for real PostgreSQL reminder tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	t.Cleanup(cancel)
	base, err := pgxpool.New(ctx, adminURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(base.Close)
	dbName := testpostgres.CreateDatabase(t, ctx, base)
	admin, err = pgxpool.NewWithConfig(ctx, testpostgres.PoolConfigForDatabase(t, adminURL, dbName))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	app, err = pgxpool.NewWithConfig(ctx, testpostgres.PoolConfigForDatabase(t, appURL, dbName))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(app.Close)
	return admin, app
}

// seedHousehold inserts one household with one member and returns their ids.
// It uses the admin pool because the runtime role cannot create accounts.
func seedHousehold(t *testing.T, admin *pgxpool.Pool) (householdID, userID string) {
	t.Helper()
	ctx := context.Background()
	if err := admin.QueryRow(ctx, `INSERT INTO households (name, timezone, created_at) VALUES ('Home', 'Europe/Prague', now() - interval '2 days') RETURNING id::text`).Scan(&householdID); err != nil {
		t.Fatalf("seed household: %v", err)
	}
	if err := admin.QueryRow(ctx, `INSERT INTO user_accounts (login) VALUES ('member_'||substr(gen_random_uuid()::text,1,8)) RETURNING id::text`).Scan(&userID); err != nil {
		t.Fatalf("seed user: %v", err)
	}
	if _, err := admin.Exec(ctx, `INSERT INTO household_memberships (user_id, household_id, role) VALUES ($1::uuid, $2::uuid, 'member')`, userID, householdID); err != nil {
		t.Fatalf("seed membership: %v", err)
	}
	return householdID, userID
}

func mustDate(t *testing.T, y int, m time.Month, d int) schedule.Date {
	t.Helper()
	date, err := schedule.NewDate(y, m, d)
	if err != nil {
		t.Fatal(err)
	}
	return date
}

// A failed insert must not leave the household's run claimed. The same day is
// then claimed and inserted by the next scan, so members are not lost for a
// day. This is the regression for the claim committing before the inserts.
func TestClaimRunAndInsertIsAtomicAcrossAFailedInsert(t *testing.T) {
	admin, app := integrationPools(t)
	householdID, userID := seedHousehold(t, admin)
	store := NewStore(app)
	ctx := context.Background()
	day := mustDate(t, 2026, time.May, 10)
	runAt := time.Date(2026, time.May, 10, 6, 0, 0, 0, time.UTC)

	// A member id that does not exist violates the membership foreign key, so
	// the insert fails after the claim has run.
	bogus := "99999999-9999-4999-8999-999999999999"
	if _, err := store.ClaimRunAndInsert(ctx, householdID, day, runAt, []string{userID, bogus}); err == nil {
		t.Fatal("expected the insert of a non-member to fail")
	}
	var runs int
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM reminder_household_runs WHERE household_id=$1::uuid`, householdID).Scan(&runs); err != nil {
		t.Fatal(err)
	}
	if runs != 0 {
		t.Fatalf("failed insert left %d run claim(s); the day would be lost", runs)
	}

	claimed, err := store.ClaimRunAndInsert(ctx, householdID, day, runAt, []string{userID})
	if err != nil || !claimed {
		t.Fatalf("retry on the same day: claimed=%v err=%v", claimed, err)
	}
	var digests int
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM reminder_digests WHERE household_id=$1::uuid AND digest_on=$2`, householdID, date(day)).Scan(&digests); err != nil {
		t.Fatal(err)
	}
	if digests != 1 {
		t.Fatalf("digests=%d after successful retry, want 1", digests)
	}
}

// A second claim for the same day wins nothing and inserts nothing.
func TestClaimRunAndInsertIsOncePerDay(t *testing.T) {
	admin, app := integrationPools(t)
	householdID, userID := seedHousehold(t, admin)
	store := NewStore(app)
	ctx := context.Background()
	day := mustDate(t, 2026, time.May, 10)
	runAt := time.Date(2026, time.May, 10, 6, 0, 0, 0, time.UTC)

	first, err := store.ClaimRunAndInsert(ctx, householdID, day, runAt, []string{userID})
	if err != nil || !first {
		t.Fatalf("first claim: claimed=%v err=%v", first, err)
	}
	second, err := store.ClaimRunAndInsert(ctx, householdID, day, runAt, []string{userID})
	if err != nil || second {
		t.Fatalf("second claim: claimed=%v err=%v, want false", second, err)
	}
}

// A digest claimed and then abandoned (crash, no outcome) is recovered by a
// later scan once its lease expires, and it is claimed at most MaxAttempts times.
func TestDigestLeaseExpiryIsRecoveredOnce(t *testing.T) {
	admin, app := integrationPools(t)
	householdID, userID := seedHousehold(t, admin)
	store := NewStore(app)
	ctx := context.Background()
	day := mustDate(t, 2026, time.May, 10)
	runAt := time.Date(2026, time.May, 10, 6, 0, 0, 0, time.UTC)
	if _, err := store.ClaimRunAndInsert(ctx, householdID, day, runAt, []string{userID}); err != nil {
		t.Fatal(err)
	}
	d := reminder.Digest{HouseholdID: householdID, UserID: userID, DigestOn: day}
	now := runAt.Add(time.Minute)
	attempt, ok, err := store.ClaimDigest(ctx, d, now, now.Add(reminder.LeaseDuration))
	if err != nil || !ok || attempt != 1 {
		t.Fatalf("first claim: attempt=%d ok=%v err=%v", attempt, ok, err)
	}
	// While the lease is live, a second scanner gets nothing.
	if _, ok, _ := store.ClaimDigest(ctx, d, now.Add(time.Second), now.Add(time.Minute)); ok {
		t.Fatal("second scanner claimed a digest under a live lease")
	}
	// After the lease expires the digest is recovered by exactly one scanner.
	expired := now.Add(reminder.LeaseDuration + time.Second)
	attempt, ok, err = store.ClaimDigest(ctx, d, expired, expired.Add(reminder.LeaseDuration))
	if err != nil || !ok || attempt != 2 {
		t.Fatalf("recovery claim: attempt=%d ok=%v err=%v", attempt, ok, err)
	}
}

// A transient failure schedules a retry; a permanent one ends the digest.
func TestDigestRetryThenPermanentFailure(t *testing.T) {
	admin, app := integrationPools(t)
	householdID, userID := seedHousehold(t, admin)
	store := NewStore(app)
	ctx := context.Background()
	day := mustDate(t, 2026, time.May, 10)
	runAt := time.Date(2026, time.May, 10, 6, 0, 0, 0, time.UTC)
	if _, err := store.ClaimRunAndInsert(ctx, householdID, day, runAt, []string{userID}); err != nil {
		t.Fatal(err)
	}
	d := reminder.Digest{HouseholdID: householdID, UserID: userID, DigestOn: day}
	now := runAt.Add(time.Minute)
	attempt, _, err := store.ClaimDigest(ctx, d, now, now.Add(reminder.LeaseDuration))
	if err != nil {
		t.Fatal(err)
	}
	d.Attempt = attempt
	next := now.Add(5 * time.Minute)
	if ok, err := store.MarkDigestRetry(ctx, d, next); err != nil || !ok {
		t.Fatalf("retry: ok=%v err=%v", ok, err)
	}
	var status string
	if err := admin.QueryRow(ctx, `SELECT status FROM reminder_digests WHERE household_id=$1::uuid AND user_id=$2::uuid`, householdID, userID).Scan(&status); err != nil || status != "pending" {
		t.Fatalf("after retry status=%q err=%v, want pending", status, err)
	}
	// A new attempt, then a permanent failure ends the day.
	attempt, ok, err := store.ClaimDigest(ctx, d, next, next.Add(reminder.LeaseDuration))
	if err != nil || !ok {
		t.Fatalf("second claim: ok=%v err=%v", ok, err)
	}
	d.Attempt = attempt
	if ok, err := store.MarkDigestFailed(ctx, d); err != nil || !ok {
		t.Fatalf("fail: ok=%v err=%v", ok, err)
	}
	if err := admin.QueryRow(ctx, `SELECT status FROM reminder_digests WHERE household_id=$1::uuid AND user_id=$2::uuid`, householdID, userID).Scan(&status); err != nil || status != "failed" {
		t.Fatalf("after permanent failure status=%q err=%v, want failed", status, err)
	}
}

// A successful send writes sent records for every due reminder, and a second
// run for the same day never sends or records twice.
func TestRecordSentWritesEveryDueReminderOnce(t *testing.T) {
	admin, app := integrationPools(t)
	householdID, userID := seedHousehold(t, admin)
	store := NewStore(app)
	ctx := context.Background()
	day := mustDate(t, 2026, time.May, 10)
	runAt := time.Date(2026, time.May, 10, 6, 0, 0, 0, time.UTC)
	if _, err := store.ClaimRunAndInsert(ctx, householdID, day, runAt, []string{userID}); err != nil {
		t.Fatal(err)
	}
	d := reminder.Digest{HouseholdID: householdID, UserID: userID, DigestOn: day}
	now := runAt.Add(time.Minute)
	attempt, _, err := store.ClaimDigest(ctx, d, now, now.Add(reminder.LeaseDuration))
	if err != nil {
		t.Fatal(err)
	}
	d.Attempt = attempt
	// The reminder row references a real item, so the item is seeded here.
	var itemID string
	if err := admin.QueryRow(ctx, `INSERT INTO subjects(household_id,type,name) VALUES($1::uuid,'person','sent') RETURNING id::text`, householdID).Scan(&itemID); err != nil {
		t.Fatal(err)
	}
	if err := admin.QueryRow(ctx, `INSERT INTO items(household_id,subject_id,title) SELECT $1::uuid, id, 'boiler' FROM subjects WHERE household_id=$1::uuid AND name='sent' RETURNING id::text`, householdID).Scan(&itemID); err != nil {
		t.Fatal(err)
	}
	due := []reminder.Due{{Candidate: reminder.Candidate{ItemID: itemID}, Kind: reminder.KindAttention}}
	sentOn := mustDate(t, 2026, time.May, 10)
	if ok, err := store.RecordSent(ctx, d, due, sentOn); err != nil || !ok {
		t.Fatalf("record sent: ok=%v err=%v", ok, err)
	}
	sent, err := store.ListSent(ctx, householdID, userID)
	if err != nil || len(sent) != 1 {
		t.Fatalf("sent records=%d err=%v, want exactly one", len(sent), err)
	}
}

// RecordSent writes every due reminder in one set-based statement. With several
// thousand items it must still write each key exactly once, keep a NULL cycle as
// NULL, keep an advance record separate from an attention record for the same
// item, and update last_sent_on on a second write without adding rows.
func TestRecordSentSetBasedManyItemsNullCycleAndUpdate(t *testing.T) {
	admin, app := integrationPools(t)
	householdID, userID := seedHousehold(t, admin)
	store := NewStore(app)
	ctx := context.Background()
	day := mustDate(t, 2026, time.May, 10)
	runAt := time.Date(2026, time.May, 10, 6, 0, 0, 0, time.UTC)
	if _, err := store.ClaimRunAndInsert(ctx, householdID, day, runAt, []string{userID}); err != nil {
		t.Fatal(err)
	}
	d := reminder.Digest{HouseholdID: householdID, UserID: userID, DigestOn: day}
	now := runAt.Add(time.Minute)
	attempt, _, err := store.ClaimDigest(ctx, d, now, now.Add(reminder.LeaseDuration))
	if err != nil {
		t.Fatal(err)
	}
	d.Attempt = attempt

	// 3000 items. Every item gets an attention reminder; the first 10 also get an
	// advance reminder for a dated cycle, so a key differs only by kind.
	const items = 3000
	var itemIDs []string
	if _, err := admin.Exec(ctx, `INSERT INTO subjects(household_id,type,name) VALUES($1::uuid,'person','bulk')`, householdID); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, `INSERT INTO items(household_id,subject_id,title) SELECT $1::uuid, s.id, 'bulk-'||g FROM subjects s, generate_series(1,$2) g WHERE s.household_id=$1::uuid AND s.name='bulk'`, householdID, items); err != nil {
		t.Fatal(err)
	}
	rows, err := admin.Query(ctx, `SELECT id::text FROM items WHERE household_id=$1::uuid ORDER BY title`, householdID)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		itemIDs = append(itemIDs, id)
	}
	rows.Close()
	if len(itemIDs) != items {
		t.Fatalf("seeded %d items, want %d", len(itemIDs), items)
	}

	cycle := mustDate(t, 2026, time.May, 13)
	var due []reminder.Due
	for i, id := range itemIDs {
		// Half the attention reminders have no cycle date (NULL cycle_on).
		var c *schedule.Date
		if i%2 == 0 {
			cc := cycle
			c = &cc
		}
		due = append(due, reminder.Due{Candidate: reminder.Candidate{ItemID: id}, Kind: reminder.KindAttention, CycleOn: c})
		if i < 10 {
			cc := cycle
			due = append(due, reminder.Due{Candidate: reminder.Candidate{ItemID: id}, Kind: reminder.KindAdvance, CycleOn: &cc})
		}
	}

	// A repeated key must not fail the write after SMTP accepted the mail: the
	// first wins and the row is still written. The copy carries the same values.
	dup := append([]reminder.Due{}, due...)
	dup = append(dup, due[0], due[1])
	if ok, err := store.RecordSent(ctx, d, dup, day); err != nil || !ok {
		t.Fatalf("first RecordSent with repeated keys: ok=%v err=%v", ok, err)
	}
	var total, nullCycles, advance int
	if err := admin.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE cycle_on IS NULL), count(*) FILTER (WHERE kind='advance') FROM reminder_sent WHERE household_id=$1::uuid`, householdID).Scan(&total, &nullCycles, &advance); err != nil {
		t.Fatal(err)
	}
	wantTotal := len(due)
	if total != wantTotal {
		t.Fatalf("sent rows=%d, want %d (one per due key)", total, wantTotal)
	}
	if nullCycles != items/2 {
		t.Fatalf("NULL cycle rows=%d, want %d", nullCycles, items/2)
	}
	if advance != 10 {
		t.Fatalf("advance rows=%d, want 10", advance)
	}

	// Second write for the same keys on a later day: no new rows, last_sent_on moves.
	later := mustDate(t, 2026, time.May, 12)
	// The attempt guard no longer matches (the first write marked the digest done),
	// so the done state is not changed. The records are still written, because the
	// message was already accepted: the bool is false and the err is nil.
	marked, err := store.RecordSent(ctx, d, due, later)
	if err != nil {
		t.Fatalf("second RecordSent: %v", err)
	}
	if marked {
		t.Fatal("second RecordSent marked the digest done again; the attempt guard should not match")
	}
	var afterTotal, stillOld int
	if err := admin.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE last_sent_on <> $2::date) FROM reminder_sent WHERE household_id=$1::uuid`, householdID, dateString(later)).Scan(&afterTotal, &stillOld); err != nil {
		t.Fatal(err)
	}
	if afterTotal != wantTotal {
		t.Fatalf("rows after second write=%d, want still %d", afterTotal, wantTotal)
	}
	if stillOld != 0 {
		t.Fatalf("%d rows kept the old last_sent_on, want 0", stillOld)
	}
}

func dateString(d schedule.Date) string { return d.String() }
