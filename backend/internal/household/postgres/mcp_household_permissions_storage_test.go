package postgres

// Real-PostgreSQL storage checks for the #942 slice 2 permission writes: the
// admin check is the live membership under the household lock, the personal
// values round-trip with the legacy settings route, and a no-op personal write
// appends no audit row.

import (
	"errors"
	"testing"

	"github.com/bigtcze/tendo/backend/internal/household"
	identityapp "github.com/bigtcze/tendo/backend/internal/identity"
)

// TestHouseholdPermissionDemotedAdminIsRefusedAgainstPostgres checks that an
// administrator demoted to member loses the write at once: the admin check reads
// the live role inside the transaction, not a token or a cached session.
func TestHouseholdPermissionDemotedAdminIsRefusedAgainstPostgres(t *testing.T) {
	f := newMCPToolsFixture(t)
	w := newMCPToolsWorld(t, f)
	service := newPermissionService(f)
	house := f.newHousehold("demoted")
	f.join(w.userA, house, household.RoleAdmin)
	change := identityapp.MCPPermissionChange{Read: identityapp.MCPPermissionDeny, Write: identityapp.MCPPermissionInherit}

	if _, err := service.UpdateHouseholdPermissions(f.ctx, w.userA, house, change, 1); err != nil {
		t.Fatalf("admin write before demotion: %v", err)
	}
	if _, err := f.admin.Exec(f.ctx, `UPDATE household_memberships SET role='member' WHERE user_id=$1::uuid AND household_id=$2::uuid`, w.userA, house); err != nil {
		t.Fatal(err)
	}
	if _, err := service.UpdateHouseholdPermissions(f.ctx, w.userA, house, change, 2); !errors.Is(err, identityapp.ErrHouseholdAdminRequired) {
		t.Fatalf("demoted admin write: got %v, want ErrHouseholdAdminRequired", err)
	}
}

// TestPersonalPermissionNoOpAppendsNothingAgainstPostgres checks that a personal
// PUT repeating the stored values keeps the version and writes no audit row, and
// that a real change appends exactly one user row.
func TestPersonalPermissionNoOpAppendsNothingAgainstPostgres(t *testing.T) {
	f := newMCPToolsFixture(t)
	w := newMCPToolsWorld(t, f)
	service := newPermissionService(f)
	house := f.newHousehold("personal no-op")
	f.join(w.userA, house, household.RoleMember)
	change := identityapp.MCPPermissionChange{Read: identityapp.MCPPermissionAllow, Write: identityapp.MCPPermissionInherit}

	first, err := service.UpdatePersonalPermissions(f.ctx, w.userA, &house, change, 1)
	if err != nil {
		t.Fatalf("personal allow: %v", err)
	}
	if first.Read.Effective != identityapp.MCPPermissionAllow || first.Read.Source != identityapp.MCPSourcePersonal {
		t.Fatalf("personal allow view = %+v", first.Read)
	}
	countEvents := func() int {
		var n int
		if err := f.admin.QueryRow(f.ctx, `SELECT count(*) FROM mcp_policy_events WHERE policy='user' AND target_user_id=$1::uuid`, w.userA).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	after := countEvents()
	if after != 1 {
		t.Fatalf("user events after real change = %d, want 1", after)
	}
	if _, err := service.UpdatePersonalPermissions(f.ctx, w.userA, &house, change, first.Version); err != nil {
		t.Fatalf("personal no-op: %v", err)
	}
	if countEvents() != after {
		t.Fatalf("no-op personal write appended an audit row")
	}
}

// TestPersonalDenyBothRoundTripsWithLegacySettingsAgainstPostgres checks that
// denying both personal permissions reads back through the legacy settings route
// as user_enabled false.
func TestPersonalDenyBothRoundTripsWithLegacySettingsAgainstPostgres(t *testing.T) {
	f := newMCPToolsFixture(t)
	w := newMCPToolsWorld(t, f)
	service := newPermissionService(f)
	deny := identityapp.MCPPermissionChange{Read: identityapp.MCPPermissionDeny, Write: identityapp.MCPPermissionDeny}

	view, err := service.UpdatePersonalPermissions(f.ctx, w.userA, nil, deny, 1)
	if err != nil {
		t.Fatalf("deny both: %v", err)
	}
	if view.Read.Personal != identityapp.MCPPermissionDeny || view.Write.Personal != identityapp.MCPPermissionDeny {
		t.Fatalf("deny both view = %+v / %+v", view.Read, view.Write)
	}
	settings, err := service.Settings(f.ctx, w.userA)
	if err != nil {
		t.Fatalf("legacy settings read: %v", err)
	}
	if settings.Enabled {
		t.Fatal("legacy settings must read user_enabled false after deny both")
	}
}

// TestPersonalMissingPolicyRowReadsVersionOneAgainstPostgres checks finding 1 on
// the real database: a live account with no mcp_account_policies row reads
// version 1 (SQL gives NULL, never 0), and a PUT with that version repairs the
// row, so the advertised ETag is always usable.
func TestPersonalMissingPolicyRowReadsVersionOneAgainstPostgres(t *testing.T) {
	f := newMCPToolsFixture(t)
	w := newMCPToolsWorld(t, f)
	service := newPermissionService(f)
	if _, err := f.admin.Exec(f.ctx, `DELETE FROM mcp_account_policies WHERE user_id=$1::uuid`, w.userA); err != nil {
		t.Fatal(err)
	}
	view, err := service.PersonalPermissions(f.ctx, w.userA, nil)
	if err != nil {
		t.Fatalf("personal read without a row: %v", err)
	}
	if view.Version != 1 {
		t.Fatalf("missing row version = %d, want 1", view.Version)
	}
	change := identityapp.MCPPermissionChange{Read: identityapp.MCPPermissionInherit, Write: identityapp.MCPPermissionInherit}
	if _, err := service.UpdatePersonalPermissions(f.ctx, w.userA, nil, change, view.Version); err != nil {
		t.Fatalf("repair with the advertised version 1: %v", err)
	}
}
