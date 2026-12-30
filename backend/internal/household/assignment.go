package household

import (
	"context"
	"errors"
	"time"
)

// The assignment core is shared by the instance-admin route and the
// household-admin direct add (ADR 0029). It lives in its own file so each
// caller reads the same code.

// MemberAssignment is one audited assignment of an existing account into a
// household, by an instance administrator or a household administrator.
type MemberAssignment struct {
	HouseholdID, TargetUserID, ActorUserID, Role, ActorAuthority string
	AssignedAt                                                   time.Time
}

// AssignableAccountLocker locks the target account row FOR NO KEY UPDATE and
// returns its login (ErrNotFound when the account does not exist). It is owned
// by the identity module and uses the same lock as invitation acceptance, so
// an assignment and an acceptance for the same account serialize.
type AssignableAccountLocker interface {
	LockAssignableAccount(ctx context.Context, userID string) (string, error)
}

// AssignmentDefaultSetter points the account default at the household only
// when the account has no default yet. Neither an instance administrator's nor
// a household administrator's assignment moves an existing navigation hint.
// Owned by the identity module.
type AssignmentDefaultSetter interface {
	SetDefaultHouseholdIfUnset(ctx context.Context, userID, householdID string) error
}

// AssignmentPersonProvisioner provisions the canonical member person of the
// assigned account. Owned by the subject module.
type AssignmentPersonProvisioner interface {
	EnsureMemberPerson(ctx context.Context, householdID, userID, name string) error
}

// AssignmentTransaction is the household-owned surface of an assignment after
// the household row is locked. Both the instance-admin and the household-admin
// paths write through the same implementation.
type AssignmentTransaction interface {
	GetAccount(context.Context, string, string) (AccountRecord, error)
	CountAdmins(context.Context, string) (int, error)
	// InsertMembership inserts the membership and returns its version. A
	// concurrent duplicate surfaces as ErrAlreadyMember. addedDirectly is the
	// ADR 0029 consent mark and is written explicitly on every insert.
	InsertMembership(ctx context.Context, householdID, userID, role string, addedDirectly bool) (int64, error)
	RecordMemberAssignment(ctx context.Context, assignment MemberAssignment) error
}

// AssignmentEffects groups the transaction-scoped effects of an assignment on
// tables other modules own. Like MemberRemovalEffects, every implementation
// writes through the same transaction as the membership insert.
type AssignmentEffects struct {
	Accounts AssignableAccountLocker
	Defaults AssignmentDefaultSetter
	Persons  AssignmentPersonProvisioner
}

// assignRequest describes one assignment on a locked household. Authority names
// the grant the actor used for the audit row. AddedDirectly marks a membership
// the target did not ask for (ADR 0029); only the household-admin path sets it.
type assignRequest struct {
	HouseholdID, TargetUserID, ActorUserID, Role string
	Authority                                    string
	AddedDirectly                                bool
}

// assignLocked runs after the household row is locked. Order (ADR 0020):
//  1. lock the account row FOR NO KEY UPDATE (as invitation acceptance does),
//     so a concurrent acceptance or removal of the same account serializes;
//  2. read the existing membership: same role is an idempotent replay,
//     another role is ErrAlreadyMember;
//  3. refuse a plain-member assignment into a household without an admin;
//  4. insert the membership, provision the member person, set the account
//     default only when it has none, and write the audit row.
//
// Callers own the authority check and the household lock. The instance-admin
// path and the household-admin direct path share this core unchanged.
func assignLocked(ctx context.Context, tx AssignmentTransaction, effects AssignmentEffects, req assignRequest, now time.Time) (AccountRecord, bool, error) {
	if effects.Accounts == nil || effects.Defaults == nil || effects.Persons == nil {
		return AccountRecord{}, false, errors.New("assignment effects unavailable")
	}
	householdID, targetUserID, role := req.HouseholdID, req.TargetUserID, req.Role
	login, err := effects.Accounts.LockAssignableAccount(ctx, targetUserID)
	if err != nil {
		return AccountRecord{}, false, err
	}
	existing, err := tx.GetAccount(ctx, householdID, targetUserID)
	if err == nil {
		if existing.Role == role {
			return existing, false, nil
		}
		return AccountRecord{}, false, ErrAlreadyMember
	}
	if !errors.Is(err, ErrNotFound) {
		return AccountRecord{}, false, err
	}
	if role == RoleMember {
		admins, err := tx.CountAdmins(ctx, householdID)
		if err != nil {
			return AccountRecord{}, false, err
		}
		if admins == 0 {
			return AccountRecord{}, false, ErrHouseholdRequiresAdmin
		}
	}
	version, err := tx.InsertMembership(ctx, householdID, targetUserID, role, req.AddedDirectly)
	if err != nil {
		return AccountRecord{}, false, err
	}
	if err := effects.Persons.EnsureMemberPerson(ctx, householdID, targetUserID, login); err != nil {
		return AccountRecord{}, false, err
	}
	if err := effects.Defaults.SetDefaultHouseholdIfUnset(ctx, targetUserID, householdID); err != nil {
		return AccountRecord{}, false, err
	}
	if err := tx.RecordMemberAssignment(ctx, MemberAssignment{
		HouseholdID: householdID, TargetUserID: targetUserID, ActorUserID: req.ActorUserID,
		Role: role, ActorAuthority: req.Authority, AssignedAt: now,
	}); err != nil {
		return AccountRecord{}, false, err
	}
	return AccountRecord{UserID: targetUserID, Role: role, Version: version}, true, nil
}
