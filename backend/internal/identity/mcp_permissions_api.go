package identity

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/bigtcze/tendo/backend/internal/platform/ids"
)

// #942 slice 2: the household and personal permission API (ADR 0023). Each
// permission (read, change) is a value per level. The rule is decide in
// mcp_policy.go; these views report its inputs and its result, and the writes
// run in the ADR 0023 lock order.

// ErrHouseholdAdminRequired is a household member who is not an administrator.
var ErrHouseholdAdminRequired = errors.New("household admin required")

// MCPPermissionChange is a full replacement of the read and change values.
type MCPPermissionChange struct {
	Read  MCPPermissionValue
	Write MCPPermissionValue
}

// MCPHouseholdPermission is one permission of a household. Value is the
// household's own value. Instance is the installation default the household
// inherits, and Effective is Value when explicit, else Instance. The personal
// choice is never included.
type MCPHouseholdPermission struct {
	Value     MCPPermissionValue
	Instance  MCPPermissionValue
	Effective MCPPermissionValue
}

// MCPHouseholdPermissions is a household's read and change values at its version.
type MCPHouseholdPermissions struct {
	Read    MCPHouseholdPermission
	Write   MCPHouseholdPermission
	Version int64
}

// MCPPersonalPermission is one permission for the signed-in person in the
// selected household. Personal is the person's value across all households;
// Household is the selected household's value, inherit when none is selected.
// Instance is the account's instance default and Source names the level that
// decides Effective.
type MCPPersonalPermission struct {
	Personal  MCPPermissionValue
	Household MCPPermissionValue
	Instance  MCPPermissionValue
	Effective MCPPermissionValue
	Source    string
}

// MCPPersonalPermissions is the person's read and change values for one
// household. Available reports TENDO_MCP_ENABLED and the installation switch,
// apart from the values. HouseholdID is empty when none was selected.
type MCPPersonalPermissions struct {
	Available   bool
	HouseholdID string
	Read        MCPPersonalPermission
	Write       MCPPersonalPermission
	Version     int64
}

// HouseholdPermissions reads one household's values for any member. A
// non-member, unknown or malformed household is ErrNotFound. The instance value
// is the installation default, since a household is not one account.
func (s *MCPPolicyService) HouseholdPermissions(ctx context.Context, userID, householdID string) (MCPHouseholdPermissions, error) {
	var out MCPHouseholdPermissions
	err := s.repository.WithMCPPolicyTransaction(ctx, func(tx MCPPolicyTransaction) error {
		if err := requireMembership(ctx, tx, userID, householdID); err != nil {
			return err
		}
		row, err := tx.ReadHouseholdPolicy(ctx, householdID)
		if err != nil {
			return err
		}
		installation, err := tx.ReadInstallationPolicy(ctx)
		if err != nil {
			return err
		}
		out = householdView(row, installation)
		return nil
	})
	return out, err
}

// UpdateHouseholdPermissions replaces a household's values. Only a live household
// admin may write: the admin check runs inside the transaction under the
// household lock (household.RequireAdmin, ADR 0019).
func (s *MCPPolicyService) UpdateHouseholdPermissions(ctx context.Context, actorID, householdID string, change MCPPermissionChange, expected int64) (MCPHouseholdPermissions, error) {
	if err := validPermissionChange(change); err != nil {
		return MCPHouseholdPermissions{}, err
	}
	now := s.now()
	var out MCPHouseholdPermissions
	err := s.repository.WithMCPPolicyTransaction(ctx, func(tx MCPPolicyTransaction) error {
		if err := household.RequireAdmin(ctx, tx, actorID, householdID); err != nil {
			return householdAdminError(err)
		}
		var err error
		out, err = applyHouseholdPermissions(ctx, tx, actorID, householdID, change, expected, now)
		return err
	})
	return out, err
}

// AdminHouseholdPermissions reads one household's values for an instance
// administrator, who need not be a member (#943). The instance-administrator
// grant is checked first; an unknown or malformed household is ErrNotFound.
func (s *MCPPolicyService) AdminHouseholdPermissions(ctx context.Context, actorID, householdID string) (MCPHouseholdPermissions, error) {
	var out MCPHouseholdPermissions
	err := s.repository.WithMCPPolicyTransaction(ctx, func(tx MCPPolicyTransaction) error {
		if err := tx.RequireInstanceAdmin(ctx, actorID); err != nil {
			return err
		}
		if err := requireHousehold(ctx, tx, householdID); err != nil {
			return err
		}
		row, err := tx.ReadHouseholdPolicy(ctx, householdID)
		if err != nil {
			return err
		}
		installation, err := tx.ReadInstallationPolicy(ctx)
		if err != nil {
			return err
		}
		out = householdView(row, installation)
		return nil
	})
	return out, err
}

