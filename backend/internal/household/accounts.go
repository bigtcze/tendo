package household

import (
	"context"
	"encoding/base64"
	"errors"
	"strings"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/ids"
)

const accountRepositoryBudget = 5 * time.Second

var (
	// ErrPreconditionFailed means the supplied membership version is stale.
	ErrPreconditionFailed = errors.New("precondition failed")
	// ErrLastAdmin means the change would leave the household without an admin.
	ErrLastAdmin = errors.New("last admin")
	// ErrDirectAssignmentUnavailable refuses a direct add while open
	// self-registration is enabled (ADR 0029).
	ErrDirectAssignmentUnavailable = errors.New("direct assignment unavailable")
	// ErrRateLimited means the actor spent the direct-add attempt budget.
	ErrRateLimited = errors.New("rate limited")
)

// SignInMethods describes how an account can sign in. It never contains
// credentials.
type SignInMethods struct {
	Password bool
	OIDC     bool
}

// SignInMethodsLookup is an identity-owned batched lookup. A user ID missing
// from the result is an error, never a default of "no methods".
type SignInMethodsLookup interface {
	SignInMethodsByUserIDs(context.Context, []string) (map[string]SignInMethods, error)
}

// PhotoVersionLookup is an identity-owned batched lookup of the profile photo
// revision per account. The household photo reads never touch identity tables
// (the lookup is implemented by identity). A user ID
// missing from the result has no photo, so the response omits photoVersion.
type PhotoVersionLookup interface {
	PhotoRevisionsByUserIDs(context.Context, []string) (map[string]string, error)
}

// PasswordReset is one outstanding admin-issued reset link for an account.
type PasswordReset struct {
	CreatedAt time.Time
	ExpiresAt time.Time
}

// PasswordResetLookup is an identity-owned batched lookup of usable reset
// links. A user ID missing from the result means no outstanding reset, because
// the lookup returns only rows that currently exist and are usable.
type PasswordResetLookup interface {
	PasswordResetsByUserIDs(context.Context, string, []string) (map[string]PasswordReset, error)
}

// AccountRecord is the household-owned part of a member account.
type AccountRecord struct {
	UserID  string
	Role    string
	Version int64
}

// Account adds identity-owned login and sign-in facts to an AccountRecord.
type Account struct {
	UserID        string
	Login         string
	Role          string
	Version       int64
	SignInMethods SignInMethods
	PasswordReset *PasswordReset
	// PhotoVersion is the profile photo revision, empty when there is no photo.
	PhotoVersion string
}

// Actor authorities recorded on membership audit rows. They name the grant the
// actor used, so an instance administrator acting outside their own households
// stays distinguishable from a household admin (ADR 0020).
const (
	AuthorityHouseholdAdmin  = "household_admin"
	AuthorityHouseholdMember = "household_member"
	AuthorityInstanceAdmin   = "instance_admin"
)

// RoleChange is one audited membership role transition.
type RoleChange struct {
	HouseholdID, TargetUserID, ActorUserID, PreviousRole, NewRole, ActorAuthority string
	ChangedAt                                                                     time.Time
}

// RoleChangeTransaction is the transaction-scoped surface a role change needs
// after the household row is locked. Household-admin and instance-admin role
// changes share it through changeRoleLocked.
type RoleChangeTransaction interface {
	GetAccount(context.Context, string, string) (AccountRecord, error)
	UpdateAccountRole(context.Context, string, string, string) (int64, error)
	CountAdmins(context.Context, string) (int, error)
	RecordRoleChange(context.Context, RoleChange) error
}

// AccountTransaction is the transaction-scoped surface for admin account
// reads and writes. It exposes the shared AdminGate so every admin operation
// uses the same lock protocol and keeps its reads inside the same transaction.
type AccountTransaction interface {
	AdminGate
	RoleChangeTransaction
	ListAccounts(context.Context, string, string, int) ([]AccountRecord, string, error)
}

type AccountRepository interface {
	WithAccountTransaction(context.Context, func(AccountTransaction) error) error
}

// DirectAccountLocker resolves a login exactly as sign-in matches it and locks
// the account row in the same statement. Unknown, deleted and
// onboarding-pending accounts are ErrNotFound. Identity-owned.
type DirectAccountLocker interface {
	LockAssignableAccountByLogin(ctx context.Context, login string) (string, error)
}

