package reminder

import (
	"context"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/schedule"
)

func mustLoc(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(name)
	if err != nil {
		t.Fatalf("load %s: %v", name, err)
	}
	return loc
}

func TestHouseholdRunDueRules(t *testing.T) {
	prague := mustLoc(t, "Europe/Prague")
	// Created on 2026-05-09 local Prague time, well before the run days below.
	created := time.Date(2026, time.May, 9, 12, 0, 0, 0, prague)
	h := Household{ID: "h", Timezone: "Europe/Prague", CreatedAt: created}
	cases := []struct {
		name string
		at   time.Time
		due  bool
	}{
		{name: "midnight is before the run hour", at: time.Date(2026, time.May, 10, 0, 0, 0, 0, prague), due: false},
		{name: "0759 local is not due", at: time.Date(2026, time.May, 10, 7, 59, 0, 0, prague), due: false},
		{name: "0800 local is due", at: time.Date(2026, time.May, 10, 8, 0, 0, 0, prague), due: true},
		{name: "late morning is due", at: time.Date(2026, time.May, 10, 11, 30, 0, 0, prague), due: true},
		{name: "created earlier today is not due", at: time.Date(2026, time.May, 9, 20, 0, 0, 0, prague), due: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, due, err := householdRunDue(h, tc.at)
			if err != nil {
				t.Fatalf("householdRunDue: %v", err)
			}
			if due != tc.due {
				t.Fatalf("due=%v want %v", due, tc.due)
			}
		})
	}
}

// Both DST transitions in Prague: the local 08:00 run is found on each date and
// the business date does not skip or repeat across the change.
func TestHouseholdRunDueAcrossDST(t *testing.T) {
	prague := mustLoc(t, "Europe/Prague")
	h := Household{ID: "h", Timezone: "Europe/Prague", CreatedAt: time.Date(2026, time.January, 1, 0, 0, 0, 0, prague)}
	cases := []struct {
		name string
		at   time.Time
		want string
	}{
		{name: "spring forward day 0800", at: time.Date(2026, time.March, 29, 8, 0, 0, 0, prague), want: "2026-03-29"},
		{name: "fall back day 0800", at: time.Date(2026, time.October, 25, 8, 0, 0, 0, prague), want: "2026-10-25"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			day, due, err := householdRunDue(h, tc.at)
			if err != nil || !due {
				t.Fatalf("due=%v err=%v", due, err)
			}
			if day.String() != tc.want {
				t.Fatalf("day=%s want %s", day.String(), tc.want)
			}
		})
	}
}

// Two timezones at one instant give different business days and run decisions.
func TestHouseholdRunDueTwoTimezones(t *testing.T) {
	at := time.Date(2026, time.May, 10, 6, 30, 0, 0, time.UTC) // 08:30 Prague, 00:30 New York
	created := time.Date(2026, time.May, 1, 0, 0, 0, 0, time.UTC)
	prague := Household{ID: "p", Timezone: "Europe/Prague", CreatedAt: created}
	newYork := Household{ID: "n", Timezone: "America/New_York", CreatedAt: created}
	day, due, err := householdRunDue(prague, at)
	if err != nil || !due || day.String() != "2026-05-10" {
		t.Fatalf("prague day=%s due=%v err=%v", day.String(), due, err)
	}
	_, due, err = householdRunDue(newYork, at)
	if err != nil || due {
		t.Fatalf("new york due=%v err=%v, want not due before 08:00 local", due, err)
	}
}

func TestBackoffSchedule(t *testing.T) {
	want := []time.Duration{5 * time.Minute, 15 * time.Minute, time.Hour, 3 * time.Hour}
	for i, w := range want {
		if got := backoffFor(i + 1); got != w {
			t.Fatalf("backoffFor(%d)=%s want %s", i+1, got, w)
		}
	}
}

func TestRetryNeverCrossesLocalDay(t *testing.T) {
	prague := mustLoc(t, "Europe/Prague")
	late := time.Date(2026, time.May, 10, 23, 30, 0, 0, prague)
	next := late.Add(backoffFor(3))
	same, err := sameLocalDay(next, late, "Europe/Prague")
	if err != nil || same {
		t.Fatalf("23:30 plus 1h must not be the same local day: same=%v err=%v", same, err)
	}
}

