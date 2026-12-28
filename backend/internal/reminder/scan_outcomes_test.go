package reminder

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/schedule"
)

// scriptedStore is a Store double with injectable failures and observations.
// Each write is recorded so a test can assert the persisted job state, not just
// the report counters.
type scriptedStore struct {
	digests      []Digest
	listErr      error
	exhaustedErr error
	runClaimed   bool
	runErr       error
	runUserIDs   []string
	claimOK      bool
	claimAttempt int32
	claimErr     error
	closeErr     error
	doneErr      error
	recordOK     bool
	recordErr    error
	retryErr     error
	failedErr    error
	pruned       int64
	pruneErr     error

	closed  []Digest
	done    []Digest
	failed  []Digest
	retries []time.Time
	sent    [][]Due
	sentOn  []schedule.Date
	pruneAt schedule.Date
}

// newScriptedStore returns a store where every write succeeds, the claim wins
// at attempt 1 and the household run is newly claimed.
func newScriptedStore(digests ...Digest) *scriptedStore {
	return &scriptedStore{digests: digests, runClaimed: true, claimOK: true, claimAttempt: 1, recordOK: true}
}

func (s *scriptedStore) ClaimRunAndInsert(_ context.Context, _ string, _ schedule.Date, _ time.Time, userIDs []string) (bool, error) {
	s.runUserIDs = userIDs
	return s.runClaimed, s.runErr
}
func (s *scriptedStore) ListDueDigests(context.Context, time.Time) ([]Digest, error) {
	return s.digests, s.listErr
}
func (s *scriptedStore) FailExhaustedDigests(context.Context, time.Time) error {
	return s.exhaustedErr
}
func (s *scriptedStore) ClaimDigest(context.Context, Digest, time.Time, time.Time) (int32, bool, error) {
	return s.claimAttempt, s.claimOK, s.claimErr
}
func (s *scriptedStore) CloseStaleDigest(_ context.Context, d Digest) error {
	s.closed = append(s.closed, d)
	return s.closeErr
}
func (s *scriptedStore) MarkDigestDone(_ context.Context, d Digest) error {
	s.done = append(s.done, d)
	return s.doneErr
}
func (s *scriptedStore) RecordSent(_ context.Context, _ Digest, due []Due, sentOn schedule.Date) (bool, error) {
	s.sent = append(s.sent, due)
	s.sentOn = append(s.sentOn, sentOn)
	return s.recordOK, s.recordErr
}
func (s *scriptedStore) MarkDigestRetry(_ context.Context, _ Digest, nextAttemptAt time.Time) (bool, error) {
	s.retries = append(s.retries, nextAttemptAt)
	return true, s.retryErr
}
func (s *scriptedStore) MarkDigestFailed(_ context.Context, d Digest) (bool, error) {
	s.failed = append(s.failed, d)
	return true, s.failedErr
}
func (s *scriptedStore) ListSent(context.Context, string, string) ([]Sent, error) {
	return nil, nil
}
func (s *scriptedStore) DeleteExpiredSent(_ context.Context, cutoff schedule.Date, _ int32) (int64, error) {
	s.pruneAt = cutoff
	return s.pruned, s.pruneErr
}

// scriptedPorts answers the household, membership, recipient and candidate
// reads from fields, and counts sends.
type scriptedPorts struct {
	households    []Household
	householdsErr error
	members       []string
	membersErr    error
	recipient     Recipient
	recipientErr  error
	candidates    []Candidate
	candidatesErr error
	sendErr       error
	sends         int
}

func (p *scriptedPorts) Households(context.Context) ([]Household, error) {
	return p.households, p.householdsErr
}
func (p *scriptedPorts) MemberIDs(context.Context, string) ([]string, error) {
	return p.members, p.membersErr
}
func (p *scriptedPorts) Recipient(context.Context, string, string) (Recipient, error) {
	return p.recipient, p.recipientErr
}
func (p *scriptedPorts) Candidates(context.Context, string, string, schedule.Date, schedule.Date) ([]Candidate, error) {
	return p.candidates, p.candidatesErr
}
func (p *scriptedPorts) Send(context.Context, Digest, Recipient, []Due) error {
	p.sends++
	return p.sendErr
}

// outcomeWorld is one household in Prague, created earlier, with one eligible
// recipient who has one undated item needing attention.
func outcomeWorld(t *testing.T) (*scriptedPorts, Household) {
	t.Helper()
	h := Household{ID: "h1", Name: "Home", Timezone: "Europe/Prague", CreatedAt: time.Date(2026, time.May, 1, 0, 0, 0, 0, time.UTC)}
	return &scriptedPorts{
		households: []Household{h},
		members:    []string{"u1"},
		recipient:  Recipient{Address: "member@example.test", Language: "en", Eligible: true},
		candidates: []Candidate{{ItemID: "i1", SubjectID: "s1", Title: "Boiler service"}},
	}, h
}

