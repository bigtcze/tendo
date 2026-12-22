package postgres

import (
	"context"
	"errors"

	"github.com/bigtcze/tendo/backend/internal/subject/postgres/dbgen"
	"github.com/jackc/pgx/v5/pgtype"
)

// SubjectNames returns the display names of the given subjects within one
// household, keyed by subject id. A subject from another household is never
// returned. Used by the reminder digest only; the subject is never a recipient.
func (r *Repository) SubjectNames(ctx context.Context, householdID string, subjectIDs []string) (map[string]string, error) {
	hid, ok := parseUUID(householdID)
	if !ok {
		return map[string]string{}, nil
	}
	ids := make([]pgtype.UUID, 0, len(subjectIDs))
	for _, id := range subjectIDs {
		u, ok := parseUUID(id)
		if !ok {
			continue
		}
		ids = append(ids, u)
	}
	if len(ids) == 0 {
		return map[string]string{}, nil
	}
	rows, err := r.queries.ListSubjectNamesByIDs(ctx, dbgen.ListSubjectNamesByIDsParams{HouseholdID: hid, Ids: ids})
	if err != nil {
		return nil, errors.New("subject persistence failed")
	}
	out := make(map[string]string, len(rows))
	for _, row := range rows {
		out[row.ID] = row.Name
	}
	return out, nil
}
