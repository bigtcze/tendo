package identity

import (
	"errors"
	"slices"
	"strings"
)

// MCP permission inheritance (#942, ADR 0023). Each permission (tendo:read,
// tendo:write) is resolved on its own. The most specific explicit value wins:
//
//	personal (the account owner, every household)
//	  -> household (the one being used)
//	  -> instance (the account's default from the instance administrator)
//
// A personal deny is final. There is no ceiling at any level: a household or
// personal allow can enable a permission the instance default refuses. Policy
// never expands what a grant consented to, and the hard gates stay outside it:
// TENDO_MCP_ENABLED, the installation switch, the live account, household
// membership and the grant itself.

// ErrMCPAccessDenied is a direct code issuance the policy does not allow: the
// account or user is switched off, or no requested scope is allowed. The
// consent decision answers the same case with an access_denied redirect.
var ErrMCPAccessDenied = errors.New("mcp access denied")

// MCPActiveAccess is a live access token's grant together with the policy read
// in the same statement.
type MCPActiveAccess struct {
	Grant  MCPGrantRecord
	Policy MCPPolicyRecord
}

// MCPPolicyRecord is the stored policy of one account as read, before any
// default is applied. A missing installation row or a missing account row is
// inactive, never a default.
type MCPPolicyRecord struct {
	InstallationFound     bool
	InstallationEnabled   bool
	DefaultAccountEnabled bool
	DefaultMaxScopes      []string

	AccountFound bool
	// AdminEnabled is nil while the account follows DefaultAccountEnabled.
	AdminEnabled *bool
	// AdminMaxScopes is nil while the account follows DefaultMaxScopes.
	AdminMaxScopes []string
	// UserEnabled and UserScopes are the owner's opt-outs: a switched-off user,
	// or a scope outside UserScopes, is a personal deny.
	UserEnabled bool
	UserScopes  []string
	// UserAllowedScopes are the owner's explicit personal allows. Only they make
	// a personal allow; the legacy settings never add one.
	UserAllowedScopes []string
	// Households are the household levels of every household the account
	// belongs to now. A household the account is not in is not listed.
	Households []MCPHouseholdLevel
}

// MCPHouseholdLevel is one household's explicit values. Explicit maps a scope
// to its household value (true allow, false deny); a scope absent from the map
// inherits.
type MCPHouseholdLevel struct {
	HouseholdID string
	Explicit    map[string]bool
}

// InstallationActive reports whether MCP is switched on for the whole
// installation. While it is off every MCP route answers as if MCP were
// disabled by the operator.
func (p MCPPolicyRecord) InstallationActive() bool {
	return p.InstallationFound && p.InstallationEnabled
}

// Allowed returns the scopes any household or the personal level allows for
// the account, sorted. It is the token-level set: a grant may use a scope when
// some household the account is in allows it, so one token works across
// households. It is empty while the installation, the account or the user is
// switched off. It never authorizes a household tool call on its own; tools
// check HouseholdAllows.
func (p MCPPolicyRecord) Allowed() []string {
	return p.unionScopes(true)
}

// Maximum returns the scopes the instance and household levels allow, ignoring
// the owner's own terms. It is the legacy maximumScopes field.
func (p MCPPolicyRecord) Maximum() []string {
	return p.unionScopes(false)
}

// Effective returns the scopes a grant may use now: the allowed scopes
// intersected with the scopes the grant was consented for. Empty means none.
func (p MCPPolicyRecord) Effective(grantScopes []string) []string {
	return intersectMCPScopes(p.Allowed(), grantScopes)
}

// HouseholdAllows reports whether a tool call on householdID may use scope. A
// household the account is not in gets no household level, so the instance and
// personal levels decide; the household service then answers not-found, which
// keeps non-members indistinguishable from today.
//
// householdID is the caller's spelling. Canonical UUIDs may be uppercase, and
// the services lowercase them, so the match is on the lowercase form. Every
// household lookup (the tool gate, step-up and the list filter) goes through
// here, so a case difference can never skip an explicit household value.
func (p MCPPolicyRecord) HouseholdAllows(householdID, scope string) bool {
	id := strings.ToLower(householdID)
	for _, level := range p.Households {
		if level.HouseholdID == id {
			return p.resolve(scope, level.Explicit, true)
		}
	}
	return p.resolve(scope, nil, true)
}

// unionScopes is the known scopes some level allows, sorted. withPersonal
// false ignores the owner's terms entirely.
func (p MCPPolicyRecord) unionScopes(withPersonal bool) []string {
	var out []string
	for _, scope := range allMCPScopes() {
		if p.anyHouseholdAllows(scope, withPersonal) {
			out = append(out, scope)
		}
	}
	return out
}