// DirectAssignmentEffects carries the identity and subject effects of a direct
// add. They run on the same transaction as the membership insert.
type DirectAssignmentEffects struct {
	Login      DirectAccountLocker
	Assignment AssignmentEffects
}

// DirectAssignmentTransaction is the household-admin direct add's transaction
// surface: the admin gate, account reads and the shared assignment core.
type DirectAssignmentTransaction interface {
	AccountTransaction
	AssignmentTransaction
}

type DirectAssignmentRepository interface {
	WithDirectAssignmentTransaction(context.Context, func(DirectAssignmentTransaction, DirectAssignmentEffects) error) error
}

// DirectAssignmentPolicy configures the household-admin direct add (ADR 0029).
type DirectAssignmentPolicy struct {
	Repository DirectAssignmentRepository
	// Admit spends one attempt of the actor's budget and reports whether it may
	// proceed. Every attempt counts, including one that finds no account.
	Admit func(actorID string) bool
	// RegistrationEnabled refuses every direct add while open self-registration
	// is on, because a direct add then targets accounts that registered without
	// any expectation of an administrator (ADR 0029).
	RegistrationEnabled bool
}

// AccountService is the admin-facing application service for household member
// accounts. Sign-in facts stay identity-owned and are injected as lookups.
type AccountService struct {
	repository AccountRepository
	logins     LoginLookup
	signIn     SignInMethodsLookup
	resets     PasswordResetLookup
	photos     PhotoVersionLookup
	clock      func() time.Time
	direct     *DirectAssignmentPolicy
}

// WithPhotoVersions supplies the profile photo source. Without it no account
// carries a photo version, which is the disabled-OIDC answer.
func (s *AccountService) WithPhotoVersions(photos PhotoVersionLookup) *AccountService {
	s.photos = photos
	return s
}

// photoVersions reads the photo revision of the listed accounts. A nil source
// means no photos anywhere. A failed read omits every photo rather than failing
// the response (ADR 0031): a photo is a convenience, so its availability never
// decides whether a list or a membership answer succeeds. Every household caller
// reads through this one helper.
func photoVersions(ctx context.Context, lookup PhotoVersionLookup, ids []string) map[string]string {
	if lookup == nil || len(ids) == 0 {
		return map[string]string{}
	}
	revisions, err := lookup.PhotoRevisionsByUserIDs(ctx, ids)
	if err != nil || revisions == nil {
		return map[string]string{}
	}
	return revisions
}

// WithDirectAssignment enables the household-admin direct add. Without it the
// add fails closed.
func (s *AccountService) WithDirectAssignment(policy DirectAssignmentPolicy) *AccountService {
	s.direct = &policy
	return s
}

func NewAccountService(repository AccountRepository, logins LoginLookup, signIn SignInMethodsLookup, resets PasswordResetLookup, clock func() time.Time) *AccountService {
	if clock == nil {
		clock = time.Now
	}
	return &AccountService{repository: repository, logins: logins, signIn: signIn, clock: clock, resets: resets}
}

func EncodeAccountCursor(id string) string {
	return "a1" + base64.RawURLEncoding.EncodeToString([]byte(id))
}
func DecodeAccountCursor(cursor string) (string, error) {
	if cursor == "" {
		return "", nil
	}
	if len(cursor) < 3 || cursor[:2] != "a1" {
		return "", &ValidationError{"cursor", "invalid_format"}
	}
	b, e := base64.RawURLEncoding.Strict().DecodeString(cursor[2:])
	if e != nil || len(b) != 36 || !ids.IsCanonicalUUID(string(b)) {
		return "", &ValidationError{"cursor", "invalid_format"}
	}
	return string(b), nil
}

