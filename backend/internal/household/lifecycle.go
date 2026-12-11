package household

import (
	"context"
	"errors"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/ids"
)

const lifecycleBudget = 5 * time.Second

// LifecycleRepository renames and permanently deletes a household (ADR 0025).
// Each write authorizes the actor under the household lock and compares the
// expected version in the same transaction. CountHouseholds is advisory only;
// the deletion re-counts under its own locks.
type LifecycleRepository interface {
	RenameHousehold(ctx context.Context, actorID, householdID, authority, name string, expectedVersion int64) (Household, error)
	DeleteHousehold(ctx context.Context, actorID, householdID, authority string, expectedVersion int64, at time.Time) error
	CountHouseholds(ctx context.Context) (int64, error)
}

// LifecycleService is the one core behind the household-admin and
// instance-admin rename and deletion routes. The authority argument
// (AuthorityHouseholdAdmin or AuthorityInstanceAdmin) is the only difference.
type LifecycleService struct {
	repository LifecycleRepository
	clock      func() time.Time
}

func NewLifecycleService(repository LifecycleRepository, clock func() time.Time) *LifecycleService {
	if clock == nil {
		clock = time.Now
	}
	return &LifecycleService{repository: repository, clock: clock}
}

// Rename changes the household name. The name is validated with the creation
// rules before identifiers are checked, the same order as ChangeRole, so a
// malformed body never reaches persistence. Authority and the version are
// checked by the repository under the lock.
func (s *LifecycleService) Rename(ctx context.Context, actorID, householdID, authority, name string, expectedVersion int64) (Household, error) {
	trimmed, err := validateHouseholdName(name)
	if err != nil {
		return Household{}, err
	}
	if !ids.IsCanonicalUUID(actorID) || !ids.IsCanonicalUUID(householdID) {
		return Household{}, ErrNotFound
	}
	bounded, cancel := context.WithTimeout(ctx, lifecycleBudget)
	defer cancel()
	house, err := s.repository.RenameHousehold(bounded, actorID, householdID, authority, trimmed, expectedVersion)
	if err != nil {
		return Household{}, lifecycleError(err)
	}
	return house, nil
}

// Delete permanently removes the household and its content. The repository
// refuses the last household with ErrLastHousehold and changes nothing.
func (s *LifecycleService) Delete(ctx context.Context, actorID, householdID, authority string, expectedVersion int64) error {
	if !ids.IsCanonicalUUID(actorID) || !ids.IsCanonicalUUID(householdID) {
		return ErrNotFound
	}
	bounded, cancel := context.WithTimeout(ctx, lifecycleBudget)
	defer cancel()
	if err := s.repository.DeleteHousehold(bounded, actorID, householdID, authority, expectedVersion, s.clock().UTC()); err != nil {
		return lifecycleError(err)
	}
	return nil
}

// Deletable reports whether another household exists to remain after a
// deletion. It is a navigation hint for household admins; Delete re-checks it.
func (s *LifecycleService) Deletable(ctx context.Context) (bool, error) {
	bounded, cancel := context.WithTimeout(ctx, lifecycleBudget)
	defer cancel()
	count, err := s.repository.CountHouseholds(bounded)
	if err != nil {
		return false, errUnavailable
	}
	return count > 1, nil
}

// lifecycleError passes the refusals the repository reports through unchanged.
// Any other failure is persistence unavailability and is not exposed.
func lifecycleError(err error) error {
	switch {
	case errors.Is(err, ErrNotFound), errors.Is(err, ErrAdminRequired),
		errors.Is(err, ErrInstanceAdminRequired), errors.Is(err, ErrPreconditionFailed),
		errors.Is(err, ErrLastHousehold):
		return err
	default:
		return errUnavailable
	}
}