// classifyTransient is a classifier for tests that do not exercise retry outcomes.
// The production SMTP classifier is covered in cmd/tendo/reminder_adapter_test.go.
func classifyTransient(error) Outcome { return Transient }

// fakeStore lets every claim and write succeed, without any database.
type fakeStore struct {
	digests []Digest
}

func (f *fakeStore) ClaimRunAndInsert(context.Context, string, schedule.Date, time.Time, []string) (bool, error) {
	return true, nil
}
func (f *fakeStore) ListDueDigests(context.Context, time.Time) ([]Digest, error) {
	return f.digests, nil
}
func (f *fakeStore) FailExhaustedDigests(context.Context, time.Time) error {
	return nil
}
func (f *fakeStore) ClaimDigest(context.Context, Digest, time.Time, time.Time) (int32, bool, error) {
	return 1, true, nil
}
func (f *fakeStore) CloseStaleDigest(context.Context, Digest) error { return nil }
func (f *fakeStore) MarkDigestDone(context.Context, Digest) error   { return nil }
func (f *fakeStore) RecordSent(context.Context, Digest, []Due, schedule.Date) (bool, error) {
	return true, nil
}
func (f *fakeStore) MarkDigestRetry(context.Context, Digest, time.Time) (bool, error) {
	return true, nil
}
func (f *fakeStore) MarkDigestFailed(context.Context, Digest) (bool, error)   { return true, nil }
func (f *fakeStore) ListSent(context.Context, string, string) ([]Sent, error) { return nil, nil }
func (f *fakeStore) DeleteExpiredSent(context.Context, schedule.Date, int32) (int64, error) {
	return 0, nil
}

// fakePorts gives one household with two members and no candidates.
type fakePorts struct{}

func (fakePorts) Households(context.Context) ([]Household, error) {
	return []Household{{ID: "h1", Name: "Home", Timezone: "Europe/Prague", CreatedAt: time.Date(2026, time.May, 1, 0, 0, 0, 0, time.UTC)}}, nil
}
func (fakePorts) MemberIDs(context.Context, string) ([]string, error) {
	return []string{"u1", "u2"}, nil
}
func (fakePorts) Recipient(context.Context, string, string) (Recipient, error) {
	return Recipient{Eligible: false}, nil
}
func (fakePorts) Candidates(context.Context, string, string, schedule.Date, schedule.Date) ([]Candidate, error) {
	return nil, nil
}
func (fakePorts) Send(context.Context, Digest, Recipient, []Due) error { return nil }

func TestNewServiceRejectsIncompleteConfiguration(t *testing.T) {
	if _, err := NewService(nil, fakePorts{}, classifyTransient, time.Now, time.Second); err == nil {
		t.Fatal("expected error for missing store")
	}
	if _, err := NewService(&fakeStore{}, fakePorts{}, classifyTransient, time.Now, 0); err == nil {
		t.Fatal("expected error for zero timeout")
	}
}

// advancingClock returns a fresh instant on each read, like a real clock during
// a slow scan.
type advancingClock struct {
	at   time.Time
	step time.Duration
}

func (c *advancingClock) now() time.Time {
	t := c.at
	c.at = c.at.Add(c.step)
	return t
}

// recordingStore records the instants of each ClaimDigest, so a test can see
// whether later claims carry a stale "now".
type recordingStore struct {
	fakeStore
	claimTimes []time.Time
	leases     []time.Time
}

func (r *recordingStore) ClaimDigest(_ context.Context, _ Digest, now, lease time.Time) (int32, bool, error) {
	r.claimTimes = append(r.claimTimes, now)
	r.leases = append(r.leases, lease)
	return 1, true, nil
}

// runClaimStore applies the claim rule of ClaimHouseholdRun: a household's run
// is claimed for a local day only when that day is later than the last claimed
// one. It lets the zone-change test observe duplicate runs the way the database
// would refuse them.
type runClaimStore struct {
	fakeStore
	lastRun map[string]schedule.Date
	claimed []schedule.Date
}

