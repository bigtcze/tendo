package identity

import (
	"context"
	"errors"
	"testing"
)

// #942 slice 2 unit tests: the single-permission acceptance table through the
// one decision rule, and the household and personal writes on the in-memory
// fake. The real-database versions live in the household postgres suite.

const (
	permHouseholdA = "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4c01"
	permHouseholdB = "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4c02"
)

// acceptanceRow is one row of the #942 acceptance table for a single permission.
type acceptanceRow struct {
	instance, household, personal string
	want                          bool
}

// TestMCPPermissionAcceptanceTable checks the five rows of the required table
// through the one rule (resolve via HouseholdAllows). Instance Deny means the
// account's instance default refuses the scope; Allow means it permits it.
func TestMCPPermissionAcceptanceTable(t *testing.T) {
	rows := []acceptanceRow{
		{"deny", "inherit", "inherit", false},
		{"deny", "allow", "inherit", true},
		{"deny", "allow", "deny", false},
		{"allow", "deny", "allow", true},
		{"allow", "deny", "inherit", false},
	}
	for _, row := range rows {
		record := acceptanceRecord(row)
		got := record.HouseholdAllows(permHouseholdA, MCPScopeRead)
		if got != row.want {
			t.Errorf("instance=%s household=%s personal=%s: got %v, want %v",
				row.instance, row.household, row.personal, got, row.want)
		}
	}
}

// acceptanceRecord builds one permission's state: the instance default is the
// account's override, the household value is stored for permHouseholdA, and the
// personal value is stored as the owner's allow or opt-out.
func acceptanceRecord(row acceptanceRow) MCPPolicyRecord {
	record := MCPPolicyRecord{
		InstallationFound: true, InstallationEnabled: true, AccountFound: true,
		DefaultAccountEnabled: true, DefaultMaxScopes: slicesClone(mcpBoth),
		UserEnabled: true, UserScopes: slicesClone(mcpBoth), UserAllowedScopes: []string{},
	}
	enabled := row.instance == "allow"
	record.AdminEnabled = &enabled
	record.AdminMaxScopes = slicesClone(mcpBoth)
	if row.household != "inherit" {
		record.Households = []MCPHouseholdLevel{{
			HouseholdID: permHouseholdA,
			Explicit:    map[string]bool{MCPScopeRead: row.household == "allow"},
		}}
	}
	switch row.personal {
	case "allow":
		record.UserAllowedScopes = []string{MCPScopeRead}
	case "deny":
		record.UserScopes = []string{MCPScopeWrite}
	}
	return record
}

// TestMCPPermissionClearingRestoresInheritance removes the household value and
// the personal allow: the instance default decides again on the next read.
func TestMCPPermissionClearingRestoresInheritance(t *testing.T) {
	record := acceptanceRecord(acceptanceRow{instance: "deny", household: "allow", personal: "inherit"})
	if !record.HouseholdAllows(permHouseholdA, MCPScopeRead) {
		t.Fatal("household allow must enable the scope")
	}
	record.Households = nil
	if record.HouseholdAllows(permHouseholdA, MCPScopeRead) {
		t.Fatal("clearing the household value must restore the instance deny")
	}
}

// TestMCPPermissionSwitchingHouseholdUsesThatHouseholdsValue checks that the
// same token asks each household for its own inherited value.
func TestMCPPermissionSwitchingHouseholdUsesThatHouseholdsValue(t *testing.T) {
	record := acceptanceRecord(acceptanceRow{instance: "deny", household: "allow", personal: "inherit"})
	record.Households = append(record.Households, MCPHouseholdLevel{HouseholdID: permHouseholdB})
	if !record.HouseholdAllows(permHouseholdA, MCPScopeRead) {
		t.Fatal("household A allows the scope")
	}
	if record.HouseholdAllows(permHouseholdB, MCPScopeRead) {
		t.Fatal("household B inherits the instance deny")
	}
}

// TestMCPPermissionSourceNamesTheDecidingLevel checks the source for each row.
func TestMCPPermissionSourceNamesTheDecidingLevel(t *testing.T) {
	record := acceptanceRecord(acceptanceRow{instance: "deny", household: "allow", personal: "deny"})
	explicit, _ := record.levelFor(permHouseholdA)
	if _, source := record.decide(MCPScopeRead, explicit, true); source != MCPSourcePersonal {
		t.Fatalf("personal deny decides, got source %q", source)
	}
	record = acceptanceRecord(acceptanceRow{instance: "deny", household: "allow", personal: "inherit"})
	explicit, _ = record.levelFor(permHouseholdA)
	if _, source := record.decide(MCPScopeRead, explicit, true); source != MCPSourceHousehold {
		t.Fatalf("household value decides, got source %q", source)
	}
	record = acceptanceRecord(acceptanceRow{instance: "deny", household: "inherit", personal: "inherit"})
	explicit, _ = record.levelFor(permHouseholdA)
	if _, source := record.decide(MCPScopeRead, explicit, true); source != MCPSourceInstance {
		t.Fatalf("instance default decides, got source %q", source)
	}
}

