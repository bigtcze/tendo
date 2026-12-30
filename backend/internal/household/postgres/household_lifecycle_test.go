package postgres

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/bigtcze/tendo/backend/internal/platform/database"
	testpostgres "github.com/bigtcze/tendo/backend/internal/testpostgres"
	"github.com/jackc/pgx/v5"
)

// nameChange is an update that sets only the household name.
func nameChange(name string) household.HouseholdChange {
	return household.HouseholdChange{Name: &name}
}

// lifecycleFixture runs the household update and permanent deletion through the
// real PostgreSQL adapter on the runtime role's pool.
type lifecycleFixture struct {
	*adminCenterFixture
	repository *HouseholdLifecycleRepository
	clock      func() time.Time
}

func newLifecycleFixture(t *testing.T) (context.Context, *lifecycleFixture) {
	t.Helper()
	appURL, adminURL := os.Getenv("TEST_DATABASE_URL"), os.Getenv("TEST_DATABASE_ADMIN_URL")
	if appURL == "" || adminURL == "" {
		t.Fatal("TEST_DATABASE_URL and TEST_DATABASE_ADMIN_URL are required for real PostgreSQL household lifecycle tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Minute)
	t.Cleanup(cancel)
	admin, app := connect(t, ctx, adminURL), connect(t, ctx, appURL)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	base := newAdminCenterFixture(t, ctx, admin, app)
	base.prepare()
	t.Cleanup(base.reset)
	return ctx, &lifecycleFixture{
		adminCenterFixture: base,
		repository:         NewHouseholdLifecycleRepository(app),
		clock:              func() time.Time { return time.Date(2026, 6, 1, 9, 0, 0, 0, time.UTC) },
	}
}

// addCompletion records one completion of an item at the given item version;
// undone rows are marked afterwards by the caller.
func (f *lifecycleFixture) addCompletion(householdID, itemID, userID, key string, itemVersion int64) {
	f.t.Helper()
	if _, err := f.admin.Exec(f.ctx, `INSERT INTO item_completions(id, household_id, item_id, completed_on,
		completed_by_user_id, prior_workflow_state, item_version_before, idempotency_key, request_fingerprint)
		VALUES (gen_random_uuid(), $1::uuid, $2::uuid, '2026-01-05', $3::uuid, 'open', $5, $4, decode(repeat('cd', 32), 'hex'))`,
		householdID, itemID, userID, key, itemVersion); err != nil {
		f.t.Fatalf("add completion: %v", err)
	}
}

// householdRow reads the name and version of one household.
func (f *lifecycleFixture) householdRow(householdID string) (string, int64, bool) {
	f.t.Helper()
	var name string
	var version int64
	err := f.admin.QueryRow(f.ctx, `SELECT name, version FROM households WHERE id=$1::uuid`, householdID).Scan(&name, &version)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", 0, false
	}
	if err != nil {
		f.t.Fatal(err)
	}
	return name, version, true
}

// deletionRecords counts the household_deletions rows for one household.
func (f *lifecycleFixture) deletionRecords(householdID string) int {
	f.t.Helper()
	return f.scalarInt(`SELECT count(*) FROM household_deletions WHERE household_id=$1::uuid`, householdID)
}

// seedHistory fills one household with every cascade table so the deletion has
// real history to remove. The dual member's default is target; the single member
// belongs only to target. Returns the admin, dual member and single member IDs.
func (f *lifecycleFixture) seedHistory(target, other string) (admin, dual, single string) {
	f.t.Helper()
	admin, dual, single = f.newUser(), f.newUser(), f.newUser()
	f.join(admin, target, household.RoleAdmin)
	f.join(dual, target, household.RoleMember)
	f.join(dual, other, household.RoleMember)
	f.join(single, target, household.RoleMember)
	f.setDefault(dual, target)
	f.setDefault(single, target)
	subject := f.addSubject(target, "Flat", "")
	personSubject := f.addSubject(target, "Member", single)
	f.addItem(target, subject, "Filter", single, false, false)
	f.addItem(target, personSubject, "Plant", "", false, false)
	item := f.scalarString(`SELECT id::text FROM items WHERE household_id=$1::uuid AND title='Filter'`, target)
	// Two completions at different item versions: the undone one stays in the
	// history the cascade removes.
	f.addCompletion(target, item, admin, "done-key", 1)
	f.addCompletion(target, item, admin, "undone-key", 2)
	if _, err := f.admin.Exec(f.ctx, `UPDATE item_completions SET undone_at=now(), undone_by_user_id=$2::uuid WHERE household_id=$1::uuid AND idempotency_key='undone-key'`, target, admin); err != nil {
		f.t.Fatal(err)
	}
	f.addInvitation(target, admin, "invite-key")
	f.addReset(target, single, admin)
	if _, err := f.admin.Exec(f.ctx, `INSERT INTO household_role_changes(household_id,target_user_id,actor_user_id,previous_role,new_role,changed_at,actor_authority)
		VALUES ($1::uuid,$2::uuid,$3::uuid,'member','admin',now(),'household_admin')`, target, dual, admin); err != nil {
		f.t.Fatal(err)
	}
	if _, err := f.admin.Exec(f.ctx, `INSERT INTO household_member_removals(household_id,target_user_id,actor_user_id,previous_role,removed_at,actor_authority)
		VALUES ($1::uuid,$2::uuid,$3::uuid,'member',now(),'household_admin')`, target, single, admin); err != nil {
		f.t.Fatal(err)
	}
	if _, err := f.admin.Exec(f.ctx, `INSERT INTO household_member_assignments(household_id,target_user_id,actor_user_id,role,actor_authority,assigned_at)
		VALUES ($1::uuid,$2::uuid,$3::uuid,'member','instance_admin',now())`, target, single, admin); err != nil {
		f.t.Fatal(err)
	}
	if _, err := f.admin.Exec(f.ctx, `INSERT INTO household_creations(household_id,actor_user_id,creation_key,request_fingerprint,created_at)
		VALUES ($1::uuid,$2::uuid,'create-key',decode(repeat('ab',32),'hex'),now())`, target, admin); err != nil {
		f.t.Fatal(err)
	}
	// A household MCP value (#942): the cascade removes it with the household.
	if _, err := f.admin.Exec(f.ctx, `INSERT INTO mcp_household_policies(household_id,read_allowed,write_allowed) VALUES ($1::uuid,false,true)`, target); err != nil {
		f.t.Fatal(err)
	}
	return admin, dual, single
}

// TestHouseholdRenameAgainstPostgres covers the update authorization matrix and
// the version bump. Membership rows and other households are untouched.
func TestHouseholdRenameAgainstPostgres(t *testing.T) {
	ctx, f := newLifecycleFixture(t)
	house := f.newHousehold("Old name")
	admin, member := f.newUser(), f.newUser()
	outsider := f.newUser()
	f.join(admin, house, household.RoleAdmin)
	f.join(member, house, household.RoleMember)
	before, _, _ := f.membership(house, admin)

	t.Run("admin renames and bumps the version", func(t *testing.T) {
		got, err := f.repository.UpdateHousehold(ctx, admin, house, household.AuthorityHouseholdAdmin, nameChange("New name"), 1)
		if err != nil {
			t.Fatalf("rename: %v", err)
		}
		if got.Name != "New name" || got.Version != 2 || got.ID != house {
			t.Fatalf("renamed household=%+v", got)
		}
		if got.AdminCount != 1 {
			t.Fatalf("rename admin count=%d want the one admin (the member does not count)", got.AdminCount)
		}
		if name, version, ok := f.householdRow(house); !ok || name != "New name" || version != 2 {
			t.Fatalf("row name=%q version=%d ok=%t", name, version, ok)
		}
		if role, version, ok := f.membership(house, admin); !ok || role != household.RoleAdmin || version != 1 || before != household.RoleAdmin {
			t.Fatalf("membership changed by rename: role=%q version=%d ok=%t", role, version, ok)
		}
	})
	t.Run("stale version is a precondition failure and writes nothing", func(t *testing.T) {
		_, err := f.repository.UpdateHousehold(ctx, admin, house, household.AuthorityHouseholdAdmin, nameChange("Stale"), 1)
		if !errors.Is(err, household.ErrPreconditionFailed) {
			t.Fatalf("err=%v want ErrPreconditionFailed", err)
		}
		if name, version, _ := f.householdRow(house); name != "New name" || version != 2 {
			t.Fatalf("stale rename changed row to name=%q version=%d", name, version)
		}
	})
	t.Run("plain member is refused", func(t *testing.T) {
		_, err := f.repository.UpdateHousehold(ctx, member, house, household.AuthorityHouseholdAdmin, nameChange("Member"), 2)
		if !errors.Is(err, household.ErrAdminRequired) {
			t.Fatalf("err=%v want ErrAdminRequired", err)
		}
	})
	t.Run("non-member is not found", func(t *testing.T) {
		_, err := f.repository.UpdateHousehold(ctx, outsider, house, household.AuthorityHouseholdAdmin, nameChange("Outsider"), 2)
		if !errors.Is(err, household.ErrNotFound) {
			t.Fatalf("err=%v want ErrNotFound", err)
		}
	})
	t.Run("instance administrator renames a household they do not belong to", func(t *testing.T) {
		grantee := f.newUser()
		f.grantInstanceAdmin(grantee)
		got, err := f.repository.UpdateHousehold(ctx, grantee, house, household.AuthorityInstanceAdmin, nameChange("Instance name"), 2)
		if err != nil {
			t.Fatalf("instance rename: %v", err)
		}
		if got.Name != "Instance name" || got.Version != 3 {
			t.Fatalf("renamed=%+v", got)
		}
		if f.userMembershipCount(house, grantee) != 0 {
			t.Fatal("instance administrator gained a membership")
		}
	})
	t.Run("instance authority without a grant is refused", func(t *testing.T) {
		_, err := f.repository.UpdateHousehold(ctx, outsider, house, household.AuthorityInstanceAdmin, nameChange("Nope"), 3)
		if !errors.Is(err, household.ErrInstanceAdminRequired) {
			t.Fatalf("err=%v want ErrInstanceAdminRequired", err)
		}
	})
}

// TestHouseholdTimezoneUpdateAgainstPostgres covers the timezone update through
// the same authority matrix. A timezone-only write keeps the name, a combined
// write commits both with one version bump, and a refused write changes nothing.
func TestHouseholdTimezoneUpdateAgainstPostgres(t *testing.T) {
	ctx, f := newLifecycleFixture(t)
	house := f.newHousehold("Zone home")
	admin, member, outsider := f.newUser(), f.newUser(), f.newUser()
	f.join(admin, house, household.RoleAdmin)
	f.join(member, house, household.RoleMember)
	other := f.newHousehold("Other home")
	otherAdmin := f.newUser()
	f.join(otherAdmin, other, household.RoleAdmin)

	zone := func(value string) household.HouseholdChange { return household.HouseholdChange{Timezone: &value} }
	both := func(name, value string) household.HouseholdChange {
		return household.HouseholdChange{Name: &name, Timezone: &value}
	}

	t.Run("household admin sets only the timezone and keeps the name", func(t *testing.T) {
		got, err := f.repository.UpdateHousehold(ctx, admin, house, household.AuthorityHouseholdAdmin, zone("Europe/Prague"), 1)
		if err != nil {
			t.Fatalf("timezone update: %v", err)
		}
		if got.Timezone != "Europe/Prague" || got.Name != "Zone home" || got.Version != 2 {
			t.Fatalf("updated household=%+v", got)
		}
		if name, version, ok := f.householdRow(house); !ok || name != "Zone home" || version != 2 {
			t.Fatalf("row name=%q version=%d ok=%t", name, version, ok)
		}
		if tz := f.householdTimezone(house); tz != "Europe/Prague" {
			t.Fatalf("stored timezone=%q", tz)
		}
	})
	t.Run("name and timezone commit together with one version bump", func(t *testing.T) {
		got, err := f.repository.UpdateHousehold(ctx, admin, house, household.AuthorityHouseholdAdmin, both("Prague home", "America/New_York"), 2)
		if err != nil {
			t.Fatalf("combined update: %v", err)
		}
		if got.Name != "Prague home" || got.Timezone != "America/New_York" || got.Version != 3 {
			t.Fatalf("combined household=%+v", got)
		}
	})
	t.Run("a stale timezone write changes nothing", func(t *testing.T) {
		_, err := f.repository.UpdateHousehold(ctx, admin, house, household.AuthorityHouseholdAdmin, zone("Asia/Tokyo"), 1)
		if !errors.Is(err, household.ErrPreconditionFailed) {
			t.Fatalf("err=%v want ErrPreconditionFailed", err)
		}
		if tz := f.householdTimezone(house); tz != "America/New_York" {
			t.Fatalf("stale write changed timezone to %q", tz)
		}
		if _, version, _ := f.householdRow(house); version != 3 {
			t.Fatalf("stale write bumped version to %d", version)
		}
	})
	t.Run("a plain member cannot change the timezone", func(t *testing.T) {
		_, err := f.repository.UpdateHousehold(ctx, member, house, household.AuthorityHouseholdAdmin, zone("Asia/Tokyo"), 3)
		if !errors.Is(err, household.ErrAdminRequired) {
			t.Fatalf("err=%v want ErrAdminRequired", err)
		}
		if tz := f.householdTimezone(house); tz != "America/New_York" {
			t.Fatalf("member changed timezone to %q", tz)
		}
	})
	t.Run("a non-member cannot change the timezone", func(t *testing.T) {
		_, err := f.repository.UpdateHousehold(ctx, outsider, house, household.AuthorityHouseholdAdmin, zone("Asia/Tokyo"), 3)
		if !errors.Is(err, household.ErrNotFound) {
			t.Fatalf("err=%v want ErrNotFound", err)
		}
	})
	t.Run("a household admin of another household cannot change this one", func(t *testing.T) {
		_, err := f.repository.UpdateHousehold(ctx, otherAdmin, house, household.AuthorityHouseholdAdmin, zone("Asia/Tokyo"), 3)
		if !errors.Is(err, household.ErrNotFound) {
			t.Fatalf("err=%v want ErrNotFound", err)
		}
		if tz := f.householdTimezone(house); tz != "America/New_York" {
			t.Fatalf("foreign admin changed timezone to %q", tz)
		}
		if tz := f.householdTimezone(other); tz != "UTC" {
			t.Fatalf("foreign admin write touched the other household: %q", tz)
		}
	})
	t.Run("instance administrator sets the timezone of a household they do not belong to", func(t *testing.T) {
		grantee := f.newUser()
		f.grantInstanceAdmin(grantee)
		got, err := f.repository.UpdateHousehold(ctx, grantee, house, household.AuthorityInstanceAdmin, zone("Europe/London"), 3)
		if err != nil {
			t.Fatalf("instance timezone update: %v", err)
		}
		if got.Timezone != "Europe/London" || got.Version != 4 {
			t.Fatalf("updated=%+v", got)
		}
		if f.userMembershipCount(house, grantee) != 0 {
			t.Fatal("instance administrator gained a membership")
		}
		if tz := f.householdTimezone(other); tz != "UTC" {
			t.Fatalf("instance write touched the other household: %q", tz)
		}
	})
}

// householdTimezone reads the stored zone of one household.
func (f *lifecycleFixture) householdTimezone(householdID string) string {
	f.t.Helper()
	var zone string
	if err := f.admin.QueryRow(f.ctx, `SELECT timezone FROM households WHERE id=$1::uuid`, householdID).Scan(&zone); err != nil {
		f.t.Fatal(err)
	}
	return zone
}

// TestHouseholdDeleteAgainstPostgres covers the happy path and every refusal.
func TestHouseholdDeleteAgainstPostgres(t *testing.T) {
	ctx, f := newLifecycleFixture(t)

	t.Run("deletion removes the household and its history and reassigns defaults", func(t *testing.T) {
		f.prepare()
		target := f.newHousehold("target")
		other := f.newHousehold("other")
		admin, dual, single := f.seedHistory(target, other)
		f.grantInstanceAdmin(admin)
		before := householdCascadeCounts(t, ctx, f.admin, target)
		for table, count := range before {
			if count == 0 && table != "households" {
				t.Fatalf("seed left %s empty", table)
			}
		}
		otherBefore := householdCascadeCounts(t, ctx, f.admin, other)
		accounts := f.scalarInt(`SELECT count(*) FROM user_accounts`)

		if err := f.repository.DeleteHousehold(ctx, admin, target, household.AuthorityHouseholdAdmin, 1, f.clock()); err != nil {
			t.Fatalf("delete: %v", err)
		}
		after := householdCascadeCounts(t, ctx, f.admin, target)
		for table, count := range after {
			if count != 0 {
				t.Fatalf("%s rows after delete=%d want 0", table, count)
			}
		}
		if got := householdCascadeCounts(t, ctx, f.admin, other); fmt.Sprint(got) != fmt.Sprint(otherBefore) {
			t.Fatalf("other household counts changed: got %v want %v", got, otherBefore)
		}
		if got := f.scalarInt(`SELECT count(*) FROM user_accounts`); got != accounts {
			t.Fatalf("accounts=%d want %d", got, accounts)
		}
		if got := f.defaultHousehold(dual); got == nil || *got != other {
			t.Fatalf("dual member default=%v want %s", got, other)
		}
		if got := f.defaultHousehold(single); got != nil {
			t.Fatalf("single member default=%v want NULL", *got)
		}
		if got := f.deletionRecords(target); got != 1 {
			t.Fatalf("deletion records=%d want 1", got)
		}
		var actor, authority string
		if err := f.admin.QueryRow(f.ctx, `SELECT actor_user_id::text, actor_authority FROM household_deletions WHERE household_id=$1::uuid`, target).Scan(&actor, &authority); err != nil {
			t.Fatal(err)
		}
		if actor != admin || authority != household.AuthorityHouseholdAdmin {
			t.Fatalf("deletion record actor=%s authority=%s", actor, authority)
		}
	})

	t.Run("last household is refused and nothing changes", func(t *testing.T) {
		f.prepare()
		only := f.newHousehold("only")
		admin := f.newUser()
		f.join(admin, only, household.RoleAdmin)
		before := householdCascadeCounts(t, ctx, f.admin, only)
		err := f.repository.DeleteHousehold(ctx, admin, only, household.AuthorityHouseholdAdmin, 1, f.clock())
		if !errors.Is(err, household.ErrLastHousehold) {
			t.Fatalf("err=%v want ErrLastHousehold", err)
		}
		if got := householdCascadeCounts(t, ctx, f.admin, only); fmt.Sprint(got) != fmt.Sprint(before) {
			t.Fatalf("refused delete changed rows: %v want %v", got, before)
		}
		if f.deletionRecords(only) != 0 {
			t.Fatal("refused delete wrote a deletion record")
		}
	})

	t.Run("stale version, plain member and non-member are refused", func(t *testing.T) {
		f.prepare()
		target := f.newHousehold("target")
		other := f.newHousehold("other")
		admin, _, single := f.seedHistory(target, other)
		before := householdCascadeCounts(t, ctx, f.admin, target)
		outsider := f.newUser()

		if err := f.repository.DeleteHousehold(ctx, admin, target, household.AuthorityHouseholdAdmin, 9, f.clock()); !errors.Is(err, household.ErrPreconditionFailed) {
			t.Fatalf("stale version err=%v want ErrPreconditionFailed", err)
		}
		if err := f.repository.DeleteHousehold(ctx, single, target, household.AuthorityHouseholdAdmin, 1, f.clock()); !errors.Is(err, household.ErrAdminRequired) {
			t.Fatalf("member err=%v want ErrAdminRequired", err)
		}
		if err := f.repository.DeleteHousehold(ctx, outsider, target, household.AuthorityHouseholdAdmin, 1, f.clock()); !errors.Is(err, household.ErrNotFound) {
			t.Fatalf("non-member err=%v want ErrNotFound", err)
		}
		if got := householdCascadeCounts(t, ctx, f.admin, target); fmt.Sprint(got) != fmt.Sprint(before) {
			t.Fatalf("refused deletes changed rows: %v want %v", got, before)
		}
		if f.deletionRecords(target) != 0 {
			t.Fatal("refused delete wrote a deletion record")
		}
	})

	t.Run("forged actors are refused at the function", func(t *testing.T) {
		f.prepare()
		target := f.newHousehold("target")
		other := f.newHousehold("other")
		admin, _, single := f.seedHistory(target, other)
		outsider := f.newUser()
		before := householdCascadeCounts(t, ctx, f.admin, target)
		call := func(actor, authority string) error {
			return asRuntimeRole(t, ctx, f.admin, func(tx pgx.Tx) error {
				_, err := tx.Exec(ctx, `SELECT public.delete_household($1::uuid,$2::uuid,$3,1,now())`, target, actor, authority)
				return err
			})
		}
		requireSQLState(t, "TD403", call(single, household.AuthorityHouseholdAdmin))
		requireSQLState(t, "TD403", call(admin, household.AuthorityInstanceAdmin))
		requireSQLState(t, "TD404", call(outsider, household.AuthorityHouseholdAdmin))
		if got := householdCascadeCounts(t, ctx, f.admin, target); fmt.Sprint(got) != fmt.Sprint(before) {
			t.Fatalf("forged deletes changed rows: %v want %v", got, before)
		}
	})

	t.Run("instance administrator is refused while setup is required, like the Go gate", func(t *testing.T) {
		f.prepare()
		target := f.newHousehold("setup target")
		other := f.newHousehold("setup other")
		instance := f.newUser()
		f.join(instance, target, household.RoleMember)
		f.grantInstanceAdmin(instance)
		before := householdCascadeCounts(t, ctx, f.admin, target)
		f.setSetupRequired(true)
		err := f.repository.DeleteHousehold(ctx, instance, target, household.AuthorityInstanceAdmin, 1, f.clock())
		if !errors.Is(err, household.ErrInstanceAdminRequired) {
			t.Fatalf("setup-required err=%v want ErrInstanceAdminRequired", err)
		}
		if got := householdCascadeCounts(t, ctx, f.admin, target); fmt.Sprint(got) != fmt.Sprint(before) {
			t.Fatalf("setup-required refusal changed rows: %v want %v", got, before)
		}
		if f.deletionRecords(target) != 0 || f.scalarInt(`SELECT count(*) FROM households WHERE id=$1::uuid`, other) != 1 {
			t.Fatal("setup-required refusal wrote a record or removed a household")
		}
		f.setSetupRequired(false)
	})

	t.Run("the runtime role cannot delete households directly", func(t *testing.T) {
		f.prepare()
		target := f.newHousehold("target")
		f.newHousehold("other")
		err := asRuntimeRole(t, ctx, f.admin, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `DELETE FROM households WHERE id=$1::uuid`, target)
			return err
		})
		requireSQLState(t, "42501", err)
	})
}