func (r *runClaimStore) ClaimRunAndInsert(_ context.Context, householdID string, runOn schedule.Date, _ time.Time, _ []string) (bool, error) {
	if r.lastRun == nil {
		r.lastRun = map[string]schedule.Date{}
	}
	if last, ok := r.lastRun[householdID]; ok && !last.Before(runOn) {
		return false, nil
	}
	r.lastRun[householdID] = runOn
	r.claimed = append(r.claimed, runOn)
	return true, nil
}

// fakeZonePorts serves one household whose zone can change between scans, the
// way the household row does after a committed timezone update.
type fakeZonePorts struct {
	fakePorts
	zone string
}

func (f *fakeZonePorts) Households(context.Context) ([]Household, error) {
	return []Household{{ID: "h1", Name: "Home", Timezone: f.zone, CreatedAt: time.Date(2026, time.May, 1, 0, 0, 0, 0, time.UTC)}}, nil
}

// A timezone change must not produce a second digest run for a local day that
// already ran, and the run for the new zone's day is claimed at the new zone's
// 08:00. Prague 08:30 on 2026-05-10 runs the digest for that day. Moving the
// household to America/New_York at the same instant makes the New York day
// 2026-05-10 too, still before its 08:00, so no run is claimed. Only after the
// New York 08:00 does the run for 2026-05-10 claim again, and the store refuses
// the repeat, so a single day yields one claim.
func TestScanTimezoneChangeClaimsEachLocalDayOnce(t *testing.T) {
	prague := mustLoc(t, "Europe/Prague")
	newYork := mustLoc(t, "America/New_York")
	store := &runClaimStore{}
	ports := &fakeZonePorts{zone: "Europe/Prague"}
	at := time.Date(2026, time.May, 10, 8, 30, 0, 0, prague)
	clk := &advancingClock{at: at, step: 0}
	svc, err := NewService(store, ports, classifyTransient, clk.now, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Scan(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(store.claimed) != 1 || store.claimed[0].String() != "2026-05-10" {
		t.Fatalf("first scan claimed %v", store.claimed)
	}

	// The zone changes at the same instant. New York is still 02:30 on
	// 2026-05-10, before its run hour, so nothing is claimed.
	ports.zone = "America/New_York"
	clk.at = clk.at.In(newYork)
	if _, err := svc.Scan(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(store.claimed) != 1 {
		t.Fatalf("zone change before the New York run hour claimed again: %v", store.claimed)
	}

	// New York reaches 08:00 on the same local date it already ran: refused.
	clk.at = time.Date(2026, time.May, 10, 8, 0, 0, 0, newYork)
	if _, err := svc.Scan(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(store.claimed) != 1 {
		t.Fatalf("second run for the same local day was claimed: %v", store.claimed)
	}

	// The next New York day is claimed exactly once.
	clk.at = time.Date(2026, time.May, 11, 8, 0, 0, 0, newYork)
	for i := 0; i < 2; i++ {
		if _, err := svc.Scan(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	if len(store.claimed) != 2 || store.claimed[1].String() != "2026-05-11" {
		t.Fatalf("next day claims=%v, want one claim for 2026-05-11", store.claimed)
	}
}

// A slow scan must read the clock for each digest. With the clock advancing 40
// seconds per read, a stale start-of-scan instant would hand later claims leases
// that are already expired.
func TestScanReadsClockPerDigest(t *testing.T) {
	prague := mustLoc(t, "Europe/Prague")
	start := time.Date(2026, time.May, 10, 8, 0, 0, 0, prague)
	clk := &advancingClock{at: start, step: 40 * time.Second}
	store := &recordingStore{}
	for i := 0; i < 4; i++ {
		store.digests = append(store.digests, Digest{HouseholdID: "h1", UserID: string(rune('a' + i)), DigestOn: today(t)})
	}
	svc, err := NewService(store, fakePorts{}, classifyTransient, clk.now, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Scan(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(store.claimTimes) != 4 {
		t.Fatalf("claims=%d, want 4", len(store.claimTimes))
	}
	for i := 1; i < len(store.claimTimes); i++ {
		if !store.claimTimes[i].After(store.claimTimes[i-1]) {
			t.Fatalf("claim %d used a stale clock: %v not after %v", i, store.claimTimes[i], store.claimTimes[i-1])
		}
		if !store.leases[i].After(store.claimTimes[i]) {
			t.Fatalf("claim %d lease already expired at claim time", i)
		}
	}
}
