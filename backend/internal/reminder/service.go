package reminder

import (
	"context"
	"errors"
	"time"

	"github.com/bigtcze/tendo/backend/internal/schedule"
)

const (
	// RunHour is the household-local hour from which a day's digests are claimed.
	RunHour = 8
	// MaxAttempts bounds the sends of one digest day, including the first.
	MaxAttempts = 5
	// SentRetentionDays is how long a sent record is kept after its last send.
	SentRetentionDays = 30
	// MaxDBCallBudget is the largest per-call database budget the job accepts
	// (configuration rejects a larger TENDO_DB_TIMEOUT, so DBTimeout never exceeds it).
	MaxDBCallBudget = 10 * time.Second
	// SendBudget bounds one send call.
	SendBudget = 45 * time.Second
	// LeaseMargin is the slack added on top of one attempt's worst case.
	LeaseMargin = 30 * time.Second
	// LeaseDuration is how long a claimed send is leased. It covers one whole
	// attempt in the worst case: the send plus five bounded database calls (the
	// claim, the recipient, the candidates, the ListSent read and the RecordSent
	// write), plus a margin, so a second scanner never re-claims a digest that is
	// still being sent.
	LeaseDuration = SendBudget + 5*MaxDBCallBudget + LeaseMargin
	// pruneBatch bounds how many expired sent records one pass deletes.
	pruneBatch int32 = 500
)

// retryBackoff is the wait before the next attempt, indexed by the failed attempt (1-based).
var retryBackoff = []time.Duration{5 * time.Minute, 15 * time.Minute, time.Hour, 3 * time.Hour}

// Household is one household that may have a digest run today.
type Household struct {
	ID        string
	Name      string
	Timezone  string
	CreatedAt time.Time
}

// Digest is one recipient's digest job for one household day.
type Digest struct {
	HouseholdID   string
	HouseholdName string
	UserID        string
	DigestOn      schedule.Date
	Attempt       int32
}

// Recipient is a member's reminder eligibility, read fresh immediately before
// a send. Eligible is false when the account is deleted, opted out, has no
// usable destination, or is no longer a member of the household.
type Recipient struct {
	Address         string
	Language        string
	AdvanceReminder bool
	Eligible        bool
}

// Outcome classifies a failed send. Only the cmd/tendo adapter inspects SMTP
// types; the service sees these two values.
type Outcome int

const (
	// Transient failures are retried with backoff, on the same local day only.
	Transient Outcome = iota
	// Permanent failures end the digest day without a retry.
	Permanent
)

// Classifier maps a send error to its outcome.
type Classifier func(err error) Outcome

// Store is the bookkeeping port. Implementations store identifiers, dates and
// job state only.
type Store interface {
	// ClaimRunAndInsert claims the household's run for runOn and inserts one
	// pending digest per member, in one transaction. A failure leaves no claim
	// behind, so the same day can be retried. It reports false when the run was
	// already claimed.
	ClaimRunAndInsert(ctx context.Context, householdID string, runOn schedule.Date, runAt time.Time, userIDs []string) (bool, error)
	ListDueDigests(ctx context.Context, now time.Time) ([]Digest, error)
	// FailExhaustedDigests ends sends whose last allowed attempt expired unresolved.
	FailExhaustedDigests(ctx context.Context, now time.Time) error
	ClaimDigest(ctx context.Context, d Digest, now, leaseUntil time.Time) (attempt int32, ok bool, err error)
	// CloseStaleDigest ends a digest left over from an earlier local day without a send.
	CloseStaleDigest(ctx context.Context, d Digest) error
	// MarkDigestDone ends a claimed attempt that needs no send (nothing due, or no
	// longer eligible). It is guarded by the attempt number.
	MarkDigestDone(ctx context.Context, d Digest) error
	// RecordSent upserts the sent records for every due reminder and marks the
	// digest done, in one transaction. The records are written even when the
	// attempt guard no longer matches, because the message was already accepted.
	RecordSent(ctx context.Context, d Digest, due []Due, sentOn schedule.Date) (bool, error)
	MarkDigestRetry(ctx context.Context, d Digest, nextAttemptAt time.Time) (bool, error)
	MarkDigestFailed(ctx context.Context, d Digest) (bool, error)
	ListSent(ctx context.Context, householdID, userID string) ([]Sent, error)
	DeleteExpiredSent(ctx context.Context, cutoff schedule.Date, batch int32) (int64, error)
}