func digestOn(t *testing.T, day int) Digest {
	t.Helper()
	d, err := schedule.NewDate(2026, time.May, day)
	if err != nil {
		t.Fatal(err)
	}
	return Digest{HouseholdID: "h1", UserID: "u1", DigestOn: d}
}

// scanAt runs one scan whose clock reads at instant. The store and ports come
// from the caller so each scenario states exactly what fails.
func scanAt(t *testing.T, instant time.Time, store Store, ports Ports, classify Classifier) Report {
	t.Helper()
	svc, err := NewService(store, ports, classify, func() time.Time { return instant }, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	rep, err := svc.Scan(context.Background())
	if err != nil {
		t.Fatalf("scan: %v", err)
	}
	return rep
}

func morningPrague(t *testing.T) time.Time {
	t.Helper()
	return time.Date(2026, time.May, 10, 8, 30, 0, 0, mustLoc(t, "Europe/Prague"))
}

// A failed transient send is retried five minutes later on the same local day,
// and no sent record is written for a message that was not accepted.
func TestScanTransientSendFailureSchedulesRetry(t *testing.T) {
	ports, _ := outcomeWorld(t)
	ports.sendErr = errors.New("smtp: 451 try later")
	store := newScriptedStore(digestOn(t, 10))
	rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
	if rep.Retried != 1 || rep.Failed != 0 || rep.Sent != 0 {
		t.Fatalf("report=%+v, want one retry", rep)
	}
	want := morningPrague(t).UTC().Add(backoffFor(1))
	if len(store.retries) != 1 || !store.retries[0].Equal(want) {
		t.Fatalf("retry times=%v, want [%v]", store.retries, want)
	}
	if len(store.sent) != 0 || len(store.failed) != 0 {
		t.Fatalf("unaccepted message recorded as sent or failed: sent=%d failed=%d", len(store.sent), len(store.failed))
	}
}

func TestScanPermanentSendFailureEndsTheDigest(t *testing.T) {
	ports, _ := outcomeWorld(t)
	ports.sendErr = errors.New("smtp: 550 no such user")
	store := newScriptedStore(digestOn(t, 10))
	rep := scanAt(t, morningPrague(t), store, ports, func(error) Outcome { return Permanent })
	if rep.Failed != 1 || rep.Retried != 0 {
		t.Fatalf("report=%+v, want one failure and no retry", rep)
	}
	if len(store.failed) != 1 || len(store.retries) != 0 {
		t.Fatalf("failed=%d retries=%d, want the digest failed without a retry", len(store.failed), len(store.retries))
	}
}

// A transient failure on the last allowed attempt must end the digest: the
// attempt cap is a hard stop regardless of the error class.
func TestScanTransientFailureOnLastAttemptEndsTheDigest(t *testing.T) {
	ports, _ := outcomeWorld(t)
	ports.sendErr = errors.New("smtp: 421 busy")
	store := newScriptedStore(digestOn(t, 10))
	store.claimAttempt = MaxAttempts
	rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
	if rep.Failed != 1 || rep.Retried != 0 || len(store.retries) != 0 {
		t.Fatalf("report=%+v retries=%d, want the exhausted digest failed", rep, len(store.retries))
	}
}

// Retry backoff must never cross the household's local midnight: a digest
// that would retry after midnight is failed now instead of carrying a reminder
// into the next local day.
func TestScanRetryThatWouldCrossLocalMidnightFailsInstead(t *testing.T) {
	ports, _ := outcomeWorld(t)
	ports.sendErr = errors.New("smtp: 421 busy")
	store := newScriptedStore(digestOn(t, 10))
	store.claimAttempt = 3
	lateNight := time.Date(2026, time.May, 10, 23, 30, 0, 0, mustLoc(t, "Europe/Prague"))
	rep := scanAt(t, lateNight, store, ports, classifyTransient)
	if rep.Failed != 1 || rep.Retried != 0 || len(store.retries) != 0 {
		t.Fatalf("report=%+v retries=%d, want the digest failed at midnight", rep, len(store.retries))
	}
}

// An ineligible recipient (deleted, opted out, no destination, or no longer a
// member) is never sent to; the digest ends done so it is not retried.
func TestScanIneligibleRecipientIsSkippedWithoutSend(t *testing.T) {
	ports, _ := outcomeWorld(t)
	ports.recipient = Recipient{Eligible: false}
	store := newScriptedStore(digestOn(t, 10))
	rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
	if rep.Skipped != 1 || ports.sends != 0 || len(store.done) != 1 {
		t.Fatalf("report=%+v sends=%d done=%d, want skipped, unsent and done", rep, ports.sends, len(store.done))
	}
}

// When nothing is due for the recipient today, the digest ends done without a
// send, so the same day is not picked up again.
func TestScanNothingDueMarksDigestDoneWithoutSend(t *testing.T) {
	ports, _ := outcomeWorld(t)
	ports.candidates = nil
	store := newScriptedStore(digestOn(t, 10))
	rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
	if rep.Skipped != 1 || ports.sends != 0 || len(store.done) != 1 || len(store.sent) != 0 {
		t.Fatalf("report=%+v sends=%d done=%d sent=%d", rep, ports.sends, len(store.done), len(store.sent))
	}
}

// If another scanner owns the digest by the time the accepted send is recorded,
// the record is not counted as sent here.
func TestScanAcceptedSendLostToAnotherAttemptIsSkipped(t *testing.T) {
	ports, _ := outcomeWorld(t)
	store := newScriptedStore(digestOn(t, 10))
	store.recordOK = false
	rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
	if rep.Skipped != 1 || rep.Sent != 0 || rep.Reminders != 0 {
		t.Fatalf("report=%+v, want the superseded send skipped", rep)
	}
	if len(store.sent) != 1 {
		t.Fatalf("accepted message was not written to the sent records: %d", len(store.sent))
	}
}

// Read and write failures are counted and fail only the affected attempt. The
// failed attempt is retried through the normal path, not silently dropped.
func TestScanRecipientReadFailureFailsTheAttempt(t *testing.T) {
	ports, _ := outcomeWorld(t)
	ports.recipientErr = errors.New("read timed out")
	store := newScriptedStore(digestOn(t, 10))
	rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
	if rep.Errors != 1 || rep.Retried != 1 || ports.sends != 0 {
		t.Fatalf("report=%+v sends=%d, want one error, one retry and no send", rep, ports.sends)
	}
}

func TestScanCandidateReadFailureFailsTheAttempt(t *testing.T) {
	ports, _ := outcomeWorld(t)
	ports.candidatesErr = errors.New("read timed out")
	store := newScriptedStore(digestOn(t, 10))
	rep := scanAt(t, morningPrague(t), store, ports, func(error) Outcome { return Permanent })
	if rep.Errors != 1 || rep.Failed != 1 || ports.sends != 0 {
		t.Fatalf("report=%+v sends=%d, want one error and a failed digest with no send", rep, ports.sends)
	}
}

// A claim another scanner already won is left alone: no send, no write.
func TestScanLostClaimLeavesDigestUntouched(t *testing.T) {
	ports, _ := outcomeWorld(t)
	store := newScriptedStore(digestOn(t, 10))
	store.claimOK = false
	rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
	if rep.Claimed != 0 || ports.sends != 0 || len(store.done)+len(store.failed)+len(store.retries) != 0 {
		t.Fatalf("report=%+v sends=%d, want the digest left to its owner", rep, ports.sends)
	}
}

func TestScanClaimDatabaseFailureCountsAndWritesNothing(t *testing.T) {
	ports, _ := outcomeWorld(t)
	store := newScriptedStore(digestOn(t, 10))
	store.claimErr = errors.New("connection reset")
	rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
	if rep.Errors != 1 || rep.Claimed != 0 || ports.sends != 0 {
		t.Fatalf("report=%+v sends=%d", rep, ports.sends)
	}
}

// A digest whose household is no longer in the scan is closed without a send.
func TestScanDigestForVanishedHouseholdIsClosedWithoutSend(t *testing.T) {
	ports, _ := outcomeWorld(t)
	ports.households = nil
	store := newScriptedStore(digestOn(t, 10))
	rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
	if rep.Skipped != 1 || ports.sends != 0 || len(store.closed) != 1 {
		t.Fatalf("report=%+v sends=%d closed=%d", rep, ports.sends, len(store.closed))
	}
}

// A digest left over from an earlier local day is never mailed late.
func TestScanStaleDigestFromEarlierDayIsClosedWithoutSend(t *testing.T) {
	ports, _ := outcomeWorld(t)
	store := newScriptedStore(digestOn(t, 9))
	rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
	if rep.Skipped != 1 || ports.sends != 0 || len(store.closed) != 1 || store.closed[0].DigestOn.Compare(digestOn(t, 9).DigestOn) != 0 {
		t.Fatalf("report=%+v sends=%d closed=%v", rep, ports.sends, store.closed)
	}
}

func TestScanStaleDigestCloseFailureIsCounted(t *testing.T) {
	ports, _ := outcomeWorld(t)
	store := newScriptedStore(digestOn(t, 9))
	store.closeErr = errors.New("write failed")
	rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
	if rep.Errors != 1 || rep.Skipped != 0 {
		t.Fatalf("report=%+v, want the close failure counted", rep)
	}
}

// Failed writes that end an attempt are counted, not reported as success.
func TestScanFailedWritesAreCountedNotReportedAsSuccess(t *testing.T) {
	t.Run("retry write", func(t *testing.T) {
		ports, _ := outcomeWorld(t)
		ports.sendErr = errors.New("smtp: 421 busy")
		store := newScriptedStore(digestOn(t, 10))
		store.retryErr = errors.New("write failed")
		rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
		if rep.Errors != 1 || rep.Retried != 0 {
			t.Fatalf("report=%+v, want the retry write counted as an error", rep)
		}
	})
	t.Run("done write", func(t *testing.T) {
		ports, _ := outcomeWorld(t)
		ports.candidates = nil
		store := newScriptedStore(digestOn(t, 10))
		store.doneErr = errors.New("write failed")
		rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
		if rep.Errors != 1 || rep.Skipped != 1 {
			t.Fatalf("report=%+v, want the done write counted as an error", rep)
		}
	})
	t.Run("sent record write", func(t *testing.T) {
		ports, _ := outcomeWorld(t)
		store := newScriptedStore(digestOn(t, 10))
		store.recordErr = errors.New("write failed")
		rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
		if rep.Errors != 1 || rep.Sent != 0 || rep.Reminders != 0 {
			t.Fatalf("report=%+v, want the sent write counted as an error", rep)
		}
	})
	t.Run("failed write", func(t *testing.T) {
		ports, _ := outcomeWorld(t)
		ports.sendErr = errors.New("smtp: 550 no such user")
		store := newScriptedStore(digestOn(t, 10))
		store.failedErr = errors.New("write failed")
		rep := scanAt(t, morningPrague(t), store, ports, func(error) Outcome { return Permanent })
		if rep.Errors != 1 || rep.Failed != 0 {
			t.Fatalf("report=%+v, want the failed write counted as an error", rep)
		}
	})
}

// A failure to finish exhausted digests is counted, and the send pass still
// runs, so one bad bookkeeping query does not stop unrelated digests.
func TestScanExhaustedDigestFailureDoesNotStopSendPass(t *testing.T) {
	ports, _ := outcomeWorld(t)
	store := newScriptedStore(digestOn(t, 10))
	store.exhaustedErr = errors.New("query failed")
	rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
	if rep.Errors != 1 || rep.Sent != 1 || ports.sends != 1 {
		t.Fatalf("report=%+v sends=%d, want the send pass to continue", rep, ports.sends)
	}
}

// A failed due-list read ends the send pass with one counted error but still
// lets pruning run.
func TestScanDueListFailureCountsAndStillPrunes(t *testing.T) {
	ports, _ := outcomeWorld(t)
	store := newScriptedStore(digestOn(t, 10))
	store.listErr = errors.New("query failed")
	store.pruned = 2
	rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
	if rep.Errors != 1 || rep.Claimed != 0 || ports.sends != 0 || rep.Pruned != 2 {
		t.Fatalf("report=%+v sends=%d, want one error, no send and the prune counted", rep, ports.sends)
	}
}

func TestScanPruneFailureIsCounted(t *testing.T) {
	ports, _ := outcomeWorld(t)
	store := newScriptedStore()
	store.pruneErr = errors.New("query failed")
	rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
	if rep.Errors != 1 || rep.Pruned != 0 {
		t.Fatalf("report=%+v, want the prune failure counted", rep)
	}
}

// Pruning deletes sent records older than the retention window, measured from
// the UTC calendar day.
func TestScanPrunesSentRecordsBeyondRetention(t *testing.T) {
	ports, _ := outcomeWorld(t)
	store := newScriptedStore()
	store.pruned = 7
	rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
	wantCutoff, err := schedule.NewDate(2026, time.April, 10)
	if err != nil {
		t.Fatal(err)
	}
	if rep.Pruned != 7 || store.pruneAt.Compare(wantCutoff) != 0 {
		t.Fatalf("pruned=%d cutoff=%v, want 7 and %v", rep.Pruned, store.pruneAt, wantCutoff)
	}
}

// A household run claimed for the day records one run and names the members
// that were pending at claim time.
func TestScanClaimsHouseholdRunForMembers(t *testing.T) {
	ports, _ := outcomeWorld(t)
	ports.members = []string{"u1", "u2"}
	store := newScriptedStore()
	rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
	if rep.RunsClaimed != 1 || len(store.runUserIDs) != 2 || store.runUserIDs[1] != "u2" {
		t.Fatalf("report=%+v members=%v", rep, store.runUserIDs)
	}
}

func TestScanHouseholdRunFailuresAreCountedAndDoNotClaim(t *testing.T) {
	t.Run("claim failure", func(t *testing.T) {
		ports, _ := outcomeWorld(t)
		store := newScriptedStore()
		store.runErr = errors.New("write failed")
		rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
		if rep.Errors != 1 || rep.RunsClaimed != 0 {
			t.Fatalf("report=%+v", rep)
		}
	})
	t.Run("member read failure", func(t *testing.T) {
		ports, _ := outcomeWorld(t)
		ports.membersErr = errors.New("read failed")
		store := newScriptedStore()
		rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
		if rep.Errors != 1 || rep.RunsClaimed != 0 || store.runUserIDs != nil {
			t.Fatalf("report=%+v members=%v, want no run claimed", rep, store.runUserIDs)
		}
	})
	t.Run("invalid timezone", func(t *testing.T) {
		// The bad zone is counted once by the run pass, and once more by the send
		// pass when a due digest for the same household reaches the zone check.
		// Neither run nor digest is claimed, sent or written.
		for _, tc := range []struct {
			name       string
			digests    []Digest
			wantErrors int
		}{
			{name: "no due digest", wantErrors: 1},
			{name: "due digest for the household", digests: []Digest{digestOn(t, 10)}, wantErrors: 2},
		} {
			t.Run(tc.name, func(t *testing.T) {
				ports, h := outcomeWorld(t)
				h.Timezone = "Mars/Olympus"
				ports.households = []Household{h}
				store := newScriptedStore(tc.digests...)
				rep := scanAt(t, morningPrague(t), store, ports, classifyTransient)
				if rep.Errors != tc.wantErrors || rep.RunsClaimed != 0 || store.runUserIDs != nil {
					t.Fatalf("report=%+v members=%v, want %d errors and the household skipped", rep, store.runUserIDs, tc.wantErrors)
				}
				if rep.Claimed != 0 || ports.sends != 0 || len(store.closed)+len(store.done)+len(store.failed) != 0 {
					t.Fatalf("report=%+v sends=%d closed=%d done=%d failed=%d, want the due digest untouched", rep, ports.sends, len(store.closed), len(store.done), len(store.failed))
				}
			})
		}
	})
}

// At the calendar floor the retention cutoff cannot be computed. The scan
// counts that error and deletes nothing, instead of pruning from a wrapped date.
func TestScanRetentionCutoffBelowCalendarFloorDeletesNothing(t *testing.T) {
	ports, _ := outcomeWorld(t)
	store := newScriptedStore()
	store.pruned = 9
	floor := time.Date(1, time.January, 5, 12, 0, 0, 0, time.UTC)
	rep := scanAt(t, floor, store, ports, classifyTransient)
	if rep.Errors != 1 || rep.Pruned != 0 || store.pruneAt.Valid() {
		t.Fatalf("report=%+v pruneAt=%v, want one error and no delete", rep, store.pruneAt)
	}
}

// A failed household listing ends the scan with the error instead of reporting
// an empty success.
func TestScanHouseholdListingFailureIsReturned(t *testing.T) {
	ports, _ := outcomeWorld(t)
	ports.householdsErr = errors.New("read failed")
	svc, err := NewService(newScriptedStore(), ports, classifyTransient, func() time.Time { return morningPrague(t) }, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Scan(context.Background()); err == nil {
		t.Fatal("listing failure reported as success")
	}
}

// A cancelled scan claims nothing: shutdown must not start new household runs.
func TestScanCancelledBeforeHouseholdsClaimsNothing(t *testing.T) {
	ports, _ := outcomeWorld(t)
	store := newScriptedStore()
	svc, err := NewService(store, ports, classifyTransient, func() time.Time { return morningPrague(t) }, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := svc.Scan(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("error=%v, want context.Canceled", err)
	}
	if store.runUserIDs != nil || ports.sends != 0 {
		t.Fatalf("cancelled scan claimed work: members=%v sends=%d", store.runUserIDs, ports.sends)
	}
}