// UpdateAdminHouseholdPermissions replaces a household's values for an instance
// administrator who need not be a member (#943). The grant is re-checked under
// the installation share lock, then the household row is locked by its ID alone.
// The write itself is the household write: one event for a change, none for a no-op.
func (s *MCPPolicyService) UpdateAdminHouseholdPermissions(ctx context.Context, actorID, householdID string, change MCPPermissionChange, expected int64) (MCPHouseholdPermissions, error) {
	now := s.now()
	var out MCPHouseholdPermissions
	err := s.repository.WithMCPPolicyTransaction(ctx, func(tx MCPPolicyTransaction) error {
		if err := tx.RequireInstanceAdmin(ctx, actorID); err != nil {
			return err
		}
		if err := validPermissionChange(change); err != nil {
			return err
		}
		if !ids.IsCanonicalUUID(householdID) {
			return ErrNotFound
		}
		if err := tx.LockHouseholdByID(ctx, householdID); err != nil {
			return err
		}
		var err error
		out, err = applyHouseholdPermissions(ctx, tx, actorID, householdID, change, expected, now)
		return err
	})
	return out, err
}

// applyHouseholdPermissions is the household write under the caller's lock: the
// version guard, the stored change with its one household event, and the view.
// A PUT that changes nothing appends no event and keeps the version.
func applyHouseholdPermissions(ctx context.Context, tx MCPPolicyTransaction, actorID, householdID string, change MCPPermissionChange, expected int64, now time.Time) (MCPHouseholdPermissions, error) {
	row, err := tx.ReadHouseholdPolicy(ctx, householdID)
	if err != nil {
		return MCPHouseholdPermissions{}, err
	}
	if row.Version != expected {
		return MCPHouseholdPermissions{}, ErrMCPPolicyPreconditionFailed
	}
	if change.Read != row.Read || change.Write != row.Write {
		next := MCPHouseholdRow{Read: change.Read, Write: change.Write, Version: row.Version + 1}
		if err := tx.UpsertHouseholdPolicy(ctx, householdID, next, now); err != nil {
			return MCPHouseholdPermissions{}, err
		}
		if err := tx.AppendPolicyEvent(ctx, MCPPolicyEvent{
			Kind: MCPPolicyEventHousehold, ActorUserID: actorID, HouseholdID: householdID,
			AllowedScopes: scopesWithValue(MCPPermissionAllow, next.Read, next.Write),
			DeniedScopes:  scopesWithValue(MCPPermissionDeny, next.Read, next.Write),
			OccurredAt:    now,
		}); err != nil {
			return MCPHouseholdPermissions{}, err
		}
		row = next
	}
	installation, err := tx.ReadInstallationPolicy(ctx)
	if err != nil {
		return MCPHouseholdPermissions{}, err
	}
	return householdView(row, installation), nil
}

// PersonalPermissions reads the signed-in person's values for the selected
// household. householdID is nil when none was selected: the chain is then
// instance then personal. A household the person is not in is ErrNotFound.
func (s *MCPPolicyService) PersonalPermissions(ctx context.Context, userID string, householdID *string) (MCPPersonalPermissions, error) {
	var out MCPPersonalPermissions
	err := s.repository.WithMCPPolicyTransaction(ctx, func(tx MCPPolicyTransaction) error {
		record, version, err := tx.ReadLiveAccountPolicy(ctx, userID)
		if errors.Is(err, ErrNotFound) {
			return ErrUnauthenticated
		}
		if err != nil {
			return err
		}
		out, err = s.personalView(record, version, householdID)
		return err
	})
	return out, err
}