// Ports are the read and send dependencies. The reminder module owns no
// content: it asks the owning modules, and rendering goes through the email
// package in the adapter.
type Ports interface {
	Households(ctx context.Context) ([]Household, error)
	MemberIDs(ctx context.Context, householdID string) ([]string, error)
	Recipient(ctx context.Context, householdID, userID string) (Recipient, error)
	Candidates(ctx context.Context, householdID, userID string, today, advanceOn schedule.Date) ([]Candidate, error)
	// Send delivers one digest. A nil error means SMTP accepted the message.
	Send(ctx context.Context, d Digest, recipient Recipient, due []Due) error
}

// Service runs the daily digest job. Concurrent scanners are safe: every state
// change is an atomic, attempt-guarded write.
type Service struct {
	store    Store
	ports    Ports
	classify Classifier
	clock    func() time.Time
	timeout  time.Duration
}

// NewService binds the job to its ports. timeout bounds every database call.
func NewService(store Store, ports Ports, classify Classifier, clock func() time.Time, timeout time.Duration) (*Service, error) {
	if store == nil || ports == nil || classify == nil || clock == nil || timeout <= 0 {
		return nil, errors.New("reminder: incomplete service configuration")
	}
	return &Service{store: store, ports: ports, classify: classify, clock: clock, timeout: timeout}, nil
}

// Report counts one scan for logging. It never carries content.
type Report struct {
	// RunsClaimed counts household runs claimed for a day; Claimed counts digest
	// attempts claimed. They are separate so logs do not mix the two.
	RunsClaimed int
	Claimed     int
	Sent        int
	Reminders   int
	Retried     int
	Failed      int
	Skipped     int
	Pruned      int64
	Errors      int
}

// Scan performs one pass: claim households whose run is due, send the digests
// due now, and prune expired bookkeeping. A failure in one household or
// recipient is counted and does not stop the others.
func (s *Service) Scan(ctx context.Context) (Report, error) {
	var rep Report
	now := s.clock().UTC()
	hctx, cancel := s.bounded(ctx)
	households, err := s.ports.Households(hctx)
	cancel()
	if err != nil {
		return rep, err
	}
	byID := make(map[string]Household, len(households))
	for _, h := range households {
		if ctx.Err() != nil {
			return rep, ctx.Err()
		}
		byID[h.ID] = h
		s.runHousehold(ctx, h, now, &rep)
	}
	s.sendDue(ctx, byID, &rep)
	s.prune(ctx, s.clock().UTC(), &rep)
	return rep, nil
}

// runHousehold claims a household's run for its local day and inserts one
// pending digest per current member. Missed days are never replayed.
func (s *Service) runHousehold(ctx context.Context, h Household, now time.Time, rep *Report) {
	today, due, err := householdRunDue(h, now)
	if err != nil {
		rep.Errors++
		return
	}
	if !due {
		return
	}
	members, err := s.members(ctx, h.ID)
	if err != nil {
		rep.Errors++
		return
	}
	claimed, err := s.claimRunAndInsert(ctx, h.ID, today, now, members)
	if err != nil {
		rep.Errors++
		return
	}
	if claimed {
		rep.RunsClaimed++
	}
}

// householdRunDue reports whether the household's digest for its local day is
// due now: local time has reached RunHour, and the household was created on an
// earlier local day, so a new household never gets an immediate mail.
func householdRunDue(h Household, now time.Time) (schedule.Date, bool, error) {
	today, err := schedule.BusinessDate(now, h.Timezone)
	if err != nil {
		return schedule.Date{}, false, err
	}
	loc, err := time.LoadLocation(h.Timezone)
	if err != nil {
		return schedule.Date{}, false, err
	}
	if now.In(loc).Hour() < RunHour {
		return today, false, nil
	}
	created, err := schedule.BusinessDate(h.CreatedAt, h.Timezone)
	if err != nil {
		return schedule.Date{}, false, err
	}
	return today, created.Before(today), nil
}