// TestHouseholdDeleteRacesAgainstPostgres races two deletions of the two
// households of an installation. Exactly one may commit; the loser must be the
// last-household refusal, and one household must remain.
func TestHouseholdDeleteRacesAgainstPostgres(t *testing.T) {
	ctx, f := newLifecycleFixture(t)
	for round := 0; round < 12; round++ {
		f.prepare()
		first := f.newHousehold(fmt.Sprintf("race a %d", round))
		second := f.newHousehold(fmt.Sprintf("race b %d", round))
		adminA, adminB := f.newUser(), f.newUser()
		f.join(adminA, first, household.RoleAdmin)
		f.join(adminB, second, household.RoleAdmin)
		f.grantInstanceAdmin(adminA)
		f.grantInstanceAdmin(adminB)
		callA := func() error {
			return f.repository.DeleteHousehold(ctx, adminA, first, household.AuthorityHouseholdAdmin, 1, f.clock())
		}
		callB := func() error {
			return f.repository.DeleteHousehold(ctx, adminB, second, household.AuthorityHouseholdAdmin, 1, f.clock())
		}
		// Rounds 0-5 race freely; 6-8 queue A first, 9-11 queue B first.
		var results []error
		switch {
		case round < 6:
			results = race(callA, callB)
		case round < 9:
			results = f.queueOnInstallation(t, callA, callB)
		default:
			results = f.queueOnInstallation(t, callB, callA)
			results[0], results[1] = results[1], results[0]
		}
		winners := 0
		for _, err := range results {
			if err == nil {
				winners++
				continue
			}
			expectRaceError(t, round, "loser", err, household.ErrLastHousehold)
		}
		if winners != 1 {
			t.Fatalf("round %d winners=%d want exactly one: results=%v", round, winners, results)
		}
		remaining := f.scalarInt(`SELECT count(*) FROM households`)
		if remaining != 1 {
			t.Fatalf("round %d households=%d want exactly one", round, remaining)
		}
	}
}