// UpdatePersonalPermissions replaces the person's read and change values. The
// values apply in every household; householdID only selects the response. A
// personal allow is audited. Denying both switches the person off, the same
// state the legacy settings reach.
func (s *MCPPolicyService) UpdatePersonalPermissions(ctx context.Context, userID string, householdID *string, change MCPPermissionChange, expected int64) (MCPPersonalPermissions, error) {
	if err := validPermissionChange(change); err != nil {
		return MCPPersonalPermissions{}, err
	}
	now := s.now()
	var out MCPPersonalPermissions
	err := s.repository.WithMCPPolicyTransaction(ctx, func(tx MCPPolicyTransaction) error {
		if err := tx.LockLiveAccount(ctx, userID); errors.Is(err, ErrNotFound) {
			return ErrUnauthenticated
		} else if err != nil {
			return err
		}
		row, inserted, err := tx.LockAccountPolicy(ctx, userID)
		if err != nil {
			return err
		}
		record, _, err := tx.ReadLiveAccountPolicy(ctx, userID)
		if err != nil {
			return err
		}
		if err := requireMemberOf(record, householdID); err != nil {
			return err
		}
		if row.Version != expected {
			return ErrMCPPolicyPreconditionFailed
		}
		next := personalRow(row, change)
		if inserted || !samePersonal(row, next) {
			allowed, denied := personalScopeLists(next)
			if row, err = writePolicy(ctx, tx, userID, next, MCPPolicyEvent{
				Kind: MCPPolicyEventUser, ActorUserID: userID, TargetUserID: userID,
				Enabled: permissionEnabled(next.UserEnabled), Scopes: next.UserScopes,
				AllowedScopes: allowed, DeniedScopes: denied,
				OccurredAt: now,
			}); err != nil {
				return err
			}
		}
		record, _, err = tx.ReadLiveAccountPolicy(ctx, userID)
		if err != nil {
			return err
		}
		out, err = s.personalView(record, row.Version, householdID)
		return err
	})
	return out, err
}

// requireMembership is ErrNotFound unless userID is a member of householdID.
// Reads use it, so a non-member sees the same not-found as an unknown household.
func requireMembership(ctx context.Context, tx MCPPolicyTransaction, userID, householdID string) error {
	if !ids.IsCanonicalUUID(userID) || !ids.IsCanonicalUUID(householdID) {
		return ErrNotFound
	}
	_, err := tx.GetMembership(ctx, userID, householdID)
	if errors.Is(err, ErrNotFound) {
		return ErrNotFound
	}
	return err
}

// requireHousehold is ErrNotFound for a malformed household id or one that does
// not exist. Only an instance administrator's read needs it: the household
// routes are membership-gated, and an absent household has no membership.
func requireHousehold(ctx context.Context, tx MCPPolicyTransaction, householdID string) error {
	if !ids.IsCanonicalUUID(householdID) {
		return ErrNotFound
	}
	found, err := tx.HouseholdExists(ctx, householdID)
	if err != nil {
		return err
	}
	if !found {
		return ErrNotFound
	}
	return nil
}

// householdAdminError maps the shared household admin check to the policy
// errors: a non-member or unknown household is not found, a member is refused.
// The storage layer answers with ErrNotFound, the household check with its own.
func householdAdminError(err error) error {
	switch {
	case errors.Is(err, household.ErrNotFound), errors.Is(err, ErrNotFound):
		return ErrNotFound
	case errors.Is(err, household.ErrAdminRequired):
		return ErrHouseholdAdminRequired
	}
	return err
}

func householdView(row MCPHouseholdRow, installation MCPInstallationRow) MCPHouseholdPermissions {
	return MCPHouseholdPermissions{
		Read:    householdPermission(row.Read, installation, MCPScopeRead),
		Write:   householdPermission(row.Write, installation, MCPScopeWrite),
		Version: row.Version,
	}
}

// householdPermission is the installation default for one scope and the
// effective value of the household: its own value when explicit, else the
// default. The installation switch is a hard gate and is not part of it.
func householdPermission(value MCPPermissionValue, installation MCPInstallationRow, scope string) MCPHouseholdPermission {
	instance := boolValue(installation.DefaultAccountEnabled && slices.Contains(installation.DefaultMaxScopes, scope))
	effective := instance
	if value != MCPPermissionInherit {
		effective = value
	}
	return MCPHouseholdPermission{Value: value, Instance: instance, Effective: effective}
}

// personalView reports the person's values for the selected household. The
// effective value and source come from decide, the same rule the gates use.
// Available is reported apart from the values.
func (s *MCPPolicyService) personalView(record MCPPolicyRecord, version int64, householdID *string) (MCPPersonalPermissions, error) {
	if err := requireMemberOf(record, householdID); err != nil {
		return MCPPersonalPermissions{}, err
	}
	// A missing account row is inactive: its values show the defaults that its
	// repair writes, at version 1, and its effective values are deny.
	live := record.AccountFound
	// A missing row has no stored version (SQL reads 0). It is version 1, the
	// same as accountView and the repair's first write, so a PUT with If-Match
	// "1" can repair it. Version 0 is not a valid strong entity tag.
	if !live {
		version = 1
	}
	record = record.withDefaults()
	out := MCPPersonalPermissions{Available: s.mcpEnabled && record.InstallationActive(), Version: version}
	var explicit map[string]bool
	if householdID != nil {
		explicit, _ = record.levelFor(*householdID)
		out.HouseholdID = strings.ToLower(*householdID)
	}
	out.Read = personalPermission(record, explicit, MCPScopeRead, live)
	out.Write = personalPermission(record, explicit, MCPScopeWrite, live)
	return out, nil
}

