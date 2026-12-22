package postgres

import (
	"context"
	"errors"
	"time"

	"github.com/bigtcze/tendo/backend/internal/item/postgres/dbgen"
	"github.com/jackc/pgx/v5/pgtype"
)

// ReminderCandidate is one item a digest may mention. It holds the identifiers
// and the attention date only, plus the title the digest is allowed to show.
type ReminderCandidate struct {
	ItemID      string
	SubjectID   string
	Title       string
	AttentionOn *time.Time
}

var errReminderItems = errors.New("item persistence failed")

// ListReminderCandidates returns every item that may need a reminder for one
// recipient on one household day, from one statement. The query narrows; the
// reminder planner applies the rules.
func (r *Repository) ListReminderCandidates(ctx context.Context, householdID, recipientID string, today, advanceOn time.Time) ([]ReminderCandidate, error) {
	var hid, rid pgtype.UUID
	if err := hid.Scan(householdID); err != nil {
		return nil, errReminderItems
	}
	if err := rid.Scan(recipientID); err != nil {
		return nil, errReminderItems
	}
	rows, err := r.queries.ListReminderCandidates(ctx, dbgen.ListReminderCandidatesParams{
		HouseholdID: hid,
		Today:       pgtype.Date{Time: today, Valid: true},
		AdvanceOn:   pgtype.Date{Time: advanceOn, Valid: true},
		RecipientID: rid,
	})
	if err != nil {
		return nil, errReminderItems
	}
	out := make([]ReminderCandidate, 0, len(rows))
	for _, row := range rows {
		c := ReminderCandidate{ItemID: row.ID, SubjectID: row.SubjectID, Title: row.Title}
		if row.AttentionOn.Valid {
			d := row.AttentionOn.Time
			c.AttentionOn = &d
		}
		out = append(out, c)
	}
	return out, nil
}
