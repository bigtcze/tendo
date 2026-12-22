// Package postgres stores the reminder job's bookkeeping (#842, ADR 0027). It
// holds identifiers, dates and job state only. No address, title or body.
package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/bigtcze/tendo/backend/internal/reminder"
	"github.com/bigtcze/tendo/backend/internal/reminder/postgres/dbgen"
	"github.com/bigtcze/tendo/backend/internal/schedule"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ErrStore is returned for any persistence failure. Its text is fixed so that
// no database detail reaches logs.
var ErrStore = errors.New("reminder persistence failed")

// Store implements reminder.Store over the runtime-role connection pool.
type Store struct {
	pool *pgxpool.Pool
}

// NewStore binds the store to the pool.
func NewStore(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

func uuid(s string) (pgtype.UUID, error) {
	var u pgtype.UUID
	if err := u.Scan(s); err != nil {
		return pgtype.UUID{}, err
	}
	return u, nil
}

func date(d schedule.Date) pgtype.Date {
	return pgtype.Date{Time: time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, time.UTC), Valid: true}
}

func ts(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }

func scheduleDate(d pgtype.Date) (schedule.Date, error) {
	if !d.Valid {
		return schedule.Date{}, ErrStore
	}
	return schedule.NewDate(d.Time.Year(), d.Time.Month(), d.Time.Day())
}

// ClaimRunAndInsert claims the household's run and inserts its pending digests
// in one transaction. The claim is the atomic upsert, so a concurrent scanner
// that loses it inserts nothing; a failed insert rolls the claim back, so the
// same day is retried by the next scan instead of being lost.
func (s *Store) ClaimRunAndInsert(ctx context.Context, householdID string, runOn schedule.Date, runAt time.Time, userIDs []string) (bool, error) {
	hid, err := uuid(householdID)
	if err != nil {
		return false, ErrStore
	}
	claimed := false
	err = s.inTx(ctx, func(q *dbgen.Queries) error {
		_, err := q.ClaimHouseholdRun(ctx, dbgen.ClaimHouseholdRunParams{HouseholdID: hid, RunOn: date(runOn)})
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return ErrStore
		}
		claimed = true
		for _, id := range userIDs {
			uid, err := uuid(id)
			if err != nil {
				return ErrStore
			}
			if err := q.InsertPendingDigest(ctx, dbgen.InsertPendingDigestParams{
				HouseholdID: hid, UserID: uid, DigestOn: date(runOn), RunAt: ts(runAt),
			}); err != nil {
				return ErrStore
			}
		}
		return nil
	})
	if err != nil {
		return false, err
	}
	return claimed, nil
}

// FailExhaustedDigests ends the sends that used their last attempt without an
// outcome, so they cannot hold a due-list slot forever.
func (s *Store) FailExhaustedDigests(ctx context.Context, now time.Time) (int64, error) {
	n, err := dbgen.New(s.pool).FailExhaustedDigests(ctx, dbgen.FailExhaustedDigestsParams{Now: ts(now), MaxAttempts: reminder.MaxAttempts})
	if err != nil {
		return 0, ErrStore
	}
	return n, nil
}

// ListDueDigests returns digests that may run now. The service filters them to
// today's local day.
func (s *Store) ListDueDigests(ctx context.Context, now time.Time) ([]reminder.Digest, error) {
	rows, err := dbgen.New(s.pool).ListDueDigests(ctx, ts(now))
	if err != nil {
		return nil, ErrStore
	}
	out := make([]reminder.Digest, 0, len(rows))
	for _, r := range rows {
		day, err := scheduleDate(r.DigestOn)
		if err != nil {
			return nil, ErrStore
		}
		out = append(out, reminder.Digest{HouseholdID: r.HouseholdID, UserID: r.UserID, DigestOn: day})
	}
	return out, nil
}

