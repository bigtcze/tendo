package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/bigtcze/tendo/backend/internal/household/postgres/dbgen"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
)

// HouseholdLifecycleRepository renames and permanently deletes households. The
// runtime role cannot delete a household directly (migration 033); deletion
// goes through public.delete_household (migration 034), which takes the same
// locks as the rename in the order ADR 0019 requires.
type HouseholdLifecycleRepository struct {
	pool accountPool
}

func NewHouseholdLifecycleRepository(pool accountPool) *HouseholdLifecycleRepository {
	return &HouseholdLifecycleRepository{pool: pool}
}

// UpdateHousehold authorizes the actor under the household row lock, compares
// the expected version and writes the supplied name and timezone in one update.
// Validation is the service's job. The membership and every other row are left
// alone.
func (r *HouseholdLifecycleRepository) UpdateHousehold(ctx context.Context, actorID, householdID, authority string, change household.HouseholdChange, expectedVersion int64) (household.Household, error) {
	house, err := scanUUID(householdID)
	if err != nil {
		return household.Household{}, household.ErrNotFound
	}
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return household.Household{}, errors.New("household persistence failed")
	}
	defer func() {
		rollbackCtx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_ = tx.Rollback(rollbackCtx)
	}()
	if err = requireLifecycleAuthority(ctx, tx, actorID, householdID, authority); err != nil {
		return household.Household{}, err
	}
	q := dbgen.New(tx)
	currentVersion, err := q.LockHouseholdForNameChange(ctx, house)
	if errors.Is(err, pgx.ErrNoRows) {
		return household.Household{}, household.ErrNotFound
	}
	if err != nil {
		return household.Household{}, errors.New("household persistence failed")
	}
	if currentVersion != expectedVersion {
		return household.Household{}, household.ErrPreconditionFailed
	}
	row, err := q.UpdateHousehold(ctx, dbgen.UpdateHouseholdParams{ID: house, Name: optionalText(change.Name), Timezone: optionalText(change.Timezone)})
	if err != nil {
		return household.Household{}, errors.New("household persistence failed")
	}
	if err = tx.Commit(ctx); err != nil {
		return household.Household{}, errors.New("household persistence failed")
	}
	return household.Household{ID: row.ID, Name: row.Name, Timezone: row.Timezone, CreatedAt: row.CreatedAt.Time.UTC(), Version: row.Version, AdminCount: row.AdminCount}, nil
}

// optionalText maps an omitted field to SQL NULL, which the update keeps.
func optionalText(value *string) pgtype.Text {
	if value == nil {
		return pgtype.Text{}
	}
	return pgtype.Text{String: *value, Valid: true}
}

// DeleteHousehold calls the migration 034 function. Its SQLSTATEs are the only
// refusal vocabulary, so every refusal maps to one household error.
func (r *HouseholdLifecycleRepository) DeleteHousehold(ctx context.Context, actorID, householdID, authority string, expectedVersion int64, at time.Time) error {
	house, err := scanUUID(householdID)
	if err != nil {
		return household.ErrNotFound
	}
	actor, err := scanUUID(actorID)
	if err != nil {
		return household.ErrNotFound
	}
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return errors.New("household persistence failed")
	}
	defer func() {
		rollbackCtx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_ = tx.Rollback(rollbackCtx)
	}()
	err = dbgen.New(tx).DeleteHouseholdPermanently(ctx, dbgen.DeleteHouseholdPermanentlyParams{
		HouseholdID: house, ActorID: actor, Authority: authority,
		ExpectedVersion: expectedVersion,
		DeletedAt:       pgtype.Timestamptz{Time: at, Valid: true},
	})
	if err != nil {
		return mapDeleteHouseholdError(err, authority)
	}
	if err = tx.Commit(ctx); err != nil {
		return errors.New("household persistence failed")
	}
	return nil
}

// CountHouseholds reports how many households exist. The service uses it only
// for the advisory deletable capability; the function re-counts under locks.
func (r *HouseholdLifecycleRepository) CountHouseholds(ctx context.Context) (int64, error) {
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
	if err != nil {
		return 0, errors.New("household persistence failed")
	}
	defer func() {
		rollbackCtx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_ = tx.Rollback(rollbackCtx)
	}()
	count, err := dbgen.New(tx).CountHouseholds(ctx)
	if err != nil {
		return 0, errors.New("household persistence failed")
	}
	return count, nil
}

// requireLifecycleAuthority checks the caller's standing. A household admin is
// gated through the shared admin lock protocol (household.RequireAdmin), which
// takes the household row lock only through the caller's membership. An
// instance administrator is gated by the live grant after the installation
// share lock, as every instance-admin command is.
func requireLifecycleAuthority(ctx context.Context, tx pgx.Tx, actorID, householdID, authority string) error {
	switch authority {
	case household.AuthorityHouseholdAdmin:
		return household.RequireAdmin(ctx, &accountTx{q: dbgen.New(tx)}, actorID, householdID)
	case household.AuthorityInstanceAdmin:
		return (&instanceAdminTx{q: dbgen.New(tx)}).RequireInstanceAdmin(ctx, actorID)
	default:
		return household.ErrAdminRequired
	}
}

// mapDeleteHouseholdError maps the SQLSTATEs raised by public.delete_household.
// Each refusal is raised before any write, so nothing is left behind.
func mapDeleteHouseholdError(err error, authority string) error {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		return errors.New("household persistence failed")
	}
	switch pgErr.Code {
	case "TD404":
		return household.ErrNotFound
	case "TD403":
		if authority == household.AuthorityInstanceAdmin {
			return household.ErrInstanceAdminRequired
		}
		return household.ErrAdminRequired
	case "TD412":
		return household.ErrPreconditionFailed
	case "TD409":
		return household.ErrLastHousehold
	default:
		return fmt.Errorf("household persistence failed (SQLSTATE %s): %w", pgErr.Code, pgErr)
	}
}
