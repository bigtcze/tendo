package reminder

import (
	"context"
	"errors"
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

func TestBackoffIsBoundedAndOrdered(t *testing.T) {
	want := []time.Duration{5 * time.Minute, 15 * time.Minute, time.Hour, 3 * time.Hour}
	for i, w := range want {
		if got := backoffFor(i + 1); got != w {
			t.Fatalf("backoffFor(%d)=%s want %s", i+1, got, w)
		}
	}
	if backoffFor(99) != 3*time.Hour {
		t.Fatalf("backoff beyond the table must cap at the last step")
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

func TestClassifySMTPOnlyPermanentFive(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want Outcome
	}{
		{name: "rcpt 550 is permanent", err: &smtpErrorForTest{stage: "rcpt", code: 550}, want: Permanent},
		{name: "data 554 is permanent", err: &smtpErrorForTest{stage: "data", code: 554}, want: Permanent},
		{name: "rcpt 451 is transient", err: &smtpErrorForTest{stage: "rcpt", code: 451}, want: Transient},
		{name: "auth 535 is transient", err: &smtpErrorForTest{stage: "auth", code: 535}, want: Transient},
		{name: "network error is transient", err: errors.New("dial timeout"), want: Transient},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := classifyForTest(tc.err); got != tc.want {
				t.Fatalf("outcome=%v want %v", got, tc.want)
			}
		})
	}
}

// smtpErrorForTest and classifyForTest mirror the production classifier so the
// retry policy is pinned in the reminder package without importing SMTP types.
type smtpErrorForTest struct {
	stage string
	code  int
}

func (e *smtpErrorForTest) Error() string { return "smtp" }

func classifyForTest(err error) Outcome {
	var s *smtpErrorForTest
	if errors.As(err, &s) && s.code >= 500 && s.code < 600 && (s.stage == "rcpt" || s.stage == "data") {
		return Permanent
	}
	return Transient
}

// fakeStore records the calls the scan makes, without any database.
type fakeStore struct {
	claimed    map[string]bool
	inserted   [][]string
	digests    []Digest
	exhausted  int
	pruneCalls int
}

func (f *fakeStore) ClaimRunAndInsert(_ context.Context, householdID string, _ schedule.Date, _ time.Time, userIDs []string) (bool, error) {
	if f.claimed == nil {
		f.claimed = map[string]bool{}
	}
	if f.claimed[householdID] {
		return false, nil
	}
	f.claimed[householdID] = true
	f.inserted = append(f.inserted, userIDs)
	return true, nil
}
func (f *fakeStore) ListDueDigests(context.Context, time.Time) ([]Digest, error) {
	return f.digests, nil
}
func (f *fakeStore) FailExhaustedDigests(context.Context, time.Time) (int64, error) {
	f.exhausted++
	return 0, nil
}
func (f *fakeStore) ClaimDigest(context.Context, Digest, time.Time, time.Time) (int, bool, error) {
	return 1, true, nil
}
func (f *fakeStore) CloseStaleDigest(context.Context, Digest) error       { return nil }
func (f *fakeStore) MarkDigestDone(context.Context, Digest) (bool, error) { return true, nil }
func (f *fakeStore) RecordSent(context.Context, Digest, []Due, schedule.Date) (bool, error) {
	return true, nil
}
func (f *fakeStore) MarkDigestRetry(context.Context, Digest, time.Time) (bool, error) {
	return true, nil
}
func (f *fakeStore) MarkDigestFailed(context.Context, Digest) (bool, error)   { return true, nil }
func (f *fakeStore) ListSent(context.Context, string, string) ([]Sent, error) { return nil, nil }
func (f *fakeStore) DeleteExpiredSent(context.Context, schedule.Date, int) (int64, error) {
	f.pruneCalls++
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

// A scan at 08:00 Prague claims the run and inserts one job per member, then
// prunes. A second scan in the same day claims nothing and inserts nothing.
func TestScanClaimsOncePerDay(t *testing.T) {
	prague := mustLoc(t, "Europe/Prague")
	at := time.Date(2026, time.May, 10, 8, 0, 0, 0, prague)
	store := &fakeStore{}
	svc, err := NewService(store, fakePorts{}, classifyForTest, func() time.Time { return at }, time.Second)
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	first, err := svc.Scan(context.Background())
	if err != nil {
		t.Fatalf("first scan: %v", err)
	}
	second, err := svc.Scan(context.Background())
	if err != nil {
		t.Fatalf("second scan: %v", err)
	}
	if first.RunsClaimed != 1 || second.RunsClaimed != 0 {
		t.Fatalf("run claims first=%d second=%d, want 1 then 0", first.RunsClaimed, second.RunsClaimed)
	}
	if len(store.inserted) != 1 || len(store.inserted[0]) != 2 {
		t.Fatalf("inserted=%v, want one run with two members", store.inserted)
	}
	if store.pruneCalls != 2 {
		t.Fatalf("prune calls=%d, want one per scan", store.pruneCalls)
	}
}

func TestNewServiceRejectsIncompleteConfiguration(t *testing.T) {
	if _, err := NewService(nil, fakePorts{}, classifyForTest, time.Now, time.Second); err == nil {
		t.Fatal("expected error for missing store")
	}
	if _, err := NewService(&fakeStore{}, fakePorts{}, classifyForTest, time.Now, 0); err == nil {
		t.Fatal("expected error for zero timeout")
	}
}

// One attempt can take a whole send plus every read around it. The lease must
// outlast that worst case, or a second scanner can re-claim a digest that is
// still being sent. Worst case: SendBudget, then recipient, candidate, sent and
// subject-name reads, each bounded by one DB call budget.
func TestLeaseCoversWorstCaseAttempt(t *testing.T) {
	const dbCalls = 4 // recipient, candidates, sent records, subject names
	worst := SendBudget + dbCalls*MaxDBCallBudget
	if LeaseDuration < worst+LeaseMargin {
		t.Fatalf("LeaseDuration %s does not cover worst-case attempt %s plus margin %s", LeaseDuration, worst, LeaseMargin)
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
	digests    []Digest
	claimTimes []time.Time
	leases     []time.Time
}

func (r *recordingStore) ListDueDigests(context.Context, time.Time) ([]Digest, error) {
	return r.digests, nil
}

func (r *recordingStore) ClaimDigest(_ context.Context, _ Digest, now, lease time.Time) (int, bool, error) {
	r.claimTimes = append(r.claimTimes, now)
	r.leases = append(r.leases, lease)
	return 1, true, nil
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
		store.digests = append(store.digests, Digest{HouseholdID: "h1", UserID: string(rune('a' + i)), DigestOn: mustDate(t, 2026, 5, 10)})
	}
	svc, err := NewService(store, fakePorts{}, classifyForTest, clk.now, time.Second)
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

func mustDate(t *testing.T, y int, m time.Month, d int) schedule.Date {
	t.Helper()
	date, err := schedule.NewDate(y, m, d)
	if err != nil {
		t.Fatal(err)
	}
	return date
}