// queueOnInstallation holds the installation row lock, which the deletion takes
// first (ADR 0019 step 1), and queues two calls behind it in order.
func (f *lifecycleFixture) queueOnInstallation(t *testing.T, first, second func() error) []error {
	t.Helper()
	return f.queueBehindLock(t, `SELECT setup_required FROM installation_state WHERE singleton=true FOR UPDATE`, nil, first, second)
}

// TestMigrationThirtyFourDeleteHouseholdLifecycle covers migration 034: the
// privilege shape of the function and table, and Down refusing after a
// deletion but succeeding on a clean ledger.
func TestMigrationThirtyFourDeleteHouseholdLifecycle(t *testing.T) {
	admin := migrationFixture(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	requireSchemaVersion(t, ctx, admin, 40)

	// Privileges: tendo may execute the function and insert the record, and
	// PUBLIC may do neither. The function is SECURITY DEFINER with a pinned
	// search_path.
	var execTendo, execPublic, definer bool
	var config string
	if err := admin.QueryRow(ctx, `SELECT has_function_privilege('tendo','public.delete_household(uuid,uuid,text,bigint,timestamptz)','EXECUTE'),
		has_function_privilege('public','public.delete_household(uuid,uuid,text,bigint,timestamptz)','EXECUTE'),
		p.prosecdef, coalesce(array_to_string(p.proconfig, ','), '')
		FROM pg_proc p WHERE p.oid='public.delete_household(uuid,uuid,text,bigint,timestamptz)'::regprocedure`).Scan(&execTendo, &execPublic, &definer, &config); err != nil {
		t.Fatal(err)
	}
	if !execTendo || execPublic || !definer || config != "search_path=pg_catalog, pg_temp" {
		t.Fatalf("function execute tendo=%v public=%v definer=%v config=%q", execTendo, execPublic, definer, config)
	}
	requireRuntimeHouseholdDelete(t, ctx, admin, false)
	if got := migrationInt(t, ctx, admin, `SELECT count(*) FROM pg_proc WHERE proname='delete_household' AND prosecdef`); got != 1 {
		t.Fatalf("delete_household definitions=%d", got)
	}

	// Down succeeds on a clean ledger and removes the function and table.
	if _, err := admin.Exec(ctx, testpostgres.RevertVersion34SQL); err != nil {
		t.Fatalf("reverse 034 on a clean ledger: %v", err)
	}
	requireSchemaVersion(t, ctx, admin, 33)
	if migrationRelationExists(t, ctx, admin, "household_deletions") {
		t.Fatal("household_deletions survived Down")
	}
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatalf("re-apply 034: %v", err)
	}
	requireSchemaVersion(t, ctx, admin, 40)

	// Down refuses once a deletion was recorded, and the schema is kept.
	target := insertMigrationHousehold(t, ctx, admin, "down refusal house")
	other := insertMigrationHousehold(t, ctx, admin, "down refusal other")
	actor := insertMigrationAccount(t, ctx, admin, "down_refusal_actor")
	if _, err := admin.Exec(ctx, `INSERT INTO instance_admins(user_id, granted_at, grant_source) VALUES ($1::uuid, now(), 'cli')`, actor); err != nil {
		t.Fatal(err)
	}
	// Setup must be complete for an instance-admin deletion (the Go gate refuses
	// otherwise), so refuse first while setup is required, then complete it.
	if _, err := admin.Exec(ctx, `SELECT public.delete_household($1::uuid,$2::uuid,'instance_admin',1,now())`, target, actor); err == nil || !strings.Contains(err.Error(), "instance administrator required") {
		t.Fatalf("instance deletion during setup err=%v want refusal", err)
	}
	if _, err := admin.Exec(ctx, `UPDATE installation_state SET setup_required=false`); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, `SELECT public.delete_household($1::uuid,$2::uuid,'instance_admin',1,now())`, target, actor); err != nil {
		t.Fatalf("delete with other household present: %v", err)
	}
	if _, err := admin.Exec(ctx, testpostgres.RevertVersion34SQL); err == nil || !strings.Contains(err.Error(), "migration 034 cannot be reversed") {
		t.Fatalf("Down after a deletion err=%v want refusal", err)
	}
	requireSchemaVersion(t, ctx, admin, 40)
	if got := migrationInt(t, ctx, admin, `SELECT count(*) FROM households WHERE id=$1::uuid`, other); got != 1 {
		t.Fatalf("surviving household count=%d", got)
	}
}

