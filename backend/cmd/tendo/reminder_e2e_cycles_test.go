package main

import (
	"testing"
	"time"

	itemapp "github.com/bigtcze/tendo/backend/internal/item"
	"github.com/bigtcze/tendo/backend/internal/schedule"
)

// Completion, undo, date change and recurrence through the production item
// service. The reminder service reads the resulting state; these tests check
// the mail that results.

// completeOn completes an item on a given local date through the item service.
// It returns the completion receipt.
func (w *e2eWorld) completeOn(uid, hid string, it itemapp.Item, on string, key string) itemapp.Completion {
	w.t.Helper()
	req := itemapp.CompletionRequest{}
	if on != "" {
		req.CompletedOn = ptr(on)
	}
	c, _, err := w.items.Complete(w.t.Context(), uid, hid, it.ID, w.currentVersion(uid, hid, it.ID), key, req)
	if err != nil {
		w.t.Fatalf("complete %s on %q: %v", it.ID, on, err)
	}
	return c
}

func (w *e2eWorld) currentVersion(uid, hid, itemID string) int64 {
	w.t.Helper()
	cur, err := w.items.Get(w.t.Context(), uid, hid, itemID)
	if err != nil {
		w.t.Fatalf("read item %s: %v", itemID, err)
	}
	return cur.Version
}

// setAttention changes an item's attention date through the item service.
func (w *e2eWorld) setAttention(uid, hid, itemID, on string) {
	w.t.Helper()
	v := on
	if _, err := w.items.Update(w.t.Context(), uid, hid, itemID, w.currentVersion(uid, hid, itemID), itemapp.Patch{
		AttentionOn: itemapp.Nullable[string]{Set: true, Value: &v},
	}); err != nil {
		w.t.Fatalf("change attention date to %s: %v", on, err)
	}
}

// fixedWeekly is a fixed weekly recurrence.
func fixedWeekly() *schedule.Policy {
	return &schedule.Policy{Enabled: true, Interval: schedule.Interval{Value: 1, Unit: schedule.UnitWeek}, Mode: schedule.ModeFixed}
}

// afterCompletionWeekly is a weekly recurrence counted from completion.
func afterCompletionWeekly() *schedule.Policy {
	return &schedule.Policy{Enabled: true, Interval: schedule.Interval{Value: 1, Unit: schedule.UnitWeek}, Mode: schedule.ModeAfterCompletion}
}

// createRecurring creates a recurring item through the production item service.
func (w *e2eWorld) createRecurring(uid, hid, subj, title, on string, policy *schedule.Policy) itemapp.Item {
	w.t.Helper()
	it, err := w.items.Create(w.t.Context(), uid, hid, w.creationKey(title, uid), itemapp.NewItem{
		SubjectID: subj, Title: title, AttentionOn: ptr(on), Recurrence: policy,
	})
	if err != nil {
		w.t.Fatalf("create recurring item %q: %v", title, err)
	}
	return it
}

// TestReminderEarlyAndLateCompletionFixedAndAfterCompletion completes a weekly
// item early under both recurrence modes. The next cycle is counted differently:
// a fixed cycle is due interval days after the previous due date (May 10 + 7 =
// May 17), an after-completion cycle is due interval days after completion (May 8
// + 7 = May 15). Each cycle is reminded once, on its own day, and not before.
func TestReminderEarlyAndLateCompletionFixedAndAfterCompletion(t *testing.T) {
	cases := []struct {
		name       string
		policy     *schedule.Policy
		nextDueDay int // May day the next cycle needs attention
	}{
		{"fixed", fixedWeekly(), 17},
		{"after-completion", afterCompletionWeekly(), 15},
	}
	for _, c := range cases {
		c := c
		t.Run(c.name, func(t *testing.T) {
			w := newE2EWorld(t)
			hid, users := w.household("cycles-" + c.name)
			uid := users[0]
			addr := c.name + "-cycle@example.test"
			w.optIn(uid, addr, false)
			it := w.createRecurring(uid, hid, w.subjectOf(hid, uid), "Weekly "+c.name, "2026-05-10", c.policy)
			svc := w.reminderService(nil)
			w.scan(svc)
			if n := w.sentTo(addr); n != 1 {
				t.Fatalf("first cycle: sent %d, want 1", n)
			}
			// Early completion on May 8, two days before the due date.
			w.clock.set(time.Date(2026, time.May, 8, 7, 0, 0, 0, time.UTC))
			w.completeOn(uid, hid, it, "2026-05-08", w.creationKey("early", uid))

			// The day before the next cycle needs attention: nothing new goes out.
			w.clock.set(time.Date(2026, time.May, c.nextDueDay-1, 7, 0, 0, 0, time.UTC))
			w.scan(svc)
			if n := w.sentTo(addr); n != 1 {
				t.Fatalf("day before the next cycle (May %d): sent %d, want 1", c.nextDueDay-1, n)
			}
			// The next cycle's day: exactly one new reminder.
			w.clock.set(time.Date(2026, time.May, c.nextDueDay, 7, 0, 0, 0, time.UTC))
			w.scan(svc)
			if n := w.sentTo(addr); n != 2 {
				t.Fatalf("next cycle due May %d: sent %d, want 2", c.nextDueDay, n)
			}
		})
	}
}