// TestMCPHouseholdAdminWriteAndNoOp checks that a real change bumps the version
// and audits one household event, and an identical PUT writes nothing.
func TestMCPHouseholdAdminWriteAndNoOp(t *testing.T) {
	repo := newPolicyRepo()
	repo.memberships[membershipKey(policyAdminID, permHouseholdA)] = "admin"
	service := newPolicyService(t, repo, true)
	ctx := context.Background()

	change := MCPPermissionChange{Read: MCPPermissionAllow, Write: MCPPermissionInherit}
	out, err := service.UpdateHouseholdPermissions(ctx, policyAdminID, permHouseholdA, change, 1)
	if err != nil {
		t.Fatalf("update: %v", err)
	}
	if out.Version != 2 || out.Read.Value != MCPPermissionAllow {
		t.Fatalf("changed view = version %d read %q, want 2 allow", out.Version, out.Read.Value)
	}
	if len(repo.events) != 1 || repo.events[0].Kind != MCPPolicyEventHousehold {
		t.Fatalf("want one household event, got %+v", repo.events)
	}

	out, err = service.UpdateHouseholdPermissions(ctx, policyAdminID, permHouseholdA, change, 2)
	if err != nil {
		t.Fatalf("no-op update: %v", err)
	}
	if out.Version != 2 || len(repo.events) != 1 {
		t.Fatalf("no-op must keep version 2 and append nothing, got version %d events %d", out.Version, len(repo.events))
	}
}

// TestMCPAdminHouseholdWithoutMembership checks #943: an instance administrator
// with no membership of the household reads and writes its values, and the
// change is audited with that administrator as the actor.
func TestMCPAdminHouseholdWithoutMembership(t *testing.T) {
	repo := newPolicyRepo()
	repo.households[permHouseholdB] = MCPHouseholdRow{Read: MCPPermissionInherit, Write: MCPPermissionInherit, Version: 1}
	service := newPolicyService(t, repo, true)
	ctx := context.Background()
	change := MCPPermissionChange{Read: MCPPermissionDeny, Write: MCPPermissionAllow}

	view, err := service.AdminHouseholdPermissions(ctx, policyAdminID, permHouseholdB)
	if err != nil || view.Version != 1 {
		t.Fatalf("admin read without membership: view=%+v err=%v, want version 1", view, err)
	}
	out, err := service.UpdateAdminHouseholdPermissions(ctx, policyAdminID, permHouseholdB, change, 1)
	if err != nil {
		t.Fatalf("admin write without membership: %v", err)
	}
	if out.Version != 2 || out.Read.Value != MCPPermissionDeny {
		t.Fatalf("admin write view = version %d read %q, want 2 deny", out.Version, out.Read.Value)
	}
	if len(repo.events) != 1 || repo.events[0].ActorUserID != policyAdminID || repo.events[0].HouseholdID != permHouseholdB {
		t.Fatalf("want one household event by the administrator, got %+v", repo.events)
	}
}

// TestMCPAdminHouseholdRefusesNonAdminAndUnknown checks the admin route's gate:
// a caller without the grant is refused before any household lookup, even a
// household admin of that household, and an unknown household is not found
// for both verbs. No write happens in any refused case.
func TestMCPAdminHouseholdRefusesNonAdminAndUnknown(t *testing.T) {
	repo := newPolicyRepo()
	repo.memberships[membershipKey(policyTargetID, permHouseholdA)] = "admin"
	service := newPolicyService(t, repo, true)
	ctx := context.Background()
	change := MCPPermissionChange{Read: MCPPermissionDeny, Write: MCPPermissionInherit}

	if _, err := service.UpdateAdminHouseholdPermissions(ctx, policyTargetID, permHouseholdA, change, 1); !errors.Is(err, ErrInstanceAdminRequired) {
		t.Fatalf("household admin on the admin route: got %v, want ErrInstanceAdminRequired", err)
	}
	if _, err := service.AdminHouseholdPermissions(ctx, policyTargetID, permHouseholdA); !errors.Is(err, ErrInstanceAdminRequired) {
		t.Fatalf("household admin read on the admin route: got %v, want ErrInstanceAdminRequired", err)
	}
	if _, err := service.AdminHouseholdPermissions(ctx, policyAdminID, permHouseholdB); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown household read: got %v, want ErrNotFound", err)
	}
	if _, err := service.UpdateAdminHouseholdPermissions(ctx, policyAdminID, permHouseholdB, change, 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown household write: got %v, want ErrNotFound", err)
	}
	malformed := "not-a-uuid"
	if _, err := service.AdminHouseholdPermissions(ctx, policyAdminID, malformed); !errors.Is(err, ErrNotFound) {
		t.Fatalf("malformed household read: got %v, want ErrNotFound", err)
	}
	if _, err := service.UpdateAdminHouseholdPermissions(ctx, policyAdminID, malformed, change, 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("malformed household write: got %v, want ErrNotFound", err)
	}
	if len(repo.events) != 0 || len(repo.households) != 0 {
		t.Fatal("a refused admin household write must change nothing")
	}
}

