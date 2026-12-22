package main

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/reminder"
	"github.com/bigtcze/tendo/backend/internal/schedule"
)

// Non-database tests for the digest job's wiring and logging. The reminder
// Service runs for real over an in-memory Store and Ports. Only the store and
// the SMTP send are fakes; the scan, the sweeper and the logging are production.

// fakeStore records claims and sends, and reports one household run as due.
type fakeStore struct {
	claimed bool
	digests map[string]reminder.Digest
}

func (f *fakeStore) ClaimRunAndInsert(ctx context.Context, hid string, runOn schedule.Date, runAt time.Time, users []string) (bool, error) {
	if f.claimed {
		return false, nil
	}
	f.claimed = true
	f.digests = map[string]reminder.Digest{}
	for _, u := range users {
		f.digests[u] = reminder.Digest{HouseholdID: hid, UserID: u, DigestOn: runOn, Attempt: 1}
	}
	return true, nil
}

func (f *fakeStore) ListDueDigests(ctx context.Context, now time.Time) ([]reminder.Digest, error) {
	var out []reminder.Digest
	for _, d := range f.digests {
		out = append(out, d)
	}
	return out, nil
}

func (f *fakeStore) FailExhaustedDigests(ctx context.Context, now time.Time) (int64, error) {
	return 0, nil
}

func (f *fakeStore) ClaimDigest(ctx context.Context, d reminder.Digest, now, lease time.Time) (int, bool, error) {
	return 1, true, nil
}

func (f *fakeStore) CloseStaleDigest(ctx context.Context, d reminder.Digest) error { return nil }

func (f *fakeStore) MarkDigestDone(ctx context.Context, d reminder.Digest) (bool, error) {
	return true, nil
}

func (f *fakeStore) RecordSent(ctx context.Context, d reminder.Digest, due []reminder.Due, on schedule.Date) (bool, error) {
	return true, nil
}

func (f *fakeStore) MarkDigestRetry(ctx context.Context, d reminder.Digest, at time.Time) (bool, error) {
	return true, nil
}

func (f *fakeStore) MarkDigestFailed(ctx context.Context, d reminder.Digest) (bool, error) {
	return true, nil
}

func (f *fakeStore) ListSent(ctx context.Context, hid, uid string) ([]reminder.Sent, error) {
	return nil, nil
}

func (f *fakeStore) DeleteExpiredSent(ctx context.Context, cutoff schedule.Date, batch int) (int64, error) {
	return 0, nil
}

// fakePorts offers one household with one member who has one due item. Send
// runs the supplied hook, so a test controls how long a send takes or whether
// it fails.
type fakePorts struct {
	send func(ctx context.Context) error
}

func (p fakePorts) Households(ctx context.Context) ([]reminder.Household, error) {
	return []reminder.Household{{ID: "h1", Name: "House", Timezone: "UTC", CreatedAt: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)}}, nil
}

func (p fakePorts) MemberIDs(ctx context.Context, hid string) ([]string, error) {
	return []string{"u1"}, nil
}

func (p fakePorts) Recipient(ctx context.Context, hid, uid string) (reminder.Recipient, error) {
	return reminder.Recipient{Address: "u1@example.test", Language: "en", Eligible: true}, nil
}

func (p fakePorts) Candidates(ctx context.Context, hid, uid string, today, advanceOn schedule.Date) ([]reminder.Candidate, error) {
	d := today
	return []reminder.Candidate{{ItemID: "i1", Title: "Due", AttentionOn: &d}}, nil
}

func (p fakePorts) Send(ctx context.Context, d reminder.Digest, r reminder.Recipient, due []reminder.Due) error {
	return p.send(ctx)
}

// discardLogger writes nothing; tests that need the output build their own.
func discardLogger() *slog.Logger { return slog.New(slog.NewTextHandler(&bytes.Buffer{}, nil)) }

// newWiredService builds the real reminder.Service over the fakes. The database
// timeout is tiny on purpose: if the scan ran under it, a slow send would be cut.
func newWiredService(t *testing.T, send func(ctx context.Context) error, dbTimeout time.Duration) *reminder.Service {
	t.Helper()
	at := time.Date(2026, time.May, 10, 9, 0, 0, 0, time.UTC)
	svc, err := reminder.NewService(&fakeStore{}, fakePorts{send: send}, classifyForWiring, func() time.Time { return at }, dbTimeout)
	if err != nil {
		t.Fatal(err)
	}
	return svc
}