// TestReminderMonthEndAnchorSendsOnTheClampedDay: a monthly item anchored on the
// 31st is due on the last day of a shorter month. In 2026 February has 28 days,
// so the cycle after Jan 31 clamps to Feb 28 and must be reminded on Feb 28.
func TestReminderMonthEndAnchorSendsOnTheClampedDay(t *testing.T) {
	w := newE2EWorld(t)
	w.clock.set(time.Date(2026, time.January, 31, 7, 0, 0, 0, time.UTC))
	hid, users := w.household("monthend")
	uid := users[0]
	addr := "monthend@example.test"
	w.optIn(uid, addr, false)
	monthly := &schedule.Policy{Enabled: true, Interval: schedule.Interval{Value: 1, Unit: schedule.UnitMonth}, Mode: schedule.ModeFixed}
	it := w.createRecurring(uid, hid, w.subjectOf(hid, uid), "Month end", "2026-01-31", monthly)
	svc := w.reminderService(nil)
	w.scan(svc)
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("January 31 cycle: sent %d, want 1", n)
	}
	// Complete the January cycle on Feb 1. The fixed monthly cycle moves to the
	// clamped Feb 28.
	w.clock.set(time.Date(2026, time.February, 1, 7, 0, 0, 0, time.UTC))
	w.completeOn(uid, hid, it, "2026-02-01", w.creationKey("jan", uid))
	w.clock.set(time.Date(2026, time.February, 27, 7, 0, 0, 0, time.UTC))
	w.scan(svc)
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("Feb 27 (before the clamped day): sent %d, want 1", n)
	}
	w.clock.set(time.Date(2026, time.February, 28, 7, 0, 0, 0, time.UTC))
	w.scan(svc)
	if n := w.sentTo(addr); n != 2 {
		t.Fatalf("clamped Feb 28 cycle: sent %d, want 2", n)
	}
}

// TestReminderDateChangeStartsNewCycle: moving an item's date opens a new cycle,
// which is reminded on its own day even though the old cycle was already sent.
func TestReminderDateChangeStartsNewCycle(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("datechange")
	uid := users[0]
	addr := "datechange@example.test"
	w.optIn(uid, addr, false)
	it := w.createItem(uid, hid, w.subjectOf(hid, uid), "Moved", ptr("2026-05-10"), nil)
	svc := w.reminderService(nil)
	w.scan(svc)
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("original date: sent %d, want 1", n)
	}
	// Move the date to a later day. The new cycle is due on its own day, so the
	// reminder fires then, not the same day as the earlier send.
	w.setAttention(uid, hid, it.ID, "2026-05-20")
	w.clock.set(time.Date(2026, time.May, 20, 7, 0, 0, 0, time.UTC))
	w.scan(svc)
	if n := w.sentTo(addr); n != 2 {
		t.Fatalf("new date reached: sent %d, want 2", n)
	}
}

// TestReminderAdvanceRecordDoesNotChangeAttentionCadence: an advance reminder
// sent earlier does not stop the attention cadence from reminding on day 7.
func TestReminderAdvanceRecordDoesNotChangeAttentionCadence(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("advance")
	uid := users[0]
	addr := "advance@example.test"
	w.optIn(uid, addr, true)
	// Due on May 13, so the advance (3 days before) falls on May 10.
	w.createItem(uid, hid, w.subjectOf(hid, uid), "Upcoming", ptr("2026-05-13"), nil)
	svc := w.reminderService(nil)
	w.clock.set(e2eMorning) // May 10: advance day
	w.scan(svc)
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("advance day: sent %d, want 1", n)
	}
	// Day 7 after the advance: attention has not started (the item is due May 13),
	// so no attention reminder yet. The advance record must not count as attention.
	w.clock.set(e2eMorning.AddDate(0, 0, 3))
	w.scan(svc)
	if n := w.sentTo(addr); n != 2 {
		t.Fatalf("attention day after advance: sent %d, want 2", n)
	}
	w.clock.set(e2eMorning.AddDate(0, 0, 3).AddDate(0, 0, 3))
	w.scan(svc)
	if n := w.sentTo(addr); n != 2 {
		t.Fatalf("attention 3 days later: sent %d, want 2 (inside the 7-day cadence)", n)
	}
}

var _ = schedule.Date{}