// TestMCPHouseholdMemberIsRefusedAndNonMemberNotFound checks the admin gate: a
// member gets the admin error, a non-member the same not-found as an unknown
// household, and neither writes.
func TestMCPHouseholdMemberIsRefusedAndNonMemberNotFound(t *testing.T) {
	repo := newPolicyRepo()
	repo.memberships[membershipKey(policyAdminID, permHouseholdA)] = "member"
	service := newPolicyService(t, repo, true)
	ctx := context.Background()
	change := MCPPermissionChange{Read: MCPPermissionDeny, Write: MCPPermissionInherit}

	if _, err := service.UpdateHouseholdPermissions(ctx, policyAdminID, permHouseholdA, change, 1); !errors.Is(err, ErrHouseholdAdminRequired) {
		t.Fatalf("member: got %v, want ErrHouseholdAdminRequired", err)
	}
	if _, err := service.UpdateHouseholdPermissions(ctx, policyAdminID, permHouseholdB, change, 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("non-member: got %v, want ErrNotFound", err)
	}
	if len(repo.events) != 0 || len(repo.households) != 0 {
		t.Fatal("a refused household write must change nothing")
	}
}

// TestMCPInstanceAdminNonMemberHouseholdRouteIsNotFound checks #943: an
// instance administrator who is not a member gets 404 on the household route,
// whatever the grant, and the admin route is the only way in. The household
// route's membership gate is unchanged.
func TestMCPInstanceAdminNonMemberHouseholdRouteIsNotFound(t *testing.T) {
	repo := newPolicyRepo()
	repo.memberships[membershipKey(policyTargetID, permHouseholdA)] = "admin"
	service := newPolicyService(t, repo, true)
	ctx := context.Background()
	change := MCPPermissionChange{Read: MCPPermissionDeny, Write: MCPPermissionInherit}

	if _, err := service.UpdateHouseholdPermissions(ctx, policyAdminID, permHouseholdA, change, 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("instance admin on the household route without membership: got %v, want ErrNotFound", err)
	}
	if _, err := service.HouseholdPermissions(ctx, policyAdminID, permHouseholdA); !errors.Is(err, ErrNotFound) {
		t.Fatalf("instance admin household read without membership: got %v, want ErrNotFound", err)
	}
	if len(repo.events) != 0 {
		t.Fatal("a refused household write must append nothing")
	}
}

// TestMCPPersonalAllowIsAuditedAndNoOpAppendsNothing checks the personal allow
// audit and that the same write does not append again.
func TestMCPPersonalAllowIsAuditedAndNoOpAppendsNothing(t *testing.T) {
	repo := newPolicyRepo()
	repo.rows[policyTargetID] = policyRow(1, nil, nil, true, mcpBoth)
	repo.memberships[membershipKey(policyTargetID, permHouseholdA)] = "member"
	service := newPolicyService(t, repo, true)
	ctx := context.Background()
	household := permHouseholdA
	change := MCPPermissionChange{Read: MCPPermissionAllow, Write: MCPPermissionInherit}

	out, err := service.UpdatePersonalPermissions(ctx, policyTargetID, &household, change, 1)
	if err != nil {
		t.Fatalf("personal update: %v", err)
	}
	if out.Read.Effective != MCPPermissionAllow || out.Read.Source != MCPSourcePersonal {
		t.Fatalf("personal allow: got %+v", out.Read)
	}
	if len(repo.events) != 1 || repo.events[0].Kind != MCPPolicyEventUser {
		t.Fatalf("want one user event, got %+v", repo.events)
	}
	if _, err := service.UpdatePersonalPermissions(ctx, policyTargetID, &household, change, out.Version); err != nil {
		t.Fatalf("no-op personal update: %v", err)
	}
	if len(repo.events) != 1 {
		t.Fatalf("no-op personal write appended an event: %d", len(repo.events))
	}
}

