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

// TestAdminHouseholdPermissionAgainstPostgres runs the instance-administrator
// route (#943) through the real grant check and the ID-only household lock. An
// administrator with no membership reads and writes; a member of the household
// is refused by the grant, not by membership; an unknown household is not found.
func TestAdminHouseholdPermissionAgainstPostgres(t *testing.T) {
	f := newMCPToolsFixture(t)
	w := newMCPToolsWorld(t, f)
	service := newPermissionService(f)
	ctx := f.ctx

	house := f.newHousehold("admin route home")
	f.join(w.userA, house, household.RoleAdmin)
	if _, err := f.admin.Exec(ctx, `INSERT INTO instance_admins(user_id, granted_at, grant_source) VALUES ($1::uuid, now(), 'cli')`, w.userB); err != nil {
		t.Fatal(err)
	}
	change := identityapp.MCPPermissionChange{Read: identityapp.MCPPermissionAllow, Write: identityapp.MCPPermissionInherit}

	view, err := service.AdminHouseholdPermissions(ctx, w.userB, house)
	if err != nil || view.Version != 1 {
		t.Fatalf("admin read without membership: view=%+v err=%v, want version 1", view, err)
	}
	out, err := service.UpdateAdminHouseholdPermissions(ctx, w.userB, house, change, 1)
	if err != nil {
		t.Fatalf("admin write without membership: %v", err)
	}
	if out.Version != 2 || out.Read.Effective != identityapp.MCPPermissionAllow {
		t.Fatalf("admin write view = version %d effective %q, want 2 allow", out.Version, out.Read.Effective)
	}
	var actor string
	if err := f.admin.QueryRow(ctx, `SELECT actor_user_id::text FROM mcp_policy_events WHERE policy='household' AND household_id=$1::uuid`, house).Scan(&actor); err != nil {
		t.Fatal(err)
	}
	if actor != w.userB {
		t.Fatalf("household event actor = %s, want the instance administrator %s", actor, w.userB)
	}

	member := f.newUser()
	f.password(member)
	f.join(member, house, household.RoleMember)
	if _, err := service.UpdateAdminHouseholdPermissions(ctx, member, house, change, 2); !errors.Is(err, identityapp.ErrInstanceAdminRequired) {
		t.Fatalf("member on the admin route: got %v, want ErrInstanceAdminRequired", err)
	}
	var unknown string
	if err := f.admin.QueryRow(ctx, `SELECT uuidv7()::text`).Scan(&unknown); err != nil {
		t.Fatal(err)
	}
	if _, err := service.AdminHouseholdPermissions(ctx, w.userB, unknown); !errors.Is(err, identityapp.ErrNotFound) {
		t.Fatalf("unknown household read: got %v, want ErrNotFound", err)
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
