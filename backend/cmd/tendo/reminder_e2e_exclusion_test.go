package main

import (
	"fmt"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/email"
	"github.com/bigtcze/tendo/backend/internal/reminder"
)

// Routing uses current membership and the item's responsible member only. Being
// an instance admin, an item's creator or a subject's linked person never makes
// someone a recipient.

// TestReminderInstanceAdminWithoutMembershipGetsNothing: an opted-in instance
// admin outside the household gets no digest. The household's own member does.
func TestReminderInstanceAdminWithoutMembershipGetsNothing(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("exclusion", "member")
	admin, member := users[0], users[1]
	outsider := w.user("outsider")
	addrOutsider, addrMember := "outsider-excl@example.test", "member-excl@example.test"
	w.optIn(outsider, addrOutsider, false)
	w.grantInstanceAdmin(outsider)
	w.optIn(member, addrMember, false)
	w.createItem(admin, hid, w.subjectOf(hid, admin), "Shared task", ptr("2026-05-10"), nil)

	w.scan(w.reminderService(nil))

	if n := w.sentTo(addrOutsider); n != 0 {
		t.Fatalf("instance admin without membership received %d message(s), want 0", n)
	}
	if n := w.sentTo(addrMember); n != 1 {
		t.Fatalf("member received %d message(s), want 1", n)
	}
	assertCarries(t, w.bodiesTo(addrMember), "Shared task")
}

// TestReminderFormerMemberWhoCreatedTheItemGetsNothing: a member creates an
// unassigned item about their own linked person and then leaves. They stay the
// item's creator, but only the remaining member is reminded.
func TestReminderFormerMemberWhoCreatedTheItemGetsNothing(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("former", "creator")
	admin, creator := users[0], users[1]
	addrAdmin, addrCreator := "admin-former@example.test", "creator-former@example.test"
	w.optIn(admin, addrAdmin, false)
	w.optIn(creator, addrCreator, false)
	w.createItem(creator, hid, w.linkedSubject(hid, creator), "Left behind", ptr("2026-05-10"), nil)
	if err := newMemberRemovalService(w.app).RemoveMember(t.Context(), admin, hid, creator, 1); err != nil {
		t.Fatalf("remove creator: %v", err)
	}

	w.scan(w.reminderService(nil))

	if n := w.sentTo(addrCreator); n != 0 {
		t.Fatalf("former member who created the item received %d message(s), want 0", n)
	}
	if n := w.sentTo(addrAdmin); n != 1 {
		t.Fatalf("remaining member received %d message(s), want 1", n)
	}
	assertCarries(t, w.bodiesTo(addrAdmin), "Left behind")
}

// TestReminderCreatorAndLinkedPersonAreNotRecipients: the item has a responsible
// member. Its creator and its subject's linked person are both opted-in current
// members, and neither is reminded.
func TestReminderCreatorAndLinkedPersonAreNotRecipients(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("linked", "linked", "responsible")
	creator, linked, responsible := users[0], users[1], users[2]
	addrCreator, addrLinked, addrResponsible := "creator-link@example.test", "linked-link@example.test", "responsible-link@example.test"
	w.optIn(creator, addrCreator, false)
	w.optIn(linked, addrLinked, false)
	w.optIn(responsible, addrResponsible, false)
	w.createItem(creator, hid, w.linkedSubject(hid, linked), "Assigned task", ptr("2026-05-10"), ptr(responsible))

	w.scan(w.reminderService(nil))

	if n := w.sentTo(addrCreator); n != 0 {
		t.Fatalf("creator received %d message(s), want 0", n)
	}
	if n := w.sentTo(addrLinked); n != 0 {
		t.Fatalf("linked person received %d message(s), want 0", n)
	}
	if n := w.sentTo(addrResponsible); n != 1 {
		t.Fatalf("responsible member received %d message(s), want 1", n)
	}
	assertCarries(t, w.bodiesTo(addrResponsible), "Assigned task")
}

// linkedSubject seeds the person that membership provisioning creates for every
// member. The world inserts memberships directly, so that step has not run.
func (w *e2eWorld) linkedSubject(hid, linked string) string {
	w.t.Helper()
	var id string
	if err := w.admin.QueryRow(w.t.Context(), `INSERT INTO subjects (household_id, type, name, linked_user_id) VALUES ($1::uuid, 'person', 'Linked person', $2::uuid) RETURNING id::text`, hid, linked).Scan(&id); err != nil {
		w.t.Fatalf("seed linked person: %v", err)
	}
	return id
}

// TestReminderHouseholdRunIsOnePerMemberNotPerCreator: the creator of an
// unassigned item is a member; they receive one digest for the household, not
// one per item they created.
func TestReminderHouseholdRunIsOnePerMemberNotPerCreator(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("creator", "maker")
	maker := users[1]
	addr := "maker-creator@example.test"
	w.optIn(maker, addr, false)
	subj := w.subjectOf(hid, maker)
	w.createItem(maker, hid, subj, "First made", ptr("2026-05-10"), nil)
	w.createItem(maker, hid, subj, "Second made", ptr("2026-05-10"), nil)

	w.scan(w.reminderService(nil))
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("creator received %d messages for two items, want 1 digest", n)
	}
	assertCarries(t, w.bodiesTo(addr), "First made", "Second made")
}

