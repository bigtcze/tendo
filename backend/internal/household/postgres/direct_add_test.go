package postgres

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/household"
	householddb "github.com/bigtcze/tendo/backend/internal/household/postgres/dbgen"
	identitypostgres "github.com/bigtcze/tendo/backend/internal/identity/postgres"
	"github.com/bigtcze/tendo/backend/internal/platform/database"
	subjectpostgres "github.com/bigtcze/tendo/backend/internal/subject/postgres"
)

// TestDirectAddAgainstPostgres covers the household-admin direct add (ADR 0029)
// against real tables: who may add, where, which errors are identical, the
// registration refusal ordering, the idempotent replay and the budget.
func TestDirectAddAgainstPostgres(t *testing.T) {
	appURL, adminURL := os.Getenv("TEST_DATABASE_URL"), os.Getenv("TEST_DATABASE_ADMIN_URL")
	if appURL == "" || adminURL == "" {
		t.Fatal("TEST_DATABASE_URL and TEST_DATABASE_ADMIN_URL are required for real PostgreSQL direct-add tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	admin, app := connect(t, ctx, adminURL), connect(t, ctx, appURL)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	reset := func() {
		t.Helper()
		c, cc := context.WithTimeout(context.Background(), 10*time.Second)
		defer cc()
		if _, err := admin.Exec(c, `TRUNCATE user_accounts, household_memberships, households, household_role_changes, household_member_assignments CASCADE; UPDATE installation_state SET setup_required=true`); err != nil {
			t.Fatalf("reset fixtures: %v", err)
		}
	}
	reset()
	defer reset()

	clock := func() time.Time { return time.Date(2026, 5, 4, 10, 0, 0, 0, time.UTC) }
	admitted := 0
	allow := func(string) bool { admitted++; return true }
	deny := func(string) bool { admitted++; return false }
	newService := func(registrationEnabled bool, admit func(string) bool) *household.AccountService {
		return AccountServiceFor(app, identitypostgres.New(app, nil), identitypostgres.New(app, nil), emptyResetLookup{}, clock).
			WithDirectAssignment(household.DirectAssignmentPolicy{
				Repository: NewDirectAssignmentRepository(app,
					func(tx householddb.DBTX) household.DirectAccountLocker {
						return identitypostgres.NewAssignmentEffects(tx)
					},
					AssignmentEffectFactories{
						Accounts: func(tx householddb.DBTX) household.AssignableAccountLocker {
							return identitypostgres.NewAssignmentEffects(tx)
						},
						Defaults: func(tx householddb.DBTX) household.AssignmentDefaultSetter {
							return identitypostgres.NewAssignmentEffects(tx)
						},
						Persons: func(tx householddb.DBTX) household.AssignmentPersonProvisioner {
							return subjectpostgres.NewMemberPersonProvisioner(tx)
						},
					}),
				Admit:               admit,
				RegistrationEnabled: registrationEnabled,
			})
	}
	newUser := func(login string) string {
		t.Helper()
		var id string
		if err := admin.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES ($1) RETURNING id::text`, login).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	newHousehold := func(name string) string {
		t.Helper()
		var id string
		if err := admin.QueryRow(ctx, `INSERT INTO households(name, timezone) VALUES ($1, 'UTC') RETURNING id::text`, name).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	join := func(userID, householdID, role string) {
		t.Helper()
		if _, err := admin.Exec(ctx, `INSERT INTO household_memberships(user_id, household_id, role) VALUES ($1::uuid, $2::uuid, $3)`, userID, householdID, role); err != nil {
			t.Fatal(err)
		}
	}
	membershipRole := func(householdID, userID string) (string, int64, bool) {
		t.Helper()
		var role string
		var version int64
		err := admin.QueryRow(ctx, `SELECT role, version FROM household_memberships WHERE household_id=$1::uuid AND user_id=$2::uuid`, householdID, userID).Scan(&role, &version)
		if err != nil {
			return "", 0, false
		}
		return role, version, true
	}
	count := func(query string, args ...any) int {
		t.Helper()
		var n int
		if err := admin.QueryRow(ctx, query, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	t.Run("admin adds only in the household it administers", func(t *testing.T) {
		reset()
		adminA := newUser("dd_admin_a")
		householdA := newHousehold("A")
		join(adminA, householdA, "admin")
		householdB := newHousehold("B")
		join(newUser("dd_owner_b"), householdB, "admin")
		join(adminA, householdB, "member")
		target := newUser("dd_target")
		service := newService(false, allow)

		acc, created, err := service.AddDirectly(ctx, adminA, householdA, "dd_target")
		if err != nil || !created || acc.UserID != target || acc.Role != household.RoleMember {
			t.Fatalf("add in A created=%v acc=%+v err=%v", created, acc, err)
		}
		role, version, ok := membershipRole(householdA, target)
		if !ok || role != household.RoleMember || version != 1 {
			t.Fatalf("membership in A role=%q version=%d ok=%v", role, version, ok)
		}
		if added := count(`SELECT count(*) FROM household_memberships WHERE household_id=$1::uuid AND user_id=$2::uuid AND added_directly`, householdA, target); added != 1 {
			t.Fatalf("membership not marked as added directly")
		}
		if authority := count(`SELECT count(*) FROM household_member_assignments WHERE household_id=$1::uuid AND target_user_id=$2::uuid AND actor_user_id=$3::uuid AND actor_authority='household_admin' AND role='member'`, householdA, target, adminA); authority != 1 {
			t.Fatalf("assignment audit row missing or wrong: %d", authority)
		}

		_, _, err = service.AddDirectly(ctx, adminA, householdB, "dd_target")
		if !errors.Is(err, household.ErrAdminRequired) {
			t.Fatalf("plain member of B add err=%v want admin_required", err)
		}
		if _, _, ok := membershipRole(householdB, target); ok {
			t.Fatal("plain member of B created a membership in B")
		}
	})

	t.Run("a non-member gets not_found", func(t *testing.T) {
		reset()
		householdA := newHousehold("A")
		join(newUser("dd_owner"), householdA, "admin")
		outsider := newUser("dd_outsider")
		newUser("dd_target")
		_, _, err := newService(false, allow).AddDirectly(ctx, outsider, householdA, "dd_target")
		if !errors.Is(err, household.ErrNotFound) {
			t.Fatalf("non-member err=%v want not_found", err)
		}
	})

	t.Run("unknown, deleted and onboarding-pending logins are indistinguishable", func(t *testing.T) {
		reset()
		householdA := newHousehold("A")
		adminA := newUser("dd_admin")
		join(adminA, householdA, "admin")
		if _, err := admin.Exec(ctx, `INSERT INTO user_accounts(login, deleted_at) VALUES ('~deleted-dd', now())`); err != nil {
			t.Fatal(err)
		}
		if _, err := admin.Exec(ctx, `INSERT INTO user_accounts(login, registration_onboarding_pending) VALUES ('dd_pending', true)`); err != nil {
			t.Fatal(err)
		}
		service := newService(false, allow)
		var messages []string
		// A NUL-byte login is unknown too: it must not reach PostgreSQL (22021 would be a 503)
		// and must spend budget like any other miss.
		for _, login := range []string{"dd_unknown", "~deleted-dd", "dd_pending", "dd\x00nul"} {
			before := admitted
			_, _, err := service.AddDirectly(ctx, adminA, householdA, login)
			if !errors.Is(err, household.ErrAccountNotFound) {
				t.Fatalf("login %q err=%v want account_not_found", login, err)
			}
			if admitted != before+1 {
				t.Fatalf("login %q did not spend exactly one attempt: %d->%d", login, before, admitted)
			}
			messages = append(messages, err.Error())
		}
		for _, m := range messages[1:] {
			if m != messages[0] {
				t.Fatalf("error messages differ: %q vs %q", messages[0], m)
			}
		}
		if n := count(`SELECT count(*) FROM household_memberships WHERE household_id=$1::uuid`, householdA); n != 1 {
			t.Fatalf("a refused add changed memberships: %d", n)
		}
	})

	t.Run("registration enabled refuses every admin before any lookup", func(t *testing.T) {
		reset()
		householdA := newHousehold("A")
		adminA := newUser("dd_admin")
		join(adminA, householdA, "admin")
		newUser("dd_target")
		service := newService(true, allow)
		before := admitted

		if _, _, err := service.AddDirectly(ctx, adminA, householdA, "dd_target"); !errors.Is(err, household.ErrDirectAssignmentUnavailable) {
			t.Fatalf("existing login err=%v want direct_assignment_unavailable", err)
		}
		// The refusal comes before the lookup, so an unknown login is refused the same way.
		if _, _, err := service.AddDirectly(ctx, adminA, householdA, "dd_nobody"); !errors.Is(err, household.ErrDirectAssignmentUnavailable) {
			t.Fatalf("unknown login err=%v want direct_assignment_unavailable", err)
		}
		if admitted != before {
			t.Fatalf("refused add spent budget: admitted %d->%d", before, admitted)
		}
		if n := count(`SELECT count(*) FROM household_memberships WHERE household_id=$1::uuid`, householdA); n != 1 {
			t.Fatalf("refused add changed memberships: %d", n)
		}
	})

	t.Run("replay of a member is idempotent and an admin is already_member", func(t *testing.T) {
		reset()
		householdA := newHousehold("A")
		adminA := newUser("dd_admin")
		join(adminA, householdA, "admin")
		target := newUser("dd_target")
		service := newService(false, allow)
		if _, created, err := service.AddDirectly(ctx, adminA, householdA, "dd_target"); err != nil || !created {
			t.Fatalf("first add created=%v err=%v", created, err)
		}
		_, versionBefore, _ := membershipRole(householdA, target)
		auditBefore := count(`SELECT count(*) FROM household_member_assignments WHERE household_id=$1::uuid`, householdA)

		acc, created, err := service.AddDirectly(ctx, adminA, householdA, "dd_target")
		if err != nil || created || acc.Role != household.RoleMember {
			t.Fatalf("replay created=%v acc=%+v err=%v", created, acc, err)
		}
		if _, versionAfter, _ := membershipRole(householdA, target); versionAfter != versionBefore {
			t.Fatalf("replay bumped version %d->%d", versionBefore, versionAfter)
		}
		if n := count(`SELECT count(*) FROM household_member_assignments WHERE household_id=$1::uuid`, householdA); n != auditBefore {
			t.Fatalf("replay wrote an audit row: %d->%d", auditBefore, n)
		}

		if _, _, err := service.AddDirectly(ctx, adminA, householdA, "dd_admin"); !errors.Is(err, household.ErrAlreadyMember) {
			t.Fatalf("admin re-add err=%v want already_member", err)
		}
	})

	t.Run("an exhausted budget refuses even an unknown login", func(t *testing.T) {
		reset()
		householdA := newHousehold("A")
		adminA := newUser("dd_admin")
		join(adminA, householdA, "admin")
		target := newUser("dd_target")
		service := newService(false, deny)

		if _, _, err := service.AddDirectly(ctx, adminA, householdA, "dd_target"); !errors.Is(err, household.ErrRateLimited) {
			t.Fatalf("known login err=%v want rate_limited", err)
		}
		// The 429 depends only on the actor, so it cannot reveal whether a login exists.
		if _, _, err := service.AddDirectly(ctx, adminA, householdA, "dd_nobody"); !errors.Is(err, household.ErrRateLimited) {
			t.Fatalf("unknown login err=%v want rate_limited", err)
		}
		if _, _, ok := membershipRole(householdA, target); ok {
			t.Fatal("a rate-limited add created a membership")
		}
	})
}
