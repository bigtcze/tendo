package household

import (
	"context"
	"errors"
	"testing"
)

// refusalTx embeds the interface with no value, so any other transaction call
// panics and fails the test: each refusal below must be decided before the
// household or account rows are touched. The grant gate itself answers nil,
// meaning the actor holds the grant, so the refusal under test is the one that
// follows it.
type refusalTx struct {
	InstanceAdminTransaction
}

func (refusalTx) RequireInstanceAdmin(context.Context, string) error {
	return nil
}

// refusalRepo counts the transactions opened, so a test can assert exactly
// which requests reach the database.
type refusalRepo struct {
	opened int
}

func (r *refusalRepo) WithInstanceAdminTransaction(_ context.Context, work func(InstanceAdminTransaction, InstanceAdminEffects) error) error {
	r.opened++
	return work(refusalTx{}, InstanceAdminEffects{})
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

// accountRecordTx is a granted transaction whose GetAccount returns one stored
// membership, so GetAccount reaches the identity join in decorateOne.
type accountRecordTx struct {
	refusalTx
	record AccountRecord
}

func (tx accountRecordTx) GetAccount(context.Context, string, string) (AccountRecord, error) {
	return tx.record, nil
}

type accountRecordRepo struct {
	tx accountRecordTx
}

func (r *accountRecordRepo) WithInstanceAdminTransaction(_ context.Context, work func(InstanceAdminTransaction, InstanceAdminEffects) error) error {
	return work(r.tx, InstanceAdminEffects{})
}

// TestInstanceAdminGetAccountFailsClosedWithoutIdentityFacts: the admin account
// view joins the login and sign-in methods, and refuses to answer with a
// partial or false-valued account when either fact is missing or a lookup is
// not wired. The complete join answers the account.
func TestInstanceAdminGetAccountFailsClosedWithoutIdentityFacts(t *testing.T) {
	record := AccountRecord{UserID: adminCreateAdmin, Role: RoleMember, Version: 3}
	repo := &accountRecordRepo{tx: accountRecordTx{record: record}}
	logins := accountLoginFake{logins: map[string]string{adminCreateAdmin: "alice"}}
	signIn := accountSignInFake{methods: map[string]SignInMethods{adminCreateAdmin: {Password: true}}}
	ctx := context.Background()

	account, err := NewInstanceAdminCenter(repo, logins, signIn, nil).GetAccount(ctx, adminCreateActor, adminCreateHouse, adminCreateAdmin)
	if err != nil || account.Login != "alice" || !account.SignInMethods.Password || account.Version != 3 {
		t.Fatalf("complete join: account=%+v err=%v", account, err)
	}

	for _, tc := range []struct {
		name   string
		logins LoginLookup
		signIn SignInMethodsLookup
	}{
		{"no login lookup wired", nil, signIn},
		{"no sign-in lookup wired", logins, nil},
		{"login missing", accountLoginFake{logins: map[string]string{}}, signIn},
		{"sign-in methods missing", logins, accountSignInFake{methods: map[string]SignInMethods{}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := NewInstanceAdminCenter(repo, tc.logins, tc.signIn, nil).GetAccount(ctx, adminCreateActor, adminCreateHouse, adminCreateAdmin)
			if err == nil {
				t.Fatalf("account=%+v: answered without a complete identity join", got)
			}
			if got != (AdminAccount{}) {
				t.Fatalf("partial account returned with error: %+v", got)
			}
		})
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
