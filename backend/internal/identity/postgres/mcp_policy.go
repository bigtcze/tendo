package postgres

import (
	"context"
	"errors"
	"time"

	"github.com/bigtcze/tendo/backend/internal/identity"
	identitydb "github.com/bigtcze/tendo/backend/internal/identity/postgres/dbgen"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

var (
	_ identity.MCPPolicyRepository = (*MCPRepository)(nil)
	// The gate reads the installation switch from this repository. A missing
	// method is a build error here, not a silent fail-closed in production.
	_ identity.MCPInstallationStore = (*MCPRepository)(nil)
	_ identity.MCPPolicyTransaction = (*mcpPolicyTx)(nil)
)

// mcpPolicyRecord maps the LEFT JOINed policy columns. A NULL installation
// column means the singleton row is missing; a NULL policy user means the
// account row is missing. Both evaluate as inactive.
func mcpPolicyRecord(row identitydb.ReadMCPPolicyRow) identity.MCPPolicyRecord {
	policy := identity.MCPPolicyRecord{
		InstallationFound:     row.InstallationEnabled.Valid && row.DefaultAccountEnabled.Valid,
		InstallationEnabled:   row.InstallationEnabled.Bool,
		DefaultAccountEnabled: row.DefaultAccountEnabled.Bool,
		DefaultMaxScopes:      row.DefaultMaxScopes,
		AccountFound:          row.PolicyUserID.Valid && row.UserEnabled.Valid,
		AdminMaxScopes:        row.AdminMaxScopes,
		UserEnabled:           row.UserEnabled.Bool,
		UserScopes:            row.UserScopes,
		UserAllowedScopes:     row.UserAllowedScopes,
	}
	if row.AdminEnabled.Valid {
		enabled := row.AdminEnabled.Bool
		policy.AdminEnabled = &enabled
	}
	return policy
}

// householdLevels reads the explicit household values of every household the
// account belongs to now. Membership is read per call, so a removed member
// loses the household's levels on the next decision.
func householdLevels(ctx context.Context, q *identitydb.Queries, userID string) ([]identity.MCPHouseholdLevel, error) {
	user, err := scanUUID(userID)
	if err != nil {
		return nil, err
	}
	rows, err := q.ReadMCPHouseholdPermissions(ctx, user)
	if err != nil {
		return nil, err
	}
	levels := make([]identity.MCPHouseholdLevel, 0, len(rows))
	for _, row := range rows {
		level := identity.MCPHouseholdLevel{HouseholdID: row.HouseholdID.String(), Explicit: map[string]bool{}}
		if row.ReadAllowed.Valid {
			level.Explicit[identity.MCPScopeRead] = row.ReadAllowed.Bool
		}
		if row.WriteAllowed.Valid {
			level.Explicit[identity.MCPScopeWrite] = row.WriteAllowed.Bool
		}
		levels = append(levels, level)
	}
	return levels, nil
}

// WithMCPPolicyTransaction runs one account policy command at READ COMMITTED
// with the explicit row locks of ADR 0023 "Slice B1b1".
func (r *MCPRepository) WithMCPPolicyTransaction(ctx context.Context, work func(identity.MCPPolicyTransaction) error) error {
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return err
	}
	defer func() {
		rollbackCtx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_ = tx.Rollback(rollbackCtx)
	}()
	q := identitydb.New(tx)
	if err = work(&mcpPolicyTx{mcpTx: mcpTx{q: q}}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

type mcpPolicyTx struct{ mcpTx }

func (t *mcpPolicyTx) RequireInstanceAdmin(ctx context.Context, actorID string) error {
	if _, err := t.q.ShareInstallationForMCPPolicy(ctx); err != nil {
		return err
	}
	actor, err := scanUUID(actorID)
	if err != nil {
		return identity.ErrInstanceAdminRequired
	}
	granted, err := t.q.IsMCPPolicyInstanceAdmin(ctx, actor)
	if err != nil {
		return err
	}
	if !granted {
		return identity.ErrInstanceAdminRequired
	}
	return nil
}

// LockLiveAccount takes only the live user_accounts row FOR SHARE. Unlike the
// issuance lock it skips local_credentials: a policy write has nothing to
// serialize with a password replacement.
func (t *mcpPolicyTx) LockLiveAccount(ctx context.Context, userID string) error {
	user, err := scanUUID(userID)
	if err != nil {
		return err
	}
	_, err = t.q.LockLiveMCPAccount(ctx, user)
	return notFound(err)
}

// Slice B1b3: the administrator grant list and revocations. FindGrantOwner,
// LockGrant and RevokeGrant are the connected-apps methods of the embedded
// mcpTx.

func (t *mcpPolicyTx) ListLiveGrants(ctx context.Context, userID string, now time.Time, afterID string, limit int) ([]identity.MCPGrantItem, error) {
	return listLiveGrants(ctx, t.q, userID, now, afterID, limit)
}

// LockAccountForGrants is the issuance account lock: the live user_accounts row
// FOR SHARE, then its local credential FOR SHARE, so an administrator's
// revocation serializes with deletion and password replacement.
func (t *mcpPolicyTx) LockAccountForGrants(ctx context.Context, userID string) error {
	return t.mcpTx.LockLiveAccount(ctx, userID)
}

// RevokeAccountGrants is the account-wide revocation a password replacement
// runs: codes, then grants (one audited event each), then token rows.
func (t *mcpPolicyTx) RevokeAccountGrants(ctx context.Context, userID string, now time.Time, revocation identity.MCPRevocation) error {
	user, err := scanUUID(userID)
	if err != nil {
		return err
	}
	return revokeAccountMCPAccess(ctx, t.q, user, now, revocation)
}

func (t *mcpPolicyTx) ReadLiveAccountPolicy(ctx context.Context, userID string) (identity.MCPPolicyRecord, int64, error) {
	user, err := scanUUID(userID)
	if err != nil {
		return identity.MCPPolicyRecord{}, 0, err
	}
	row, err := t.q.ReadLiveMCPAccountPolicy(ctx, user)
	if err != nil {
		return identity.MCPPolicyRecord{}, 0, notFound(err)
	}
	record := mcpPolicyRecord(identitydb.ReadMCPPolicyRow{
		InstallationEnabled: row.InstallationEnabled, DefaultAccountEnabled: row.DefaultAccountEnabled,
		DefaultMaxScopes: row.DefaultMaxScopes, PolicyUserID: row.PolicyUserID, AdminEnabled: row.AdminEnabled,
		AdminMaxScopes: row.AdminMaxScopes, UserEnabled: row.UserEnabled, UserScopes: row.UserScopes,
		UserAllowedScopes: row.UserAllowedScopes,
	})
	if record.Households, err = householdLevels(ctx, t.q, userID); err != nil {
		return identity.MCPPolicyRecord{}, 0, err
	}
	return record, row.PolicyVersion.Int64, nil
}

func (t *mcpPolicyTx) LockAccountPolicy(ctx context.Context, userID string) (identity.MCPPolicyRow, bool, error) {
	user, err := scanUUID(userID)
	if err != nil {
		return identity.MCPPolicyRow{}, false, err
	}
	inserted, err := t.q.EnsureMCPAccountPolicy(ctx, user)
	if err != nil {
		return identity.MCPPolicyRow{}, false, err
	}
	row, err := t.q.LockMCPAccountPolicy(ctx, user)
	if errors.Is(err, pgx.ErrNoRows) {
		return identity.MCPPolicyRow{}, false, identity.ErrNotFound
	}
	if err != nil {
		return identity.MCPPolicyRow{}, false, err
	}
	out := identity.MCPPolicyRow{
		AdminMaxScopes: row.AdminMaxScopes, UserEnabled: row.UserEnabled,
		UserScopes: row.UserScopes, UserAllowedScopes: row.UserAllowedScopes, Version: row.Version,
	}
	if row.AdminEnabled.Valid {
		enabled := row.AdminEnabled.Bool
		out.AdminEnabled = &enabled
	}
	return out, inserted == 1, nil
}

func (t *mcpPolicyTx) UpdateAccountPolicy(ctx context.Context, userID string, row identity.MCPPolicyRow, now time.Time) error {
	user, err := scanUUID(userID)
	if err != nil {
		return err
	}
	rows, err := t.q.UpdateMCPAccountPolicy(ctx, identitydb.UpdateMCPAccountPolicyParams{
		AdminEnabled: optionalBool(row.AdminEnabled), AdminMaxScopes: row.AdminMaxScopes,
		UserEnabled: row.UserEnabled, UserScopes: row.UserScopes, UserAllowedScopes: identity.NonNilScopes(row.UserAllowedScopes),
		Version: row.Version, UpdatedAt: ts(now), UserID: user,
	})
	if err == nil && rows != 1 {
		return errors.New("locked MCP account policy was not updated")
	}
	return err
}

// LockHouseholdForMembership takes the household row FOR NO KEY UPDATE through
// the caller's membership. A non-member is ErrNotFound.
func (t *mcpPolicyTx) LockHouseholdForMembership(ctx context.Context, userID, householdID string) error {
	user, err := scanUUID(userID)
	if err != nil {
		return identity.ErrNotFound
	}
	house, err := scanUUID(householdID)
	if err != nil {
		return identity.ErrNotFound
	}
	_, err = t.q.LockHouseholdForMCPMembership(ctx, identitydb.LockHouseholdForMCPMembershipParams{HouseholdID: house, UserID: user})
	if errors.Is(err, pgx.ErrNoRows) {
		return identity.ErrNotFound
	}
	return err
}

// LockHouseholdByID takes the household row FOR NO KEY UPDATE by ID alone. An
// instance administrator's write uses it; membership does not gate it. A missing
// household is ErrNotFound.
func (t *mcpPolicyTx) LockHouseholdByID(ctx context.Context, householdID string) error {
	house, err := scanUUID(householdID)
	if err != nil {
		return identity.ErrNotFound
	}
	_, err = t.q.LockHouseholdByID(ctx, house)
	if errors.Is(err, pgx.ErrNoRows) {
		return identity.ErrNotFound
	}
	return err
}

// HouseholdExists reports whether the household row exists, without a lock.
func (t *mcpPolicyTx) HouseholdExists(ctx context.Context, householdID string) (bool, error) {
	house, err := scanUUID(householdID)
	if err != nil {
		return false, identity.ErrNotFound
	}
	return t.q.HouseholdExists(ctx, house)
}

// GetMembership returns the caller's role in the household, or ErrNotFound.
func (t *mcpPolicyTx) GetMembership(ctx context.Context, userID, householdID string) (string, error) {
	user, err := scanUUID(userID)
	if err != nil {
		return "", identity.ErrNotFound
	}
	house, err := scanUUID(householdID)
	if err != nil {
		return "", identity.ErrNotFound
	}
	role, err := t.q.GetHouseholdMembershipRole(ctx, identitydb.GetHouseholdMembershipRoleParams{UserID: user, HouseholdID: house})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", identity.ErrNotFound
	}
	return role, err
}

// ReadHouseholdPolicy reads one household's stored values. No row is the
// default: all inherit at version 1.
func (t *mcpPolicyTx) ReadHouseholdPolicy(ctx context.Context, householdID string) (identity.MCPHouseholdRow, error) {
	house, err := scanUUID(householdID)
	if err != nil {
		return identity.MCPHouseholdRow{}, err
	}
	row, err := t.q.ReadMCPHouseholdPolicy(ctx, house)
	if errors.Is(err, pgx.ErrNoRows) {
		return identity.MCPHouseholdRow{Read: identity.MCPPermissionInherit, Write: identity.MCPPermissionInherit, Version: 1}, nil
	}
	if err != nil {
		return identity.MCPHouseholdRow{}, err
	}
	return identity.MCPHouseholdRow{
		Read: permissionValue(row.ReadAllowed), Write: permissionValue(row.WriteAllowed), Version: row.Version,
	}, nil
}

// UpsertHouseholdPolicy stores one household's values under the caller's lock.
func (t *mcpPolicyTx) UpsertHouseholdPolicy(ctx context.Context, householdID string, row identity.MCPHouseholdRow, now time.Time) error {
	house, err := scanUUID(householdID)
	if err != nil {
		return err
	}
	return t.q.UpsertMCPHouseholdPolicy(ctx, identitydb.UpsertMCPHouseholdPolicyParams{
		HouseholdID: house, ReadAllowed: explicitBool(row.Read), WriteAllowed: explicitBool(row.Write),
		Version: row.Version, UpdatedAt: ts(now),
	})
}

// permissionValue maps a stored nullable boolean to inherit, allow or deny.
func permissionValue(v pgtype.Bool) identity.MCPPermissionValue {
	switch {
	case !v.Valid:
		return identity.MCPPermissionInherit
	case v.Bool:
		return identity.MCPPermissionAllow
	default:
		return identity.MCPPermissionDeny
	}
}

// explicitBool maps inherit to NULL, allow to true and deny to false.
func explicitBool(v identity.MCPPermissionValue) pgtype.Bool {
	switch v {
	case identity.MCPPermissionAllow:
		return pgtype.Bool{Bool: true, Valid: true}
	case identity.MCPPermissionDeny:
		return pgtype.Bool{Bool: false, Valid: true}
	default:
		return pgtype.Bool{}
	}
}

// AppendPolicyEvent writes one audit row. An empty TargetUserID is the
// installation level, stored as NULL.
func (t *mcpPolicyTx) AppendPolicyEvent(ctx context.Context, event identity.MCPPolicyEvent) error {
	actor, err := scanUUID(event.ActorUserID)
	if err != nil {
		return err
	}
	var target pgtype.UUID
	if event.TargetUserID != "" {
		if target, err = scanUUID(event.TargetUserID); err != nil {
			return err
		}
	}
	var household pgtype.UUID
	if event.HouseholdID != "" {
		if household, err = scanUUID(event.HouseholdID); err != nil {
			return err
		}
	}
	return t.q.AppendMCPPolicyEvent(ctx, identitydb.AppendMCPPolicyEventParams{
		ActorUserID: actor, TargetUserID: target, Policy: string(event.Kind),
		Enabled: optionalBool(event.Enabled), DefaultAccountEnabled: optionalBool(event.DefaultAccountEnabled),
		Scopes: event.Scopes, HouseholdID: household,
		AllowedScopes: scopeListFor(event), DeniedScopes: deniedScopeListFor(event),
		OccurredAt: ts(event.OccurredAt),
	})
}

// scopeListFor and deniedScopeListFor keep migration 039's rule: a household
// event always stores both lists, empty rather than NULL.
func scopeListFor(event identity.MCPPolicyEvent) []string {
	if event.Kind == identity.MCPPolicyEventHousehold {
		return identity.NonNilScopes(event.AllowedScopes)
	}
	return nilIfEmpty(event.AllowedScopes)
}

func deniedScopeListFor(event identity.MCPPolicyEvent) []string {
	if event.Kind == identity.MCPPolicyEventHousehold {
		return identity.NonNilScopes(event.DeniedScopes)
	}
	return nilIfEmpty(event.DeniedScopes)
}

// ReadInstallationPolicy reads the installation row without a lock. No row is
// identity.ErrMCPInstallationMissing; nothing is defaulted.
func (t *mcpPolicyTx) ReadInstallationPolicy(ctx context.Context) (identity.MCPInstallationRow, error) {
	row, err := t.q.ReadMCPInstallationPolicy(ctx)
	if err != nil {
		return identity.MCPInstallationRow{}, installationMissing(err)
	}
	return identity.MCPInstallationRow{
		Enabled: row.Enabled, DefaultAccountEnabled: row.DefaultAccountEnabled,
		DefaultMaxScopes: row.DefaultMaxScopes, Version: row.Version,
	}, nil
}

// LockInstallationPolicy takes the installation row FOR UPDATE. It runs after
// RequireInstanceAdmin, so the ADR 0023 order holds.
func (t *mcpPolicyTx) LockInstallationPolicy(ctx context.Context) (identity.MCPInstallationRow, error) {
	row, err := t.q.LockMCPInstallationPolicy(ctx)
	if err != nil {
		return identity.MCPInstallationRow{}, installationMissing(err)
	}
	return identity.MCPInstallationRow{
		Enabled: row.Enabled, DefaultAccountEnabled: row.DefaultAccountEnabled,
		DefaultMaxScopes: row.DefaultMaxScopes, Version: row.Version,
	}, nil
}

// UpdateInstallationPolicy stores the locked row's terms and version. A lost
// lock is a zero-row update, which is refused.
func (t *mcpPolicyTx) UpdateInstallationPolicy(ctx context.Context, row identity.MCPInstallationRow, now time.Time) error {
	rows, err := t.q.UpdateMCPInstallationPolicy(ctx, identitydb.UpdateMCPInstallationPolicyParams{
		Enabled: row.Enabled, DefaultAccountEnabled: row.DefaultAccountEnabled,
		DefaultMaxScopes: row.DefaultMaxScopes, Version: row.Version, UpdatedAt: ts(now),
	})
	if err == nil && rows != 1 {
		return errors.New("locked MCP installation policy was not updated")
	}
	return err
}

// ListPolicyEvents returns one page of the audit list, newest first, across all
// four kinds. afterID is empty for the first page.
func (t *mcpPolicyTx) ListPolicyEvents(ctx context.Context, afterID string, limit int) ([]identity.MCPPolicyEvent, error) {
	return listPolicyEvents(ctx, t.q, afterID, limit)
}

func listPolicyEvents(ctx context.Context, q *identitydb.Queries, afterID string, limit int) ([]identity.MCPPolicyEvent, error) {
	var after pgtype.UUID
	if afterID != "" {
		var err error
		if after, err = scanUUID(afterID); err != nil {
			return nil, err
		}
	}
	rows, err := q.ListMCPPolicyEvents(ctx, identitydb.ListMCPPolicyEventsParams{AfterID: after, PageLimit: int32(limit)})
	if err != nil {
		return nil, err
	}
	out := make([]identity.MCPPolicyEvent, 0, len(rows))
	for _, row := range rows {
		event := identity.MCPPolicyEvent{
			ID: row.ID.String(), Kind: identity.MCPPolicyEventKind(row.Policy),
			ActorUserID: row.ActorUserID.String(), Scopes: row.Scopes, OccurredAt: row.OccurredAt.Time,
		}
		if row.ActorLogin.Valid {
			event.ActorLogin = row.ActorLogin.String
		}
		if row.TargetLogin.Valid {
			event.TargetLogin = row.TargetLogin.String
		}
		if row.TargetUserID.Valid {
			event.TargetUserID = row.TargetUserID.String()
		}
		if row.Enabled.Valid {
			enabled := row.Enabled.Bool
			event.Enabled = &enabled
		}
		if row.DefaultAccountEnabled.Valid {
			defaultOn := row.DefaultAccountEnabled.Bool
			event.DefaultAccountEnabled = &defaultOn
		}
		if row.HouseholdID.Valid {
			event.HouseholdID = row.HouseholdID.String()
		}
		if row.HouseholdName.Valid {
			event.HouseholdName = row.HouseholdName.String
		}
		event.AllowedScopes, event.DeniedScopes = row.AllowedScopes, row.DeniedScopes
		out = append(out, event)
	}
	return out, nil
}

// ReadInstallationSwitch is the unlocked installation switch the gate reads on
// every MCP route. No row is identity.ErrMCPInstallationMissing.
func (r *MCPRepository) ReadInstallationSwitch(ctx context.Context) (bool, error) {
	enabled, err := identitydb.New(r.pool).ReadMCPInstallationSwitch(ctx)
	if err != nil {
		return false, installationMissing(err)
	}
	return enabled, nil
}

// installationMissing maps an absent installation row to its own error. Other
// errors pass through; the caller records them as faults.
func installationMissing(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return identity.ErrMCPInstallationMissing
	}
	return err
}

// nilIfEmpty stores an empty scope list as NULL. Only the household and
// personal events carry scope lists; the others stay NULL.
func nilIfEmpty(v []string) []string {
	if len(v) == 0 {
		return nil
	}
	return v
}

func optionalBool(v *bool) pgtype.Bool {
	if v == nil {
		return pgtype.Bool{}
	}
	return pgtype.Bool{Bool: *v, Valid: true}
}