// sendDue runs every due digest. Digests from an earlier local day are closed
// without a send, so a late scan never mails stale reminders.
func (s *Service) sendDue(ctx context.Context, byID map[string]Household, rep *Report) {
	ectx, ecancel := s.bounded(ctx)
	err := s.store.FailExhaustedDigests(ectx, s.clock().UTC())
	ecancel()
	if err != nil {
		rep.Errors++
	}
	dctx, cancel := s.bounded(ctx)
	due, err := s.store.ListDueDigests(dctx, s.clock().UTC())
	cancel()
	if err != nil {
		rep.Errors++
		return
	}
	for _, d := range due {
		if ctx.Err() != nil {
			return
		}
		h, ok := byID[d.HouseholdID]
		if !ok {
			s.closeStale(ctx, d, rep)
			continue
		}
		d.HouseholdName = h.Name
		zone := h.Timezone
		// Read the clock per digest: a slow scan must not reuse an instant that
		// is stale by the time this claim runs.
		now := s.clock().UTC()
		today, err := schedule.BusinessDate(now, zone)
		if err != nil {
			rep.Errors++
			continue
		}
		if today.Compare(d.DigestOn) != 0 {
			s.closeStale(ctx, d, rep)
			continue
		}
		s.runDigest(ctx, d, today, zone, now, rep)
	}
}

func (s *Service) closeStale(ctx context.Context, d Digest, rep *Report) {
	cctx, cancel := s.bounded(ctx)
	defer cancel()
	if err := s.store.CloseStaleDigest(cctx, d); err != nil {
		rep.Errors++
		return
	}
	rep.Skipped++
}

// runDigest claims one attempt, rechecks recipient, membership, items and
// prior sends, then sends only what is still due.
func (s *Service) runDigest(ctx context.Context, d Digest, today schedule.Date, zone string, now time.Time, rep *Report) {
	attempt, ok, err := s.claimDigest(ctx, d, now)
	if err != nil {
		rep.Errors++
		return
	}
	if !ok {
		return
	}
	d.Attempt = attempt
	rep.Claimed++

	recipient, err := s.recipient(ctx, d)
	if err != nil {
		rep.Errors++
		s.finishFailure(ctx, d, zone, err, rep)
		return
	}
	if !recipient.Eligible {
		rep.Skipped++
		s.finishNoSend(ctx, d, rep)
		return
	}
	due, err := s.plan(ctx, d, recipient, today)
	if err != nil {
		rep.Errors++
		s.finishFailure(ctx, d, zone, err, rep)
		return
	}
	if len(due) == 0 {
		rep.Skipped++
		s.finishNoSend(ctx, d, rep)
		return
	}
	sctx, cancel := context.WithTimeout(ctx, SendBudget)
	err = s.ports.Send(sctx, d, recipient, due)
	cancel()
	if err != nil {
		s.finishFailure(ctx, d, zone, err, rep)
		return
	}
	s.recordAccepted(ctx, d, due, today, rep)
}

// recordAccepted writes the done state and the sent records in one transaction
// after SMTP accepted the digest. It runs detached from scan cancellation so a
// shutdown cannot drop the record of a message that was already accepted.
func (s *Service) recordAccepted(ctx context.Context, d Digest, due []Due, today schedule.Date, rep *Report) {
	dctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.timeout)
	defer cancel()
	ok, err := s.store.RecordSent(dctx, d, due, today)
	if err != nil {
		rep.Errors++
		return
	}
	if !ok {
		// Another attempt owns the digest now; the send already happened, so
		// this is the documented crash/ambiguity window, not a retry.
		rep.Skipped++
		return
	}
	rep.Sent++
	rep.Reminders += len(due)
}

// finishFailure ends a failed attempt. Permanent errors and exhausted attempts
// end the digest. A transient error is retried only if the retry still falls
// on the same household-local day.
func (s *Service) finishFailure(ctx context.Context, d Digest, zone string, cause error, rep *Report) {
	dctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.timeout)
	defer cancel()
	if s.classify(cause) == Permanent || d.Attempt >= MaxAttempts {
		s.markFailed(dctx, d, rep)
		return
	}
	failedAt := s.clock().UTC()
	next := failedAt.Add(backoffFor(int(d.Attempt)))
	sameDay, err := sameLocalDay(next, failedAt, zone)
	if err != nil || !sameDay {
		s.markFailed(dctx, d, rep)
		return
	}
	if _, err := s.store.MarkDigestRetry(dctx, d, next); err != nil {
		rep.Errors++
		return
	}
	rep.Retried++
}

