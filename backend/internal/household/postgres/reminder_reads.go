package postgres

import (
	"context"
	"errors"
	"time"

	"github.com/bigtcze/tendo/backend/internal/household/postgres/dbgen"
	"github.com/jackc/pgx/v5/pgtype"
)

// ReminderHousehold is the household fact the reminder schedule needs. It holds
// no membership and no content.
type ReminderHousehold struct {
	ID        string
	Name      string
	Timezone  string
	CreatedAt time.Time
}

var errReminderPersistence = errors.New("household persistence failed")

// ListReminderHouseholds returns every household with its business timezone and
// creation time. Only the reminder job reads it.
func (r *Repository) ListReminderHouseholds(ctx context.Context) ([]ReminderHousehold, error) {
	rows, err := r.queries.ListAllHouseholdsForReminders(ctx)
	if err != nil {
		return nil, errReminderPersistence
	}
	out := make([]ReminderHousehold, 0, len(rows))
	for _, row := range rows {
		out = append(out, ReminderHousehold{ID: row.ID, Name: row.Name, Timezone: row.Timezone, CreatedAt: row.CreatedAt.Time})
	}
	return out, nil
}

// ListCurrentMemberIDs returns the current member user ids of one household.
func (r *Repository) ListCurrentMemberIDs(ctx context.Context, householdID string) ([]string, error) {
	var hid pgtype.UUID
	if err := hid.Scan(householdID); err != nil {
		return nil, errReminderPersistence
	}
	ids, err := r.queries.ListCurrentMemberUserIDs(ctx, hid)
	if err != nil {
		return nil, errReminderPersistence
	}
	return ids, nil
}

// IsCurrentMember reports whether the user is a current member of the household.
func (r *Repository) IsCurrentMember(ctx context.Context, householdID, userID string) (bool, error) {
	var hid, uid pgtype.UUID
	if err := hid.Scan(householdID); err != nil {
		return false, nil
	}
	if err := uid.Scan(userID); err != nil {
		return false, nil
	}
	ok, err := r.queries.MembershipExists(ctx, dbgen.MembershipExistsParams{HouseholdID: hid, UserID: uid})
	if err != nil {
		return false, errReminderPersistence
	}
	return ok, nil
}
