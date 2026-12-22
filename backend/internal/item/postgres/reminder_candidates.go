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

// reminderPageSize bounds one candidate page. The loop continues until a page is
// short, so no item is skipped however many the household has.
const reminderPageSize = 500

// ListReminderCandidates returns every item that may need a reminder for one
// recipient on one household day. It reads keyset pages of reminderPageSize, so
// a household with more items than one page is still fully considered each day.
// The query narrows; the reminder planner applies the rules.
func (r *Repository) ListReminderCandidates(ctx context.Context, householdID, recipientID string, today, advanceOn time.Time) ([]ReminderCandidate, error) {
	var hid, rid pgtype.UUID
	if err := hid.Scan(householdID); err != nil {
		return nil, errReminderItems
	}
	if err := rid.Scan(recipientID); err != nil {
		return nil, errReminderItems
	}
	var out []ReminderCandidate
	var cursor *ReminderCandidate
	for {
		params := dbgen.ListReminderCandidatesPageParams{
			HouseholdID: hid,
			Today:       pgtype.Date{Time: today, Valid: true},
			AdvanceOn:   pgtype.Date{Time: advanceOn, Valid: true},
			RecipientID: rid,
			PageSize:    reminderPageSize,
		}
		if cursor != nil {
			var afterID pgtype.UUID
			if err := afterID.Scan(cursor.ItemID); err != nil {
				return nil, errReminderItems
			}
			params.AfterSet = true
			params.AfterID = afterID
			if cursor.AttentionOn != nil {
				params.AfterHasDate = true
				params.AfterAttentionOn = pgtype.Date{Time: *cursor.AttentionOn, Valid: true}
			}
		}
		rows, err := r.queries.ListReminderCandidatesPage(ctx, params)
		if err != nil {
			return nil, errReminderItems
		}
		for _, row := range rows {
			c := ReminderCandidate{ItemID: row.ID, SubjectID: row.SubjectID, Title: row.Title}
			if row.AttentionOn.Valid {
				d := row.AttentionOn.Time
				c.AttentionOn = &d
			}
			out = append(out, c)
		}
		if len(rows) < reminderPageSize {
			return out, nil
		}
		last := out[len(out)-1]
		cursor = &last
	}
}