// TestReminderMemberRemovedInsideTheRunGetsNothing: the member is removed after
// their own digest was claimed and before their recipient read. Their settings
// and the unassigned item still exist, so only the membership recheck stops the
// mail.
func TestReminderMemberRemovedInsideTheRunGetsNothing(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("inrun", "leaving")
	admin, leaving := users[0], users[1]
	addr := "leaving-run@example.test"
	w.optIn(leaving, addr, false)
	w.createItem(admin, hid, w.subjectOf(hid, admin), "In run", ptr("2026-05-10"), nil)

	removed := false
	w.scan(w.buildService(func(p reminder.Ports) reminder.Ports {
		return recipientHookPorts{Ports: p, onlyFor: leaving, before: func() error {
			if s := w.digestStatus(hid, leaving); s != "sending" {
				t.Fatalf("digest status %q at the recipient read, want sending (claimed)", s)
			}
			removed = true
			return newMemberRemovalService(w.app).RemoveMember(t.Context(), admin, hid, leaving, 1)
		}}
	}))
	if !removed {
		t.Fatal("removal hook did not run; the test proved nothing")
	}
	if n := w.sentTo(addr); n != 0 {
		t.Fatalf("member removed inside the run received %d message(s), want 0", n)
	}
}

// TestReminderExhaustedAttemptsStopTheDay: every attempt fails transiently. The
// digest is retried on the same local day until MaxAttempts, then stops. A later
// scan that same day must not send, and the digest ends failed.
func TestReminderExhaustedAttemptsStopTheDay(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("exhaust")
	addr := "exhaust@example.test"
	w.optIn(users[0], addr, false)
	w.createItem(users[0], hid, w.subjectOf(hid, users[0]), "Always failing", ptr("2026-05-10"), nil)

	svc := w.reminderService(func() error {
		return &email.Error{Stage: "connect", Err: fmt.Errorf("dial refused")}
	})
	// Each scan lands once the previous retry is due: the backoff steps are 5m,
	// 15m, 1h and 3h. The last step lands at 12:00 Prague, still the same day.
	steps := []time.Duration{0, 5 * time.Minute, 15 * time.Minute, time.Hour, 3 * time.Hour}
	for i := 0; i < reminder.MaxAttempts; i++ {
		w.clock.set(w.clock.now().Add(steps[i]))
		w.scan(svc)
	}
	if n := w.sentTo(addr); n != 0 {
		t.Fatalf("every attempt failed, yet %d message(s) were accepted", n)
	}
	if s := w.digestStatus(hid, users[0]); s != "failed" {
		t.Fatalf("after %d attempts digest status %q, want failed", reminder.MaxAttempts, s)
	}
	// One more scan later the same day must not take another attempt.
	w.scan(svc)
	if got := w.digestAttempts(hid, users[0]); got != reminder.MaxAttempts {
		t.Fatalf("attempts %d, want exactly %d (no attempt past the cap)", got, reminder.MaxAttempts)
	}
}

// digestAttempts reads one member's attempt count for today, through the admin role.
func (w *e2eWorld) digestAttempts(hid, uid string) int {
	w.t.Helper()
	var n int
	if err := w.admin.QueryRow(w.t.Context(), `SELECT attempts FROM reminder_digests WHERE household_id=$1::uuid AND user_id=$2::uuid`, hid, uid).Scan(&n); err != nil {
		w.t.Fatalf("read digest attempts: %v", err)
	}
	return n
}

// TestReminderRunStartsAtTheLocalEightOClock: a scan at 07:59 Prague sends
// nothing, and the same household's scan at 08:00 Prague sends the digest. The
// run hour is local, so the household's zone decides the boundary.
func TestReminderRunStartsAtTheLocalEightOClock(t *testing.T) {
	w := newE2EWorld(t)
	w.clock.set(time.Date(2026, time.May, 10, 5, 59, 0, 0, time.UTC)) // 07:59 Prague
	hid, users := w.household("boundary")
	addr := "boundary@example.test"
	w.optIn(users[0], addr, false)
	w.createItem(users[0], hid, w.subjectOf(hid, users[0]), "Boundary", ptr("2026-05-10"), nil)

	svc := w.reminderService(nil)
	w.scan(svc)
	if n := w.sentTo(addr); n != 0 {
		t.Fatalf("07:59 local: sent %d, want 0 (before the run hour)", n)
	}
	w.clock.set(time.Date(2026, time.May, 10, 6, 0, 0, 0, time.UTC)) // 08:00 Prague
	w.scan(svc)
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("08:00 local: sent %d, want 1", n)
	}
}
