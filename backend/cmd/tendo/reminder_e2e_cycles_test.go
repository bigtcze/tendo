package main

import (
	"fmt"
	"strings"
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

// forwardClock moves the test clock to at. It fails the test when at is earlier
// than the current clock, so a scenario can only run forward in time.
func (w *e2eWorld) forwardClock(at time.Time) {
	w.t.Helper()
	if at.Before(w.clock.now()) {
		w.t.Fatalf("clock moved backwards: %s is before %s", at.Format(time.RFC3339), w.clock.now().Format(time.RFC3339))
	}
	w.clock.set(at)
}

// utcAt is 07:00 UTC on a 2026 May day. In Prague that is 09:00, after the 08:00 run.
func utcAt(day int) time.Time {
	return time.Date(2026, time.May, day, 7, 0, 0, 0, time.UTC)
}

// TestReminderEarlyAndLateCompletionFixedAndAfterCompletion covers a weekly item
// under both recurrence modes, completed early and late. The expected days come
// from .agents/RECURRENCE.md, not from the code under test:
//
//   - Fixed: "one completion consumes the CURRENT scheduled occurrence and chooses
//     the earliest strictly subsequent anchor that is also after the local
//     completion date." The first cycle is due May 10, so the anchors are May 17,
//     May 24, and so on.
//   - After-completion: the next cycle is the completion date plus one interval.
//
// Early rows (completed May 8, before the first cycle's reminder on May 10 ever
// runs):
//
//	fixed next cycle May 17; after-completion next cycle May 15.
//
// Late rows (the first cycle is reminded on May 10, then completed later):
//
//	after-completion completed May 12, next cycle May 19;
//	fixed completed May 18, after the May 17 anchor has passed, next cycle May 24.
//
// Each row checks that nothing new is sent on the day before the next cycle and
// exactly one new digest goes out on its day. The clock only moves forward.
func TestReminderEarlyAndLateCompletionFixedAndAfterCompletion(t *testing.T) {
	cases := []struct {
		name   string
		policy *schedule.Policy
		// firstScan is the day the first cycle is reminded (May 10), or 0 when the
		// completion comes before any scan of the first cycle (the early rows).
		firstScan int
		// completedDay is the day of the completion. It is also the scan clock day
		// for the completion, and must be after firstScan when firstScan is set.
		completedDay int
		// dayBefore and dueDay are the days the expected digests are checked on.
		dayBefore, dueDay int
		// sentBeforeCompletion is the count before the completion.
		sentBeforeCompletion int
	}{
		// Early: complete May 8, before the first cycle's reminder runs on May 10.
		// Fixed: the next anchor is May 17, so the day before is May 16.
		{"fixed early", fixedWeekly(), 0, 8, 16, 17, 0},
		// After-completion: completed May 8 plus 7 is May 15, so the day before is May 14.
		{"after-completion early", afterCompletionWeekly(), 0, 8, 14, 15, 0},
		// Late: the first cycle was reminded on May 10, then completed May 12.
		// After-completion: May 12 plus 7 is May 19, so the day before is May 18.
		{"after-completion late", afterCompletionWeekly(), 10, 12, 18, 19, 1},
		// Late fixed: completed May 18, after the May 17 anchor has passed. The
		// next anchor after May 18 is May 24, so the day before is May 23.
		{"fixed late", fixedWeekly(), 10, 18, 23, 24, 1},
	}
	for _, c := range cases {
		c := c
		t.Run(c.name, func(t *testing.T) {
			w := newE2EWorld(t)
			name := strings.ReplaceAll(c.name, " ", "-")
			hid, users := w.household("cycles-" + name)
			uid := users[0]
			addr := name + "-cycle@example.test"
			w.optIn(uid, addr, false)
			svc := w.reminderService(nil)

			// Early rows start before May 8, so the first scan is never run on May 10.
			// newE2EWorld starts the clock at May 10, so the starting instant is set
			// here once, before the item exists or any scan runs. Every later move uses
			// forwardClock.
			start := utcAt(c.completedDay - 1)
			if c.firstScan != 0 {
				start = utcAt(c.firstScan)
			}
			w.clock.set(start)
			it := w.createRecurring(uid, hid, w.subjectOf(hid, uid), "Weekly "+c.name, "2026-05-10", c.policy)
			if c.firstScan != 0 {
				w.scan(svc)
				if n := w.sentTo(addr); n != 1 {
					t.Fatalf("first cycle May %d: sent %d, want 1", c.firstScan, n)
				}
			}

			// Complete on the completion day. The clock only moves forward to get there.
			w.forwardClock(utcAt(c.completedDay))
			w.completeOn(uid, hid, it, fmt.Sprintf("2026-05-%02d", c.completedDay), w.creationKey("complete-"+name, uid))

			// The day before the next cycle: nothing new goes out.
			w.forwardClock(utcAt(c.dayBefore))
			w.scan(svc)
			if n := w.sentTo(addr); n != c.sentBeforeCompletion {
				t.Fatalf("day before the next cycle (May %d): sent %d, want %d", c.dayBefore, n, c.sentBeforeCompletion)
			}

			// The next cycle's day: exactly one new digest.
			w.forwardClock(utcAt(c.dueDay))
			w.scan(svc)
			if n := w.sentTo(addr); n != c.sentBeforeCompletion+1 {
				t.Fatalf("next cycle due May %d: sent %d, want %d", c.dueDay, n, c.sentBeforeCompletion+1)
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

// TestReminderRecurringUndoRemindsAgainAfterSevenDays: a recurring cycle is
// reminded on May 10, completed and undone the same day. The restored cycle is
// not sent again on the next day's run, and it is reminded again 7 days after
// the original send (May 17), in both recurrence modes.
func TestReminderRecurringUndoRemindsAgainAfterSevenDays(t *testing.T) {
	cases := []struct {
		name   string
		policy *schedule.Policy
	}{
		{"fixed", fixedWeekly()},
		{"after-completion", afterCompletionWeekly()},
	}
	for _, c := range cases {
		c := c
		t.Run(c.name, func(t *testing.T) {
			w := newE2EWorld(t)
			hid, users := w.household("recurring-undo-" + c.name)
			uid := users[0]
			addr := "undo-" + c.name + "@example.test"
			w.optIn(uid, addr, false)
			it := w.createRecurring(uid, hid, w.subjectOf(hid, uid), "Recurring "+c.name, "2026-05-10", c.policy)
			svc := w.reminderService(nil)

			w.clock.set(e2eMorning)
			w.scan(svc)
			if n := w.sentTo(addr); n != 1 {
				t.Fatalf("original cycle May 10: sent %d, want 1", n)
			}
			done, _, err := w.items.Complete(w.t.Context(), uid, hid, it.ID, w.currentVersion(uid, hid, it.ID), w.creationKey("rc-"+c.name, uid), itemapp.CompletionRequest{})
			if err != nil {
				t.Fatalf("complete: %v", err)
			}
			if _, err := w.items.UndoCompletion(w.t.Context(), uid, hid, it.ID, done.ID, w.currentVersion(uid, hid, it.ID)); err != nil {
				t.Fatalf("undo: %v", err)
			}
			// Undo must restore the May 10 cycle itself. Without the undo the item
			// would sit on the next cycle (May 17), and the sends below would look
			// the same, so this assertion is what proves the undo took effect.
			restored, err := w.items.Get(w.t.Context(), uid, hid, it.ID)
			if err != nil {
				t.Fatalf("read item after undo: %v", err)
			}
			if restored.AttentionOn == nil || restored.AttentionOn.String() != "2026-05-10" {
				t.Fatalf("after undo the attention date is %v, want the restored 2026-05-10 cycle", restored.AttentionOn)
			}

			// The next day: the restored cycle was sent a day ago, so it stays quiet.
			w.clock.set(e2eMorning.AddDate(0, 0, 1))
			w.scan(svc)
			if n := w.sentTo(addr); n != 1 {
				t.Fatalf("restored cycle re-sent the next day: sent %d, want 1", n)
			}

			// Seven days after the original send: reminded again.
			w.clock.set(e2eMorning.AddDate(0, 0, 7))
			w.scan(svc)
			if n := w.sentTo(addr); n != 2 {
				t.Fatalf("restored cycle 7 days after the send: sent %d, want 2", n)
			}
		})
	}
}

// TestReminderPausedItemSendsNothingUntilResumed: a paused item is due today but
// is not in the candidate list, so the scan sends nothing. Resuming it through the
// item service makes it a candidate, and the next day's run sends it. The second
// scan is on a later local day, because a household runs once per local day.
func TestReminderPausedItemSendsNothingUntilResumed(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("paused")
	uid := users[0]
	addr := "paused@example.test"
	w.optIn(uid, addr, false)
	it := w.createItem(uid, hid, w.subjectOf(hid, uid), "Paused boiler", ptr("2026-05-10"), nil)
	paused := "paused"
	if _, err := w.items.Update(w.t.Context(), uid, hid, it.ID, w.currentVersion(uid, hid, it.ID), itemapp.Patch{WorkflowState: &paused}); err != nil {
		t.Fatalf("pause: %v", err)
	}
	svc := w.reminderService(nil)
	w.clock.set(e2eMorning)
	w.scan(svc)
	if n := w.sentTo(addr); n != 0 {
		t.Fatalf("paused item on its due day: sent %d, want 0", n)
	}

	open := "open"
	if _, err := w.items.Update(w.t.Context(), uid, hid, it.ID, w.currentVersion(uid, hid, it.ID), itemapp.Patch{WorkflowState: &open}); err != nil {
		t.Fatalf("resume: %v", err)
	}
	// The run for May 10 already happened (it sent nothing). A later day's scan
	// reaches the resumed item.
	w.clock.set(e2eMorning.AddDate(0, 0, 1))
	w.scan(svc)
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("resumed item on a later day: sent %d, want 1", n)
	}
	assertCarries(t, w.bodiesTo(addr), "Paused boiler")
}