// ListAccounts returns every member account of the household for an admin.
func (s *AccountService) ListAccounts(ctx context.Context, actorID, householdID, cursor string, limit int) ([]Account, string, error) {
	bounded, cancel := context.WithTimeout(ctx, accountRepositoryBudget)
	defer cancel()
	decodedCursor, e := DecodeAccountCursor(cursor)
	if e != nil {
		return nil, "", e
	}
	if limit <= 0 {
		limit = 50
	}
	if limit > 100 {
		limit = 100
	}
	var records []AccountRecord
	var next string
	err := s.repository.WithAccountTransaction(bounded, func(tx AccountTransaction) error {
		if e := RequireAdmin(bounded, tx, actorID, householdID); e != nil {
			return e
		}
		var e error
		records, next, e = tx.ListAccounts(bounded, householdID, decodedCursor, limit)
		return e
	})
	if err != nil {
		return nil, "", err
	}
	accounts, e := s.decorate(bounded, householdID, records)
	if e != nil {
		return nil, "", e
	}
	return accounts, next, nil
}

// GetAccount returns one member account for an admin.
func (s *AccountService) GetAccount(ctx context.Context, actorID, householdID, targetUserID string) (Account, error) {
	bounded, cancel := context.WithTimeout(ctx, accountRepositoryBudget)
	defer cancel()
	if !ids.IsCanonicalUUID(targetUserID) {
		return Account{}, ErrNotFound
	}
	var record AccountRecord
	err := s.repository.WithAccountTransaction(bounded, func(tx AccountTransaction) error {
		if e := RequireAdmin(bounded, tx, actorID, householdID); e != nil {
			return e
		}
		var e error
		record, e = tx.GetAccount(bounded, householdID, targetUserID)
		return e
	})
	if err != nil {
		return Account{}, err
	}
	accounts, e := s.decorate(bounded, householdID, []AccountRecord{record})
	if e != nil {
		return Account{}, e
	}
	return accounts[0], nil
}

// ChangeRole changes a member role with optimistic concurrency and an audit
// row. A no-op change returns the current representation without a version bump
// or audit row. Removing the last admin is rejected and rolled back.
func (s *AccountService) ChangeRole(ctx context.Context, actorID, householdID, targetUserID, role string, expectedVersion int64) (Account, error) {
	bounded, cancel := context.WithTimeout(ctx, accountRepositoryBudget)
	defer cancel()
	if role != RoleAdmin && role != RoleMember {
		return Account{}, &ValidationError{Field: "role", Code: "invalid_value"}
	}
	if !ids.IsCanonicalUUID(targetUserID) {
		return Account{}, ErrNotFound
	}
	var record AccountRecord
	err := s.repository.WithAccountTransaction(bounded, func(tx AccountTransaction) error {
		if e := RequireAdmin(bounded, tx, actorID, householdID); e != nil {
			return e
		}
		var e error
		record, e = changeRoleLocked(bounded, tx, householdID, targetUserID, actorID, AuthorityHouseholdAdmin, role, expectedVersion, s.clock)
		return e
	})
	if err != nil {
		return Account{}, err
	}
	accounts, err := s.decorate(bounded, householdID, []AccountRecord{record})
	if err != nil {
		return Account{}, err
	}
	return accounts[0], nil
}

// AddDirectly puts an existing account into the admin's household as a plain
// member, without the account's consent (ADR 0029). Only the current household
// admin may do it; an instance administrator gets no extra authority here.
// created is false when the account is already a member with that role, which
// is an idempotent replay. An existing admin membership is ErrAlreadyMember.
// The role is always member: promotion uses ChangeRole.
func (s *AccountService) AddDirectly(ctx context.Context, actorID, householdID, login string) (Account, bool, error) {
	bounded, cancel := context.WithTimeout(ctx, accountRepositoryBudget)
	defer cancel()
	if s.direct == nil {
		return Account{}, false, ErrDirectAssignmentUnavailable
	}
	var record AccountRecord
	created := false
	err := s.direct.Repository.WithDirectAssignmentTransaction(bounded, func(tx DirectAssignmentTransaction, effects DirectAssignmentEffects) error {
		if e := RequireAdmin(bounded, tx, actorID, householdID); e != nil {
			return e
		}
		if s.direct.RegistrationEnabled {
			return ErrDirectAssignmentUnavailable
		}
		if !ids.IsCanonicalUUID(householdID) {
			return ErrNotFound
		}
		// A login with a NUL byte cannot exist and PostgreSQL rejects it as a
		// parameter (SQLSTATE 22021), so it is an unknown login, not a 503.
		var userID string
		var e error
		if strings.ContainsRune(login, 0) {
			e = ErrNotFound
		} else {
			userID, e = effects.Login.LockAssignableAccountByLogin(bounded, login)
		}
		if errors.Is(e, ErrNotFound) {
			// The attempt is spent before the miss is reported, so probing
			// logins costs budget whether or not the login exists.
			if !s.direct.Admit(actorID) {
				return ErrRateLimited
			}
			return ErrAccountNotFound
		}
		if e != nil {
			return e
		}
		if !s.direct.Admit(actorID) {
			return ErrRateLimited
		}
		record, created, e = assignLocked(bounded, tx, effects.Assignment, assignRequest{
			HouseholdID: householdID, TargetUserID: userID, ActorUserID: actorID,
			Role: RoleMember, Authority: AuthorityHouseholdAdmin, AddedDirectly: true,
		}, s.clock().UTC())
		return e
	})
	if err != nil {
		return Account{}, false, err
	}
	accounts, err := s.decorate(bounded, householdID, []AccountRecord{record})
	if err != nil {
		return Account{}, false, err
	}
	return accounts[0], created, nil
}

