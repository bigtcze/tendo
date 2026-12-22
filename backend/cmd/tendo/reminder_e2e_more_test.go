package main

import (
	"fmt"
	"testing"
	"time"

	householdapp "github.com/bigtcze/tendo/backend/internal/household"
	householdpostgres "github.com/bigtcze/tendo/backend/internal/household/postgres"
	householddb "github.com/bigtcze/tendo/backend/internal/household/postgres/dbgen"
	identitypostgres "github.com/bigtcze/tendo/backend/internal/identity/postgres"
	itemapp "github.com/bigtcze/tendo/backend/internal/item"
	"github.com/bigtcze/tendo/backend/internal/platform/email"
	"github.com/bigtcze/tendo/backend/internal/reminder"
	"github.com/bigtcze/tendo/backend/internal/schedule"
)

// TestReminderAccountDeletionStopsMail deletes a member's account through the
// production account-deletion service, wired as cmd/tendo/removal.go wires it.
// The deleted account must get no further digest.
func TestReminderAccountDeletionStopsMail(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("deletion", "gone")
	admin, gone := users[0], users[1]
	addr := "gone@example.test"
	w.optIn(gone, addr, false)
	w.createItem(admin, hid, w.subjectOf(hid, admin), "Shared", ptr("2026-05-10"), nil)
	// A pending digest exists for the member before the account goes.
	w.scan(w.reminderService(func() error { return &email.Error{Stage: "connect", Err: fmt.Errorf("refused")} }))

	// Global deletion needs a completed setup and an instance-admin grant on the actor.
	if _, err := w.admin.Exec(t.Context(), `UPDATE installation_state SET setup_required=false`); err != nil {
		t.Fatalf("complete setup: %v", err)
	}
	if _, err := w.admin.Exec(t.Context(), `INSERT INTO instance_admins (user_id, granted_at, grant_source) VALUES ($1::uuid, now(), 'cli')`, admin); err != nil {
		t.Fatalf("grant instance admin: %v", err)
	}
	var login string
	if err := w.admin.QueryRow(t.Context(), `SELECT login FROM user_accounts WHERE id=$1::uuid`, gone).Scan(&login); err != nil {
		t.Fatal(err)
	}
	deletions := householdapp.NewAccountDeletionService(
		householdpostgres.NewAccountDeletionRepository(w.app, memberRemovalEffectFactories(), func(tx householddb.DBTX) householdapp.AccountEraser {
			return identitypostgres.NewAccountEraser(tx)
		}), w.clock.now)
	if err := deletions.DeleteAccount(t.Context(), admin, gone, login); err != nil {
		t.Fatalf("delete account: %v", err)
	}
	w.clock.set(w.clock.now().Add(6 * time.Minute))
	w.scan(w.reminderService(nil))
	if n := w.sentTo(addr); n != 0 {
		t.Fatalf("deleted account received %d messages", n)
	}
}

// TestReminderHouseholdDeletionStopsMail deletes the household through the
// production lifecycle service. No digest goes out afterwards, and the household's
// bookkeeping is gone.
func TestReminderHouseholdDeletionStopsMail(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("gone-house", "member")
	// Deleting the only household is refused (ErrLastHousehold), so keep a second one.
	w.household("survivor")
	admin, member := users[0], users[1]
	addr := "household-gone@example.test"
	w.optIn(member, addr, false)
	w.createItem(admin, hid, w.subjectOf(hid, admin), "Last", ptr("2026-05-10"), nil)
	w.scan(w.reminderService(func() error { return &email.Error{Stage: "connect", Err: fmt.Errorf("refused")} }))

	lifecycle := householdapp.NewLifecycleService(householdpostgres.NewHouseholdLifecycleRepository(w.app), w.clock.now)
	if err := lifecycle.Delete(t.Context(), admin, hid, householdapp.AuthorityHouseholdAdmin, 1); err != nil {
		t.Fatalf("delete household: %v", err)
	}
	w.clock.set(w.clock.now().Add(6 * time.Minute))
	w.scan(w.reminderService(nil))
	if n := w.sentTo(addr); n != 0 {
		t.Fatalf("deleted household sent %d messages", n)
	}
	var left int
	if err := w.admin.QueryRow(t.Context(), `SELECT count(*) FROM reminder_digests WHERE household_id=$1::uuid`, hid).Scan(&left); err != nil {
		t.Fatal(err)
	}
	if left != 0 {
		t.Fatalf("household deletion left %d digest row(s)", left)
	}
}

