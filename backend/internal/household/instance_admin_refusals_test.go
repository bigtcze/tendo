package household

import (
	"context"
	"errors"
	"testing"
)

// refusalTx answers the instance-admin grant gate with the configured result.
// It embeds the interface with no value, so any other transaction call panics
// and fails the test: each refusal below must be decided before the household
// or account rows are touched.
type refusalTx struct {
	InstanceAdminTransaction
	gateErr error
}

func (tx refusalTx) RequireInstanceAdmin(context.Context, string) error {
	return tx.gateErr
}

// refusalRepo runs the work against refusalTx and counts the transactions
// opened, so a test can assert exactly which requests reach the database.
type refusalRepo struct {
	gateErr error
	opened  int
}

func (r *refusalRepo) WithInstanceAdminTransaction(_ context.Context, work func(InstanceAdminTransaction, InstanceAdminEffects) error) error {
	r.opened++
	return work(refusalTx{gateErr: r.gateErr}, InstanceAdminEffects{})
}

// TestInstanceAdminCenterRefusesMalformedActorBeforeTheDatabase: a non-canonical
// caller identity is ErrInstanceAdminRequired from the pre-check, and no
// transaction opens.
func TestInstanceAdminCenterRefusesMalformedActorBeforeTheDatabase(t *testing.T) {
	repo := &refusalRepo{}
	center := NewInstanceAdminCenter(repo, nil, nil, nil)
	if err := center.RequireInstanceAdmin(context.Background(), "not-a-uuid"); !errors.Is(err, ErrInstanceAdminRequired) {
		t.Fatalf("pre-check err=%v, want ErrInstanceAdminRequired", err)
	}
	if repo.opened != 0 {
		t.Fatalf("pre-check opened %d transactions for a malformed actor", repo.opened)
	}
}

// TestInstanceAdminCenterGateRefusesEveryWriteWithoutTheGrant: when the
// transaction gate answers that the actor is not an instance administrator,
// every write returns that refusal and changes nothing.
func TestInstanceAdminCenterGateRefusesEveryWriteWithoutTheGrant(t *testing.T) {
	repo := &refusalRepo{gateErr: ErrInstanceAdminRequired}
	center := NewInstanceAdminCenter(repo, nil, nil, nil)
	ctx := context.Background()
	checks := map[string]error{}
	_, err := center.ChangeRole(ctx, adminCreateAdmin, adminCreateHouse, adminCreateActor, RoleMember, 1)
	checks["ChangeRole"] = err
	checks["RemoveAccount"] = center.RemoveAccount(ctx, adminCreateAdmin, adminCreateHouse, adminCreateActor, 1)
	_, _, err = center.AssignAccount(ctx, adminCreateAdmin, adminCreateHouse, adminCreateActor, RoleMember)
	checks["AssignAccount"] = err
	for name, got := range checks {
		if !errors.Is(got, ErrInstanceAdminRequired) {
			t.Errorf("%s without the grant: err=%v, want ErrInstanceAdminRequired", name, got)
		}
	}
}

// TestInstanceAdminCenterRejectsUnknownRoleBeforeTheHousehold: a role other than
// admin or member is a validation on the role field, refused before the
// household row is locked.
func TestInstanceAdminCenterRejectsUnknownRoleBeforeTheHousehold(t *testing.T) {
	repo := &refusalRepo{}
	center := NewInstanceAdminCenter(repo, nil, nil, nil)
	for _, role := range []string{"owner", "", "Admin"} {
		_, err := center.ChangeRole(context.Background(), adminCreateAdmin, adminCreateHouse, adminCreateActor, role, 1)
		var v *ValidationError
		if !errors.As(err, &v) || v.Field != "role" || v.Code != "invalid_value" {
			t.Fatalf("role %q: err=%v, want validation on role", role, err)
		}
	}
}

// TestInstanceAdminCenterMalformedIdentifiersAreNotFound: a non-canonical
// household or account ID is the uniform ErrNotFound, so a probe learns nothing
// from the shape of an ID, and the household row is never locked.
func TestInstanceAdminCenterMalformedIdentifiersAreNotFound(t *testing.T) {
	repo := &refusalRepo{}
	center := NewInstanceAdminCenter(repo, nil, nil, nil)
	ctx := context.Background()
	_, err := center.ChangeRole(ctx, adminCreateAdmin, "h-1", adminCreateActor, RoleMember, 1)
	if !errors.Is(err, ErrNotFound) {
		t.Errorf("ChangeRole bad household: err=%v, want ErrNotFound", err)
	}
	_, err = center.ChangeRole(ctx, adminCreateAdmin, adminCreateHouse, "u-1", RoleMember, 1)
	if !errors.Is(err, ErrNotFound) {
		t.Errorf("ChangeRole bad target: err=%v, want ErrNotFound", err)
	}
	if err := center.RemoveAccount(ctx, adminCreateAdmin, adminCreateHouse, "u-1", 1); !errors.Is(err, ErrNotFound) {
		t.Errorf("RemoveAccount bad target: err=%v, want ErrNotFound", err)
	}
}

// TestRemoveAccountRequiresAFreshVersionBeforeTheHousehold: a removal without a
// positive expected version is a precondition failure, so an unversioned
// request can never remove a membership.
func TestRemoveAccountRequiresAFreshVersionBeforeTheHousehold(t *testing.T) {
	for _, version := range []int64{0, -1} {
		center := NewInstanceAdminCenter(&refusalRepo{}, nil, nil, nil)
		err := center.RemoveAccount(context.Background(), adminCreateAdmin, adminCreateHouse, adminCreateActor, version)
		if !errors.Is(err, ErrPreconditionFailed) {
			t.Fatalf("version %d: err=%v, want ErrPreconditionFailed", version, err)
		}
	}
}