// changeRoleLocked performs one role change after the caller locked the
// household row and authorized the actor. The order is shared by every role
// change path and must not be reordered: read the membership, check the
// expected version, short-circuit an unchanged role without a version bump or
// audit row, update, refuse a household left without an admin, then audit.
func changeRoleLocked(ctx context.Context, tx RoleChangeTransaction, householdID, targetUserID, actorID, authority, role string, expectedVersion int64, clock func() time.Time) (AccountRecord, error) {
	current, err := tx.GetAccount(ctx, householdID, targetUserID)
	if err != nil {
		return AccountRecord{}, err
	}
	if current.Version != expectedVersion {
		return AccountRecord{}, ErrPreconditionFailed
	}
	if current.Role == role {
		return current, nil
	}
	version, err := tx.UpdateAccountRole(ctx, householdID, targetUserID, role)
	if err != nil {
		return AccountRecord{}, err
	}
	admins, err := tx.CountAdmins(ctx, householdID)
	if err != nil {
		return AccountRecord{}, err
	}
	if admins == 0 {
		return AccountRecord{}, ErrLastAdmin
	}
	if err = tx.RecordRoleChange(ctx, RoleChange{
		HouseholdID: householdID, TargetUserID: targetUserID, ActorUserID: actorID,
		PreviousRole: current.Role, NewRole: role, ActorAuthority: authority, ChangedAt: clock().UTC(),
	}); err != nil {
		return AccountRecord{}, err
	}
	// current.UserID is the stored spelling; the caller's may differ in case.
	return AccountRecord{UserID: current.UserID, Role: role, Version: version}, nil
}

// decorate joins identity-owned login, sign-in and outstanding-reset facts.
// Missing login or sign-in facts fail closed instead of being reported as
// false. A missing reset entry is not an error: the lookup returns only rows
// that exist, so absence means there is no usable reset.
func (s *AccountService) decorate(ctx context.Context, householdID string, records []AccountRecord) ([]Account, error) {
	if s.logins == nil || s.signIn == nil || s.resets == nil {
		return nil, errors.New("account identity lookup unavailable")
	}
	ids := make([]string, 0, len(records))
	for _, record := range records {
		ids = append(ids, record.UserID)
	}
	logins, err := s.logins.LoginsByUserIDs(ctx, ids)
	if err != nil {
		return nil, err
	}
	methods, err := s.signIn.SignInMethodsByUserIDs(ctx, ids)
	if err != nil {
		return nil, err
	}
	resets, err := s.resets.PasswordResetsByUserIDs(ctx, householdID, ids)
	if err != nil {
		return nil, err
	}
	photos := photoVersions(ctx, s.photos, ids)
	accounts := make([]Account, 0, len(records))
	for _, record := range records {
		login, ok := logins[record.UserID]
		if !ok {
			return nil, errors.New("account login missing")
		}
		method, ok := methods[record.UserID]
		if !ok {
			return nil, errors.New("account sign-in methods missing")
		}
		account := Account{UserID: record.UserID, Login: login, Role: record.Role, Version: record.Version, SignInMethods: method, PhotoVersion: photos[record.UserID]}
		if reset, ok := resets[record.UserID]; ok {
			account.PasswordReset = &reset
		}
		accounts = append(accounts, account)
	}
	return accounts, nil
}