// TestReminderRetentionDeletesOnlyOldRecords seeds three sent records: one past
// the cutoff, one exactly at the cutoff (kept), and one current. Only the first
// is pruned, and the current cycle's record survives.
func TestReminderRetentionDeletesOnlyOldRecords(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("retention")
	uid := users[0]
	w.optIn(uid, "retention@example.test", false)
	subj := w.subjectOf(hid, uid)
	// The items are due in the future, so the scan sends nothing. A due item would
	// upsert its own sent record to today and hide the seeded old one. This test
	// is about pruning, not sending.
	var items []string
	for i := 0; i < 3; i++ {
		items = append(items, w.createItem(uid, hid, subj, fmt.Sprintf("Retained %d", i), ptr("2026-08-01"), nil).ID)
	}
	// Retention counts UTC calendar days from the clock.
	today := utcDate(t, w.clock.now())
	old := addDays(t, today, -reminder.SentRetentionDays-5)
	edge := addDays(t, today, -reminder.SentRetentionDays)
	seed := func(item string, lastSent schedule.Date) {
		t.Helper()
		if _, err := w.admin.Exec(t.Context(), `INSERT INTO reminder_sent (household_id, user_id, item_id, kind, cycle_on, last_sent_on) VALUES ($1::uuid,$2::uuid,$3::uuid,'attention',$4::date,$5::date)`,
			hid, uid, item, "2026-08-01", dateString(lastSent)); err != nil {
			t.Fatal(err)
		}
	}
	seed(items[0], old)
	seed(items[1], edge)
	seed(items[2], today)

	rep := w.scan(w.reminderService(nil))
	if rep.Pruned != 1 {
		t.Fatalf("pruned %d records, want 1 (only the record past the cutoff)", rep.Pruned)
	}
	var left int
	if err := w.admin.QueryRow(t.Context(), `SELECT count(*) FROM reminder_sent WHERE household_id=$1::uuid`, hid).Scan(&left); err != nil {
		t.Fatal(err)
	}
	if left != 2 {
		t.Fatalf("%d sent records remain, want 2 (edge and current)", left)
	}
}

// TestReminderRetentionKeepsRecentRecordSoItIsNotResent: a due item (its date is
// today) was sent 3 days ago. Retention must leave that record in place, and the
// scan must not send the item again inside the 7-day cadence.
func TestReminderRetentionKeepsRecentRecordSoItIsNotResent(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("retention-due")
	uid := users[0]
	addr := "retention-due@example.test"
	w.optIn(uid, addr, false)
	subj := w.subjectOf(hid, uid)
	// Due today, so the item is a candidate; the recent record is what suppresses it.
	it := w.createItem(uid, hid, subj, "Recent send", ptr("2026-05-10"), nil)
	today := utcDate(t, w.clock.now())
	sentThreeDaysAgo := addDays(t, today, -3)
	if _, err := w.admin.Exec(t.Context(), `INSERT INTO reminder_sent (household_id, user_id, item_id, kind, cycle_on, last_sent_on) VALUES ($1::uuid,$2::uuid,$3::uuid,'attention',$4::date,$5::date)`,
		hid, uid, it.ID, "2026-05-10", dateString(sentThreeDaysAgo)); err != nil {
		t.Fatal(err)
	}
	svc := w.reminderService(nil)
	rep := w.scan(svc)
	if rep.Pruned != 0 {
		t.Fatalf("pruned %d records, want 0 (the recent record is inside retention)", rep.Pruned)
	}
	var left int
	if err := w.admin.QueryRow(t.Context(), `SELECT count(*) FROM reminder_sent WHERE household_id=$1::uuid AND item_id=$2::uuid AND last_sent_on=$3::date`,
		hid, it.ID, dateString(sentThreeDaysAgo)).Scan(&left); err != nil {
		t.Fatal(err)
	}
	if left != 1 {
		t.Fatalf("recent record survived %d times, want 1", left)
	}
	if n := w.sentTo(addr); n != 0 {
		t.Fatalf("item resent %d times inside the 7-day cadence, want 0", n)
	}
}