// anyHouseholdAllows is the token-level union over the account's households.
// With no household the instance and personal levels alone decide.
func (p MCPPolicyRecord) anyHouseholdAllows(scope string, withPersonal bool) bool {
	if len(p.Households) == 0 {
		return p.resolve(scope, nil, withPersonal)
	}
	for _, level := range p.Households {
		if p.resolve(scope, level.Explicit, withPersonal) {
			return true
		}
	}
	return false
}

// resolve is the one rule for a scope's value. Order: a personal deny is final;
// a personal allow beats the household; then the household's explicit value;
// then the instance default. Nothing caps the result.
func (p MCPPolicyRecord) resolve(scope string, household map[string]bool, withPersonal bool) bool {
	if !p.InstallationActive() || !p.AccountFound {
		return false
	}
	allowed, _ := p.decide(scope, household, withPersonal)
	return allowed
}

// Sources name the level that decides one permission (#942 "source").
const (
	MCPSourceInstance  = "instance"
	MCPSourceHousehold = "household"
	MCPSourcePersonal  = "personal"
)

// decide is the value of one scope before the hard gates, with the level that
// decides it. resolve adds the gates; the permission views report the value
// without them and the `available` flag separately. It is the only rule.
func (p MCPPolicyRecord) decide(scope string, household map[string]bool, withPersonal bool) (bool, string) {
	if withPersonal {
		switch personalValue(p.UserEnabled, p.UserScopes, p.UserAllowedScopes, scope) {
		case MCPPermissionDeny:
			return false, MCPSourcePersonal
		case MCPPermissionAllow:
			return true, MCPSourcePersonal
		}
	}
	if value, explicit := household[scope]; explicit {
		return value, MCPSourceHousehold
	}
	return p.instanceAllows(scope), MCPSourceInstance
}

// MCPPermissionValue is one explicit value a level stores for a permission:
// inherit (no value), allow or deny. Instance and effective values use only
// allow and deny.
type MCPPermissionValue string

const (
	MCPPermissionInherit MCPPermissionValue = "inherit"
	MCPPermissionAllow   MCPPermissionValue = "allow"
	MCPPermissionDeny    MCPPermissionValue = "deny"
)

// personalValue is the owner's own value of one scope, across every household:
// a switched-off owner, or a scope outside their scopes, is deny; a scope in
// their allowed scopes is allow; anything else inherits.
func personalValue(enabled bool, scopes, allowed []string, scope string) MCPPermissionValue {
	if !enabled || !slices.Contains(scopes, scope) {
		return MCPPermissionDeny
	}
	if slices.Contains(allowed, scope) {
		return MCPPermissionAllow
	}
	return MCPPermissionInherit
}

// explicitValue reads one household's stored value of a scope.
func explicitValue(explicit map[string]bool, scope string) MCPPermissionValue {
	value, set := explicit[scope]
	switch {
	case !set:
		return MCPPermissionInherit
	case value:
		return MCPPermissionAllow
	default:
		return MCPPermissionDeny
	}
}

// boolValue turns a resolved decision into the allow or deny an API reports.
func boolValue(allowed bool) MCPPermissionValue {
	if allowed {
		return MCPPermissionAllow
	}
	return MCPPermissionDeny
}

// levelFor returns the explicit values of one household the account is in, or
// nil when it is not a member. A non-member has no household level.
func (p MCPPolicyRecord) levelFor(householdID string) (map[string]bool, bool) {
	id := strings.ToLower(householdID)
	for _, level := range p.Households {
		if level.HouseholdID == id {
			return level.Explicit, true
		}
	}
	return nil, false
}

// withDefaults fills the defaults of a missing account row: the owner is on
// with both scopes and no personal allow, so every value inherits.
func (p MCPPolicyRecord) withDefaults() MCPPolicyRecord {
	if p.AccountFound {
		return p
	}
	p.AccountFound = true
	p.UserEnabled = true
	p.UserScopes = allMCPScopes()
	p.UserAllowedScopes = nil
	return p
}

// instanceAllows is the account's instance default for one scope. The account
// override, when set, replaces the installation default.
func (p MCPPolicyRecord) instanceAllows(scope string) bool {
	enabled := p.DefaultAccountEnabled
	if p.AdminEnabled != nil {
		enabled = *p.AdminEnabled
	}
	if !enabled {
		return false
	}
	maximum := p.DefaultMaxScopes
	if p.AdminMaxScopes != nil {
		maximum = p.AdminMaxScopes
	}
	return slices.Contains(maximum, scope)
}

// intersectMCPScopes returns the known Tendo scopes present in both sets,
// sorted and without duplicates. Unknown values never survive, so a corrupted
// row can only narrow access.
func intersectMCPScopes(a, b []string) []string {
	var out []string
	for _, scope := range allMCPScopes() {
		if slices.Contains(a, scope) && slices.Contains(b, scope) {
			out = append(out, scope)
		}
	}
	return out
}