// TestHouseholdDeleteAgainstInvitationAcceptance reproduces the accept-vs-delete
// interleaving that ADR 0019 orders. Acceptance locks the invitation FOR UPDATE,
// then the account FOR NO KEY UPDATE, then inserts the membership (KEY SHARE on
// the household), then updates the default and the invitation, then commits.
// The deletion starts while acceptance holds the invitation. It must wait for
// acceptance to commit rather than deadlock, and it must then include the new
// member in the reassignment.
//
// The acceptance side replays the exact statements of invitations.sql and
// AddInvitedMember/SetDefaultHousehold on one runtime-role transaction, because
// the service does not expose a pause point between those steps.
func TestHouseholdDeleteAgainstInvitationAcceptance(t *testing.T) {
	ctx, f := newLifecycleFixture(t)
	for round := 0; round < 8; round++ {
		f.prepare()
		target := f.newHousehold(fmt.Sprintf("accept target %d", round))
		other := f.newHousehold(fmt.Sprintf("accept other %d", round))
		deleter := f.newUser()
		joiner := f.newUser()
		f.join(deleter, target, household.RoleAdmin)
		f.join(deleter, other, household.RoleAdmin)
		f.grantInstanceAdmin(deleter)
		f.join(joiner, other, household.RoleMember)
		invitation := f.addInvitation(target, deleter, fmt.Sprintf("accept-race-%d", round))

		accepter, err := f.app.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		// Acceptance, in its real order: invitation, account, membership, default, accept.
		if _, err := accepter.Exec(ctx, `SELECT id FROM household_invitations WHERE token_hash IS NOT NULL AND id=$1::uuid FOR UPDATE`, invitation); err != nil {
			t.Fatalf("round %d lock invitation: %v", round, err)
		}
		if _, err := accepter.Exec(ctx, `SELECT login FROM user_accounts WHERE id=$1::uuid AND deleted_at IS NULL FOR NO KEY UPDATE`, joiner); err != nil {
			t.Fatalf("round %d lock account: %v", round, err)
		}

		deleted := make(chan error, 1)
		go func() {
			deleted <- f.repository.DeleteHousehold(ctx, deleter, target, household.AuthorityInstanceAdmin, 1, f.clock())
		}()
		waitForAppLockWaiters(t, ctx, f.app, 1)

		// Acceptance resumes. Its membership insert takes KEY SHARE on the
		// household, which must not wait on a deletion that has not yet taken
		// the household row for an UPDATE.
		var acceptErr error
		acceptDone := make(chan struct{})
		go func() {
			defer close(acceptDone)
			steps := []struct {
				sql  string
				args []any
			}{
				{`INSERT INTO household_memberships(user_id, household_id, role) VALUES ($1::uuid, $2::uuid, 'member')`, []any{joiner, target}},
				{`UPDATE user_accounts SET default_household_id=$2::uuid WHERE id=$1::uuid`, []any{joiner, target}},
				{`UPDATE household_invitations SET accepted_at=now(), token_hash=NULL WHERE id=$1::uuid`, []any{invitation}},
			}
			for _, step := range steps {
				if _, acceptErr = accepter.Exec(ctx, step.sql, step.args...); acceptErr != nil {
					// An aborted transaction keeps its locks until it ends, so
					// roll it back before the deletion can make progress.
					_ = accepter.Rollback(ctx)
					return
				}
			}
			acceptErr = accepter.Commit(ctx)
		}()

		select {
		case <-acceptDone:
		case <-time.After(10 * time.Second):
			t.Fatalf("round %d: acceptance still blocked after 10s", round)
		}
		var deleteErr error
		select {
		case deleteErr = <-deleted:
		case <-time.After(10 * time.Second):
			t.Fatalf("round %d: deletion still blocked 10s after acceptance finished", round)
		}
		if pgCode(deleteErr) == "40P01" || pgCode(acceptErr) == "40P01" {
			t.Fatalf("round %d: lock-order deadlock (delete=%v accept=%v)", round, deleteErr, acceptErr)
		}
		if acceptErr != nil {
			t.Fatalf("round %d: acceptance failed: %v", round, acceptErr)
		}
		if deleteErr != nil {
			t.Fatalf("round %d: deletion failed: %v", round, deleteErr)
		}
		if got := f.scalarInt(`SELECT count(*) FROM households WHERE id=$1::uuid`, target); got != 0 {
			t.Fatalf("round %d: target survived", round)
		}
		// The member who accepted during the deletion's wait was in the member
		// set, so the deletion reassigned their default to their remaining household.
		if got := f.defaultHousehold(joiner); got == nil || *got != other {
			t.Fatalf("round %d: joiner default=%v want %s", round, got, other)
		}
	}
}