// TestReminderRestrictedRoleRefusesUngrantedWork checks the runtime role against
// the grants in migration 036. Allowed statements succeed; ungranted ones fail.
func TestReminderRestrictedRoleRefusesUngrantedWork(t *testing.T) {
	w := newE2EWorld(t)
	hid, _ := w.household("grants")
	ctx := t.Context()

	// Allowed by the grants: insert and update the run bookkeeping, and update run_on.
	if _, err := w.app.Exec(ctx, `INSERT INTO reminder_household_runs (household_id, run_on) VALUES ($1::uuid, $2::date)`, hid, "2026-05-10"); err != nil {
		t.Fatalf("insert run as runtime role: %v", err)
	}
	if _, err := w.app.Exec(ctx, `UPDATE reminder_household_runs SET run_on = $2::date WHERE household_id=$1::uuid`, hid, "2026-05-11"); err != nil {
		t.Fatalf("update run_on as runtime role: %v", err)
	}
	// Refused: anything the grant list leaves out.
	refused := []struct{ name, sql string }{
		{"delete digests", `DELETE FROM reminder_digests`},
		{"delete runs", `DELETE FROM reminder_household_runs`},
		{"update the run key", `UPDATE reminder_household_runs SET household_id = household_id`},
		{"drop a table", `DROP TABLE reminder_sent`},
	}
	for _, c := range refused {
		if _, err := w.app.Exec(ctx, c.sql); err == nil {
			t.Fatalf("runtime role was allowed to %s", c.name)
		}
	}
}

// utcDate is the UTC calendar date of an instant.
func utcDate(t *testing.T, at time.Time) schedule.Date {
	t.Helper()
	d, err := schedule.BusinessDate(at, "UTC")
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func addDays(t *testing.T, d schedule.Date, n int) schedule.Date {
	t.Helper()
	out, err := d.AddDays(n)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// dateString renders a schedule date as YYYY-MM-DD for a SQL parameter.
func dateString(d schedule.Date) string {
	return fmt.Sprintf("%04d-%02d-%02d", d.Year(), int(d.Month()), d.Day())
}

// TestReminderReassignmentBetweenClaimAndSendIsRechecked: the item is assigned to
// alpha when the digest is claimed. Before the send, it is reassigned to beta.
// The send re-reads the candidates, so alpha's digest must not carry the item and
// beta's must. Nobody gets the item under the stale assignment.
func TestReminderReassignmentBetweenClaimAndSendIsRechecked(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("reassign", "alpha", "beta")
	admin, alpha, beta := users[0], users[1], users[2]
	addrA, addrB := "reassign-alpha@example.test", "reassign-beta@example.test"
	w.optIn(alpha, addrA, false)
	w.optIn(beta, addrB, false)
	it := w.createItem(admin, hid, w.subjectOf(hid, admin), "Moved owner", ptr("2026-05-10"), ptr(alpha))

	// Reassign after the claim and before the candidates are read. The recheck
	// after claim reads the candidates fresh, so the new owner is what counts.
	// (A reassignment after the candidate read cannot be seen by that scan; the
	// next scan picks it up. That later window is not what this test covers.)
	reassigned := false
	hook := func() error {
		if reassigned {
			return nil
		}
		reassigned = true
		w.setAttentionAndOwner(admin, hid, it.ID, beta)
		return nil
	}
	w.scan(w.reminderServiceHookedBeforeRead(hook))
	if !reassigned {
		t.Fatal("reassignment hook did not run; the test proved nothing")
	}
	// Alpha's digest was built from the fresh candidates: the item is no longer
	// alpha's, so alpha has no digest content and receives nothing.
	if n := w.sentTo(addrA); n != 0 {
		t.Fatalf("stale assignment: alpha received %d message(s) for an item reassigned to beta", n)
	}
	if n := w.sentTo(addrB); n != 1 {
		t.Fatalf("new owner: beta received %d message(s), want 1", n)
	}
	assertCarries(t, w.bodiesTo(addrB), "Moved owner")
	assertLacks(t, w.bodiesTo(addrA), "Moved owner")
}

// setAttentionAndOwner changes an item's responsible member through the item
// service, the way a member would from the item page.
func (w *e2eWorld) setAttentionAndOwner(uid, hid, itemID, owner string) {
	w.t.Helper()
	o := owner
	if _, err := w.items.Update(w.t.Context(), uid, hid, itemID, w.currentVersion(uid, hid, itemID), itemapp.Patch{
		ResponsibleUserID: itemapp.Nullable[string]{Set: true, Value: &o},
	}); err != nil {
		w.t.Fatalf("reassign item: %v", err)
	}
}

// grantInstanceAdmin gives a user an instance-admin grant, as the CLI does. It
// completes setup first, as production does.
func (w *e2eWorld) grantInstanceAdmin(uid string) {
	w.t.Helper()
	if _, err := w.admin.Exec(w.t.Context(), `UPDATE installation_state SET setup_required=false`); err != nil {
		w.t.Fatalf("complete setup: %v", err)
	}
	if _, err := w.admin.Exec(w.t.Context(), `INSERT INTO instance_admins (user_id, granted_at, grant_source) VALUES ($1::uuid, now(), 'cli')`, uid); err != nil {
		w.t.Fatalf("grant instance admin: %v", err)
	}
}