func (s *Service) finishNoSend(ctx context.Context, d Digest, rep *Report) {
	dctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), s.timeout)
	defer cancel()
	if err := s.store.MarkDigestDone(dctx, d); err != nil {
		rep.Errors++
	}
}

func (s *Service) markFailed(ctx context.Context, d Digest, rep *Report) {
	if _, err := s.store.MarkDigestFailed(ctx, d); err != nil {
		rep.Errors++
		return
	}
	rep.Failed++
}

// prune deletes sent records whose last send is older than the retention window.
func (s *Service) prune(ctx context.Context, now time.Time, rep *Report) {
	cutoff, err := retentionCutoff(now)
	if err != nil {
		rep.Errors++
		return
	}
	bctx, cancel := s.bounded(ctx)
	defer cancel()
	n, err := s.store.DeleteExpiredSent(bctx, cutoff, pruneBatch)
	if err != nil {
		rep.Errors++
		return
	}
	rep.Pruned += n
}

// retentionCutoff is the UTC calendar day SentRetentionDays before now.
func retentionCutoff(now time.Time) (schedule.Date, error) {
	today, err := schedule.BusinessDate(now, "UTC")
	if err != nil {
		return schedule.Date{}, err
	}
	return today.AddDays(-SentRetentionDays)
}

// backoffFor returns the wait after failed attempt n (1-based). Only attempts 1
// to 4 reach it: finishFailure ends the digest at MaxAttempts (5) before it asks
// for a wait, so the index is always inside retryBackoff.
func backoffFor(attempt int) time.Duration {
	return retryBackoff[attempt-1]
}

// sameLocalDay reports whether two instants share a calendar day in the zone.
func sameLocalDay(a, b time.Time, zone string) (bool, error) {
	da, err := schedule.BusinessDate(a, zone)
	if err != nil {
		return false, err
	}
	db, err := schedule.BusinessDate(b, zone)
	if err != nil {
		return false, err
	}
	return da.Compare(db) == 0, nil
}

// plan reads the recipient's candidates and prior sends and applies the rules.
func (s *Service) plan(ctx context.Context, d Digest, recipient Recipient, today schedule.Date) ([]Due, error) {
	advance, err := today.AddDays(AdvanceDays)
	if err != nil {
		return nil, err
	}
	cctx, cancel := s.bounded(ctx)
	candidates, err := s.ports.Candidates(cctx, d.HouseholdID, d.UserID, today, advance)
	cancel()
	if err != nil {
		return nil, err
	}
	sctx, scancel := s.bounded(ctx)
	sent, err := s.store.ListSent(sctx, d.HouseholdID, d.UserID)
	scancel()
	if err != nil {
		return nil, err
	}
	return Plan(today, recipient.AdvanceReminder, candidates, sent)
}

func (s *Service) recipient(ctx context.Context, d Digest) (Recipient, error) {
	rctx, cancel := s.bounded(ctx)
	defer cancel()
	return s.ports.Recipient(rctx, d.HouseholdID, d.UserID)
}

func (s *Service) members(ctx context.Context, householdID string) ([]string, error) {
	mctx, cancel := s.bounded(ctx)
	defer cancel()
	return s.ports.MemberIDs(mctx, householdID)
}

func (s *Service) claimRunAndInsert(ctx context.Context, householdID string, runOn schedule.Date, runAt time.Time, members []string) (bool, error) {
	cctx, cancel := s.bounded(ctx)
	defer cancel()
	return s.store.ClaimRunAndInsert(cctx, householdID, runOn, runAt, members)
}

func (s *Service) claimDigest(ctx context.Context, d Digest, now time.Time) (int32, bool, error) {
	cctx, cancel := s.bounded(ctx)
	defer cancel()
	return s.store.ClaimDigest(cctx, d, now, now.Add(LeaseDuration))
}

// bounded applies the per-call database budget.
func (s *Service) bounded(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(ctx, s.timeout)
}