// ClaimDigest takes one attempt. It returns ok=false when another scanner won.
func (s *Store) ClaimDigest(ctx context.Context, d reminder.Digest, now, leaseUntil time.Time) (int, bool, error) {
	hid, uid, err := ids(d)
	if err != nil {
		return 0, false, ErrStore
	}
	attempt, err := dbgen.New(s.pool).ClaimDigest(ctx, dbgen.ClaimDigestParams{
		LeaseUntil: ts(leaseUntil), HouseholdID: hid, UserID: uid, DigestOn: date(d.DigestOn),
		MaxAttempts: reminder.MaxAttempts, Now: ts(now),
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, ErrStore
	}
	return int(attempt), true, nil
}

// CloseStaleDigest ends an earlier day's digest without a send.
func (s *Store) CloseStaleDigest(ctx context.Context, d reminder.Digest) error {
	hid, uid, err := ids(d)
	if err != nil {
		return ErrStore
	}
	_, err = dbgen.New(s.pool).CloseStaleDigest(ctx, dbgen.CloseStaleDigestParams{HouseholdID: hid, UserID: uid, DigestOn: date(d.DigestOn)})
	if err != nil {
		return ErrStore
	}
	return nil
}

// MarkDigestDone ends a claimed attempt that needs no send.
func (s *Store) MarkDigestDone(ctx context.Context, d reminder.Digest) (bool, error) {
	hid, uid, err := ids(d)
	if err != nil {
		return false, ErrStore
	}
	n, err := dbgen.New(s.pool).MarkDigestDone(ctx, dbgen.MarkDigestDoneParams{HouseholdID: hid, UserID: uid, DigestOn: date(d.DigestOn), Attempt: attemptOf(d.Attempt)})
	if err != nil {
		return false, ErrStore
	}
	return n == 1, nil
}

// RecordSent writes the done state and the sent records in one transaction.
// The records are upserted without the attempt guard, so a message already
// accepted is always remembered.
func (s *Store) RecordSent(ctx context.Context, d reminder.Digest, due []reminder.Due, sentOn schedule.Date) (bool, error) {
	hid, uid, err := ids(d)
	if err != nil {
		return false, ErrStore
	}
	rows, err := sentRows(due)
	if err != nil {
		return false, ErrStore
	}
	marked := false
	err = s.inTx(ctx, func(q *dbgen.Queries) error {
		n, err := q.MarkDigestDone(ctx, dbgen.MarkDigestDoneParams{HouseholdID: hid, UserID: uid, DigestOn: date(d.DigestOn), Attempt: attemptOf(d.Attempt)})
		if err != nil {
			return ErrStore
		}
		marked = n == 1
		// One statement for every due reminder, so the write costs one round trip
		// however many items the household has.
		if len(due) == 0 {
			return nil
		}
		if _, err := q.UpsertSentReminders(ctx, dbgen.UpsertSentRemindersParams{
			HouseholdID: hid, UserID: uid, LastSentOn: date(sentOn), Rows: rows,
		}); err != nil {
			return ErrStore
		}
		return nil
	})
	return marked, err
}

// sentRow is one reminder_sent key as the set-based statement reads it. A nil
// cycle is encoded as JSON null, which the statement turns into SQL NULL.
type sentRow struct {
	ItemID  string  `json:"item_id"`
	Kind    string  `json:"kind"`
	CycleOn *string `json:"cycle_on"`
}

// sentRows encodes the due reminders as one JSON array. The statement inserts
// one row per array element, and ON CONFLICT cannot update the same key twice in
// one statement, so a repeated key is skipped here: the first one wins. The
// write runs after SMTP accepted the digest, so it must never fail on a repeat,
// because a failure there would lose the records and resend the digest. The
// repeat carries the same values, since both come from one Plan. Plan emits at
// most one Due per (item, kind, cycle) today, so the skip is a guard, not a
// normal path.
func sentRows(due []reminder.Due) ([]byte, error) {
	rows := make([]sentRow, 0, len(due))
	seen := make(map[string]bool, len(due))
	for _, item := range due {
		key := item.Candidate.ItemID + "|" + string(item.Kind) + "|"
		if item.CycleOn != nil {
			key += item.CycleOn.String()
		}
		if seen[key] {
			continue
		}
		seen[key] = true
		row := sentRow{ItemID: item.Candidate.ItemID, Kind: string(item.Kind)}
		if item.CycleOn != nil {
			c := item.CycleOn.String()
			row.CycleOn = &c
		}
		rows = append(rows, row)
	}
	return json.Marshal(rows)
}

// MarkDigestRetry schedules the next attempt. The attempt guard keeps a stale
// worker from overwriting a newer attempt.
func (s *Store) MarkDigestRetry(ctx context.Context, d reminder.Digest, next time.Time) (bool, error) {
	hid, uid, err := ids(d)
	if err != nil {
		return false, ErrStore
	}
	n, err := dbgen.New(s.pool).MarkDigestRetry(ctx, dbgen.MarkDigestRetryParams{
		NextAttemptAt: ts(next), HouseholdID: hid, UserID: uid, DigestOn: date(d.DigestOn), Attempt: attemptOf(d.Attempt),
	})
	if err != nil {
		return false, ErrStore
	}
	return n == 1, nil
}

// MarkDigestFailed ends a digest day with no further attempt.
func (s *Store) MarkDigestFailed(ctx context.Context, d reminder.Digest) (bool, error) {
	hid, uid, err := ids(d)
	if err != nil {
		return false, ErrStore
	}
	n, err := dbgen.New(s.pool).MarkDigestFailed(ctx, dbgen.MarkDigestFailedParams{HouseholdID: hid, UserID: uid, DigestOn: date(d.DigestOn), Attempt: attemptOf(d.Attempt)})
	if err != nil {
		return false, ErrStore
	}
	return n == 1, nil
}

// ListSent returns the recipient's sent records for planning.
func (s *Store) ListSent(ctx context.Context, householdID, userID string) ([]reminder.Sent, error) {
	hid, uid, err := idPair(householdID, userID)
	if err != nil {
		return nil, ErrStore
	}
	rows, err := dbgen.New(s.pool).ListSentForRecipient(ctx, dbgen.ListSentForRecipientParams{HouseholdID: hid, UserID: uid})
	if err != nil {
		return nil, ErrStore
	}
	out := make([]reminder.Sent, 0, len(rows))
	for _, r := range rows {
		last, err := scheduleDate(r.LastSentOn)
		if err != nil {
			return nil, ErrStore
		}
		var cycle *schedule.Date
		if r.CycleOn.Valid {
			c, err := scheduleDate(r.CycleOn)
			if err != nil {
				return nil, ErrStore
			}
			cycle = &c
		}
		out = append(out, reminder.Sent{ItemID: r.ItemID, Kind: reminder.Kind(r.Kind), CycleOn: cycle, LastSentOn: last})
	}
	return out, nil
}

// DeleteExpiredSent deletes at most batch records whose last send is before cutoff.
func (s *Store) DeleteExpiredSent(ctx context.Context, cutoff schedule.Date, batch int) (int64, error) {
	n, err := dbgen.New(s.pool).DeleteExpiredSent(ctx, dbgen.DeleteExpiredSentParams{Cutoff: date(cutoff), Batch: batchOf(batch)})
	if err != nil {
		return 0, ErrStore
	}
	return n, nil
}

func (s *Store) inTx(ctx context.Context, work func(*dbgen.Queries) error) error {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return ErrStore
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := work(dbgen.New(tx)); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return ErrStore
	}
	return nil
}

// batchOf bounds a retention batch to a positive int32.
func batchOf(n int) int32 {
	if n < 1 {
		return 1
	}
	if n > 10000 {
		return 10000
	}
	return int32(n)
}

// attemptOf converts an attempt number to the column type. Attempts are bounded
// by reminder.MaxAttempts, so the clamp never changes a real value; it exists to
// keep the conversion checked.
func attemptOf(n int) int32 {
	if n < 0 {
		return 0
	}
	if n > reminder.MaxAttempts {
		return reminder.MaxAttempts + 1
	}
	return int32(n)
}

func ids(d reminder.Digest) (pgtype.UUID, pgtype.UUID, error) {
	return idPair(d.HouseholdID, d.UserID)
}

func idPair(householdID, userID string) (pgtype.UUID, pgtype.UUID, error) {
	hid, err := uuid(householdID)
	if err != nil {
		return pgtype.UUID{}, pgtype.UUID{}, err
	}
	uid, err := uuid(userID)
	if err != nil {
		return pgtype.UUID{}, pgtype.UUID{}, err
	}
	return hid, uid, nil
}