// TestMCPPersonalMissingRowReadsVersionOneAndRepairs checks finding 1: a live
// account with no policy row reports version 1 (never 0, which no If-Match can
// send back), and a PUT with that version repairs the row.
func TestMCPPersonalMissingRowReadsVersionOneAndRepairs(t *testing.T) {
	repo := newPolicyRepo()
	delete(repo.rows, policyTargetID) // live account, no policy row
	service := newPolicyService(t, repo, true)
	ctx := context.Background()

	view, err := service.PersonalPermissions(ctx, policyTargetID, nil)
	if err != nil {
		t.Fatalf("personal read: %v", err)
	}
	if view.Version != 1 {
		t.Fatalf("missing row version = %d, want 1", view.Version)
	}
	change := MCPPermissionChange{Read: MCPPermissionInherit, Write: MCPPermissionInherit}
	if _, err := service.UpdatePersonalPermissions(ctx, policyTargetID, nil, change, view.Version); err != nil {
		t.Fatalf("repair with the advertised version: %v", err)
	}
}

// TestMCPPersonalNonMemberHouseholdIsNotFound checks that a household the
// person is not in answers not-found, not the instance value.
func TestMCPPersonalNonMemberHouseholdIsNotFound(t *testing.T) {
	repo := newPolicyRepo()
	service := newPolicyService(t, repo, true)
	household := permHouseholdB
	if _, err := service.PersonalPermissions(context.Background(), policyTargetID, &household); !errors.Is(err, ErrNotFound) {
		t.Fatalf("non-member household: got %v, want ErrNotFound", err)
	}
}

// TestMCPPermissionUnknownValueIsValidationBeforeWrite checks the real service
// rule: a value outside inherit, allow and deny is refused as a validation
// error, and nothing is written, on both the household and the personal write.
func TestMCPPermissionUnknownValueIsValidationBeforeWrite(t *testing.T) {
	repo := newPolicyRepo()
	repo.memberships[membershipKey(policyAdminID, permHouseholdA)] = "admin"
	repo.memberships[membershipKey(policyTargetID, permHouseholdA)] = "member"
	service := newPolicyService(t, repo, true)
	ctx := context.Background()
	bad := MCPPermissionChange{Read: MCPPermissionValue("maybe"), Write: MCPPermissionInherit}
	household := permHouseholdA

	var ve *ValidationError
	if _, err := service.UpdateHouseholdPermissions(ctx, policyAdminID, permHouseholdA, bad, 1); !errors.As(err, &ve) || ve.Field != "read" || ve.Code != "invalid_value" {
		t.Fatalf("household unknown value: got %v, want invalid_value on read", err)
	}
	if _, err := service.UpdatePersonalPermissions(ctx, policyTargetID, &household, bad, 1); !errors.As(err, &ve) || ve.Field != "read" || ve.Code != "invalid_value" {
		t.Fatalf("personal unknown value: got %v, want invalid_value on read", err)
	}
	if len(repo.events) != 0 || len(repo.households) != 0 {
		t.Fatal("a refused permission value must change nothing")
	}
}

// TestMCPPersonalMalformedHouseholdIsNotFound checks the real rule behind
// requireMemberOf: a householdId that is not a canonical UUID is not-found on
// the read and the write, before any membership lookup.
func TestMCPPersonalMalformedHouseholdIsNotFound(t *testing.T) {
	repo := newPolicyRepo()
	service := newPolicyService(t, repo, true)
	ctx := context.Background()
	malformed := "not-a-uuid"
	change := MCPPermissionChange{Read: MCPPermissionInherit, Write: MCPPermissionInherit}

	if _, err := service.PersonalPermissions(ctx, policyTargetID, &malformed); !errors.Is(err, ErrNotFound) {
		t.Fatalf("personal read with malformed household: got %v, want ErrNotFound", err)
	}
	if _, err := service.UpdatePersonalPermissions(ctx, policyTargetID, &malformed, change, 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("personal write with malformed household: got %v, want ErrNotFound", err)
	}
	if len(repo.events) != 0 {
		t.Fatal("a malformed household write must change nothing")
	}
}

// slicesClone copies a scope list so each test owns its state.
func slicesClone(in []string) []string { return append([]string(nil), in...) }
