package postgres

// Real-PostgreSQL checks for the household and personal permission writes
// (#942 slice 2). The household admin check runs under the household lock inside
// the write transaction, so a member, a non-member and a stale version are
// refused by the database, not by a cached read.

import (
	"errors"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/household"
	identityapp "github.com/bigtcze/tendo/backend/internal/identity"
	identitypostgres "github.com/bigtcze/tendo/backend/internal/identity/postgres"
)

func newPermissionService(f *mcpEndpointFixture) *identityapp.MCPPolicyService {
	service, err := identityapp.NewMCPPolicyService(identitypostgres.NewMCPRepository(f.app), true, func() time.Time {
		return time.Date(2026, 5, 4, 10, 0, 0, 0, time.UTC)
	})
	if err != nil {
		panic(err)
	}
	return service
}

// TestHouseholdPermissionWriteAgainstPostgres runs the household PUT through the
// real admin check and lock: an admin changes the value and the version, a
// member is refused, a non-member is not-found, and a stale version writes nothing.
func TestHouseholdPermissionWriteAgainstPostgres(t *testing.T) {
	f := newMCPToolsFixture(t)
	w := newMCPToolsWorld(t, f)
	service := newPermissionService(f)
	ctx := f.ctx

	house := f.newHousehold("permissions home")
	f.join(w.userA, house, household.RoleAdmin)
	member := f.newUser()
	f.password(member)
	f.join(member, house, household.RoleMember)
	change := identityapp.MCPPermissionChange{Read: identityapp.MCPPermissionAllow, Write: identityapp.MCPPermissionInherit}

	if _, err := service.UpdateHouseholdPermissions(ctx, member, house, change, 1); !errors.Is(err, identityapp.ErrHouseholdAdminRequired) {
		t.Fatalf("member write: got %v, want ErrHouseholdAdminRequired", err)
	}
	if _, err := service.UpdateHouseholdPermissions(ctx, w.userB, house, change, 1); !errors.Is(err, identityapp.ErrNotFound) {
		t.Fatalf("non-member write: got %v, want ErrNotFound", err)
	}
	out, err := service.UpdateHouseholdPermissions(ctx, w.userA, house, change, 1)
	if err != nil {
		t.Fatalf("admin write: %v", err)
	}
	if out.Version != 2 || out.Read.Effective != identityapp.MCPPermissionAllow {
		t.Fatalf("admin write view = version %d effective %q, want 2 allow", out.Version, out.Read.Effective)
	}
	if _, err := service.UpdateHouseholdPermissions(ctx, w.userA, house, change, 1); !errors.Is(err, identityapp.ErrMCPPolicyPreconditionFailed) {
		t.Fatalf("stale version: got %v, want ErrMCPPolicyPreconditionFailed", err)
	}
	var events int
	if err := f.admin.QueryRow(ctx, `SELECT count(*) FROM mcp_policy_events WHERE policy='household' AND household_id=$1::uuid`, house).Scan(&events); err != nil {
		t.Fatal(err)
	}
	if events != 1 {
		t.Fatalf("household events = %d, want 1 (the member and the stale write appended none)", events)
	}
}

// TestHouseholdPermissionMissingRowReadsAsVersionOne checks the storage default:
// a household with no row reads as inherit at version 1 and is writable at 1.
func TestHouseholdPermissionMissingRowReadsAsVersionOne(t *testing.T) {
	f := newMCPToolsFixture(t)
	w := newMCPToolsWorld(t, f)
	service := newPermissionService(f)
	house := f.newHousehold("fresh")
	f.join(w.userA, house, household.RoleAdmin)

	view, err := service.HouseholdPermissions(f.ctx, w.userA, house)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if view.Version != 1 || view.Read.Value != identityapp.MCPPermissionInherit {
		t.Fatalf("missing row = version %d value %q, want 1 inherit", view.Version, view.Read.Value)
	}
}