// classifyForWiring maps every error to a transient class; these tests do not
// depend on the SMTP classification (that is covered in reminder_adapter_test.go).
func classifyForWiring(err error) reminder.Outcome { return reminder.Transient }

// TestReminderScanRunsWithoutDBTimeoutOnSends (finding 1, production wiring): the
// real scan runs through the real sweeper. Its send takes longer than the
// database timeout, and must not be cut off. The send's context must carry no
// deadline from the database budget.
func TestReminderScanRunsWithoutDBTimeoutOnSends(t *testing.T) {
	const dbTimeout = 5 * time.Millisecond
	// The only deadline a send may carry is its own per-send budget
	// (reminder.SendBudget, 45s). A deadline near the 5ms database timeout would
	// mean the scan is bounded by the database budget, which is the bug.
	var deadlineTooShort bool
	var sent int
	send := func(ctx context.Context) error {
		if dl, ok := ctx.Deadline(); ok && time.Until(dl) < reminder.SendBudget/2 {
			deadlineTooShort = true
		}
		// Longer than the database timeout, shorter than a real SMTP budget.
		select {
		case <-time.After(40 * time.Millisecond):
		case <-ctx.Done():
			return ctx.Err()
		}
		sent++
		return nil
	}
	svc := newWiredService(t, send, dbTimeout)
	var logs bytes.Buffer
	s := reminderSweeper{scan: svc.Scan, interval: time.Hour, logger: slog.New(slog.NewTextHandler(&logs, nil))}
	s.once(context.Background())
	if deadlineTooShort {
		t.Fatal("a send's deadline was near the database timeout; the scan is bounded by it")
	}
	if sent != 1 {
		t.Fatalf("slow send was cut off or skipped: sent %d, want 1", sent)
	}
}

// TestReminderLogsOnlyWhenThereIsActivity (finding 6): an idle scan writes no
// line; a scan that did any work writes one Info line; a failed scan writes a
// Warn line with a fixed class and no error text.
func TestReminderLogsOnlyWhenThereIsActivity(t *testing.T) {
	t.Run("all zero writes no line", func(t *testing.T) {
		var logs bytes.Buffer
		s := reminderSweeper{
			scan:     func(context.Context) (reminder.Report, error) { return reminder.Report{}, nil },
			interval: time.Hour,
			logger:   slog.New(slog.NewTextHandler(&logs, nil)),
		}
		s.once(context.Background())
		if logs.Len() != 0 {
			t.Fatalf("idle scan wrote a line: %q", logs.String())
		}
	})

	for _, tc := range []struct {
		name string
		rep  reminder.Report
	}{
		{"sent", reminder.Report{Sent: 1, Claimed: 1, RunsClaimed: 1}},
		{"retried", reminder.Report{Retried: 1}},
		{"failed", reminder.Report{Failed: 1}},
		{"pruned", reminder.Report{Pruned: 3}},
		{"errors", reminder.Report{Errors: 1}},
		{"skipped", reminder.Report{Skipped: 2}},
	} {
		tc := tc
		t.Run(tc.name+" writes one info line", func(t *testing.T) {
			var logs bytes.Buffer
			s := reminderSweeper{
				scan:     func(context.Context) (reminder.Report, error) { return tc.rep, nil },
				interval: time.Hour,
				logger:   slog.New(slog.NewTextHandler(&logs, nil)),
			}
			s.once(context.Background())
			lines := strings.Split(strings.TrimSpace(logs.String()), "\n")
			if len(lines) != 1 || !strings.Contains(lines[0], "level=INFO") {
				t.Fatalf("want exactly one INFO line, got %d: %q", len(lines), logs.String())
			}
		})
	}

	t.Run("failed scan logs a warning with a fixed class and no error text", func(t *testing.T) {
		var logs bytes.Buffer
		secret := errors.New("postgres://user:hunter2@db/tendo")
		s := reminderSweeper{
			scan:     func(context.Context) (reminder.Report, error) { return reminder.Report{}, secret },
			interval: time.Hour,
			logger:   slog.New(slog.NewTextHandler(&logs, nil)),
		}
		s.once(context.Background())
		out := logs.String()
		if !strings.Contains(out, "level=WARN") || !strings.Contains(out, "class=unknown") {
			t.Fatalf("failed scan did not log a warning with a fixed class: %q", out)
		}
		if strings.Contains(out, "hunter2") || strings.Contains(out, "postgres://") {
			t.Fatalf("failed scan logged error text: %q", out)
		}
	})
}

var _ = discardLogger