func personalPermission(record MCPPolicyRecord, explicit map[string]bool, scope string, live bool) MCPPersonalPermission {
	allowed, source := record.decide(scope, explicit, true)
	if !live {
		allowed = false
	}
	return MCPPersonalPermission{
		Personal:  personalValue(record.UserEnabled, record.UserScopes, record.UserAllowedScopes, scope),
		Household: explicitValue(explicit, scope),
		Instance:  boolValue(record.instanceAllows(scope)),
		Effective: boolValue(allowed),
		Source:    source,
	}
}

// requireMemberOf is ErrNotFound for a malformed household id or one the account
// is not in. A nil id selects no household.
func requireMemberOf(record MCPPolicyRecord, householdID *string) error {
	if householdID == nil {
		return nil
	}
	if !ids.IsCanonicalUUID(*householdID) {
		return ErrNotFound
	}
	if _, member := record.levelFor(*householdID); !member {
		return ErrNotFound
	}
	return nil
}

// personalRow applies a full replacement of the read and change values to the
// stored owner row. Both denied switches the owner off and keeps the scopes;
// otherwise the owner is on with every scope not denied, and an allow is stored
// for the scopes set to allow. It never changes the legacy settings' meaning.
func personalRow(row MCPPolicyRow, change MCPPermissionChange) MCPPolicyRow {
	if change.Read == MCPPermissionDeny && change.Write == MCPPermissionDeny {
		row.UserEnabled = false
		row.UserAllowedScopes = []string{}
		return row
	}
	row.UserEnabled = true
	row.UserScopes = scopesWithout(MCPPermissionDeny, change.Read, change.Write)
	row.UserAllowedScopes = scopesWithValue(MCPPermissionAllow, change.Read, change.Write)
	return row
}

func samePersonal(a, b MCPPolicyRow) bool {
	return a.UserEnabled == b.UserEnabled &&
		slices.Equal(sortedMCPScopes(a.UserScopes), sortedMCPScopes(b.UserScopes)) &&
		slices.Equal(sortedMCPScopes(a.UserAllowedScopes), sortedMCPScopes(b.UserAllowedScopes))
}

// personalScopeLists is the audit's allowed and denied lists for a personal row,
// read off the resulting row by the same rule the gates use (personalValue).
// The personal write and the legacy settings write both record it, so the two
// events cannot disagree about what an opt-out or an allow means.
func personalScopeLists(row MCPPolicyRow) (allowed, denied []string) {
	allowed, denied = []string{}, []string{}
	for _, scope := range allMCPScopes() {
		switch personalValue(row.UserEnabled, row.UserScopes, row.UserAllowedScopes, scope) {
		case MCPPermissionAllow:
			allowed = append(allowed, scope)
		case MCPPermissionDeny:
			denied = append(denied, scope)
		}
	}
	return allowed, denied
}

// scopesWithValue lists the scopes whose value is want, read then change.
func scopesWithValue(want MCPPermissionValue, read, write MCPPermissionValue) []string {
	out := []string{}
	if read == want {
		out = append(out, MCPScopeRead)
	}
	if write == want {
		out = append(out, MCPScopeWrite)
	}
	return out
}

// scopesWithout lists the scopes whose value is not the excluded one.
func scopesWithout(excluded MCPPermissionValue, read, write MCPPermissionValue) []string {
	out := []string{}
	if read != excluded {
		out = append(out, MCPScopeRead)
	}
	if write != excluded {
		out = append(out, MCPScopeWrite)
	}
	return out
}

func validPermissionChange(change MCPPermissionChange) error {
	if !validPermissionValue(change.Read) {
		return &ValidationError{Field: "read", Code: "invalid_value"}
	}
	if !validPermissionValue(change.Write) {
		return &ValidationError{Field: "write", Code: "invalid_value"}
	}
	return nil
}

func validPermissionValue(v MCPPermissionValue) bool {
	return v == MCPPermissionInherit || v == MCPPermissionAllow || v == MCPPermissionDeny
}

func permissionEnabled(v bool) *bool { return &v }
