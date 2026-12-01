package postgres

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/bigtcze/tendo/backend/internal/household"
)

// queueBehindLock holds the row lockStatement selects in a raw runtime-role
// transaction, starts first and waits until it blocks on that row, then starts
// second and waits until it blocks too, and finally releases the row.
// PostgreSQL grants a contended row lock to its waiters in arrival order, so
// first takes the row before second while both are in flight. It returns the
// results in call order.
func (f *removalFixture) queueBehindLock(t *testing.T, lockStatement string, arg any, first, second func() error) []error {
	t.Helper()
	raw, err := f.app.Begin(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = raw.Rollback(context.Background()) }()
	if _, err = raw.Exec(f.ctx, lockStatement, arg); err != nil {
		t.Fatalf("hold the contended row: %v", err)
	}
	results := make([]error, 2)
	done := make(chan struct{}, 2)
	start := func(i int, call func() error) {
		go func() {
			results[i] = call()
			done <- struct{}{}
		}()
	}
	start(0, first)
	waitForAppLockWaiters(t, f.ctx, f.app, 1)
	start(1, second)
	waitForAppLockWaiters(t, f.ctx, f.app, 2)
	if err := raw.Commit(f.ctx); err != nil {
		t.Fatalf("release the contended row: %v", err)
	}
	<-done
	<-done
	return results
}

// queueOnHousehold queues first before second on the household row every
// household command locks first (ADR 0019 step 1).
func (f *removalFixture) queueOnHousehold(t *testing.T, householdID string, first, second func() error) []error {
	t.Helper()
	return f.queueBehindLock(t, `SELECT 1 FROM households WHERE id=$1::uuid FOR NO KEY UPDATE`, householdID, first, second)
}

// TestHouseholdLastAdminCrossPathRacesAgainstPostgres covers the household
// half of last-admin protection (SECURITY "Authorization invariants") across
// the two household-admin commands that can each take an admin away: the role
// change (AccountService.ChangeRole) and the removal or leave
// (MemberRemovalService.RemoveMember). Same-command races are covered in
// accounts_test.go and removal_test.go; here each pair mixes the two paths on
// a household whose only admins are A and B.
//
// Every pair runs free races, which catch a missing household lock, and both
// queued orders on the household row, which pin the exact refusal of the
// loser and prove that it wrote nothing. A 40P01 deadlock is never accepted.
func TestHouseholdLastAdminCrossPathRacesAgainstPostgres(t *testing.T) {
	ctx, f := newAccountDeletionFixture(t)

	type outcome struct {
		// loserErr is the refusal of the call that ran second.
		loserErr error
		// aRole and bRole are the final roles; "" means no membership.
		aRole, bRole string
	}
	for _, pair := range []struct {
		name string
		// call0 and call1 are the two racing commands of A and B in house.
		call0, call1 func(a, b, house string) error
		// call0First and call1First are the outcomes when that call took the
		// household lock first.
		call0First, call1First outcome
	}{
		{
			name: "self-demotion races the other admin's self-leave",
			call0: func(a, _, house string) error {
				_, err := f.accounts.ChangeRole(ctx, a, house, a, household.RoleMember, 1)
				return err
			},
			call1: func(_, b, house string) error {
				return f.service.RemoveMember(ctx, b, house, b, 1)
			},
			call0First: outcome{household.ErrLastAdmin, household.RoleMember, household.RoleAdmin},
			call1First: outcome{household.ErrLastAdmin, household.RoleAdmin, ""},
		},
		{
			name: "self-demotion races the same admin removing the other admin",
			call0: func(a, _, house string) error {
				_, err := f.accounts.ChangeRole(ctx, a, house, a, household.RoleMember, 1)
				return err
			},
			call1: func(a, b, house string) error {
				return f.service.RemoveMember(ctx, a, house, b, 1)
			},
			// A demoted itself first, so it is no longer allowed to remove B.
			call0First: outcome{household.ErrAdminRequired, household.RoleMember, household.RoleAdmin},
			call1First: outcome{household.ErrLastAdmin, household.RoleAdmin, ""},
		},
		{
			name: "demoting the co-admin races the co-admin removing the demoter",
			call0: func(a, b, house string) error {
				_, err := f.accounts.ChangeRole(ctx, a, house, b, household.RoleMember, 1)
				return err
			},
			call1: func(a, b, house string) error {
				return f.service.RemoveMember(ctx, b, house, a, 1)
			},
			// B was demoted first, so it is no longer allowed to remove A; A was
			// removed first, so A is no longer a member that may change roles.
			call0First: outcome{household.ErrAdminRequired, household.RoleAdmin, household.RoleMember},
			call1First: outcome{household.ErrNotFound, "", household.RoleAdmin},
		},
	} {
		t.Run(pair.name, func(t *testing.T) {
			f.prepare()
			for round := 0; round < 12; round++ {
				house := f.newHousehold(fmt.Sprintf("cross path house %d", round))
				a, b := f.newUser(), f.newUser()
				f.join(a, house, household.RoleAdmin)
				f.join(b, house, household.RoleAdmin)
				call0 := func() error { return pair.call0(a, b, house) }
				call1 := func() error { return pair.call1(a, b, house) }

				// Rounds 0-5 race freely; 6-8 queue call0 first, 9-11 call1 first.
				var results []error
				var want *outcome
				switch {
				case round < 6:
					results = race(call0, call1)
				case round < 9:
					results = f.queueOnHousehold(t, house, call0, call1)
					want = &pair.call0First
				default:
					results = f.queueOnHousehold(t, house, call1, call0)
					results[0], results[1] = results[1], results[0]
					want = &pair.call1First
				}

				winner := -1
				for i, err := range results {
					if err == nil {
						if winner != -1 {
							t.Fatalf("round %d both commands committed: results=%v", round, results)
						}
						winner = i
					}
				}
				if winner == -1 {
					t.Fatalf("round %d no command committed: results=%v", round, results)
				}
				got := pair.call0First
				if winner == 1 {
					got = pair.call1First
				}
				if want != nil && got != *want {
					t.Fatalf("round %d queued winner was call %d, not the queued first call", round, winner)
				}
				loser := results[1-winner]
				if !errors.Is(loser, got.loserErr) {
					expectRaceError(t, round, fmt.Sprintf("call %d (loser)", 1-winner), loser, got.loserErr)
				}

				if admins := f.adminCount(house); admins != 1 {
					t.Fatalf("round %d household admins=%d want exactly one", round, admins)
				}
				for _, member := range []struct {
					label, userID, role string
				}{{"A", a, got.aRole}, {"B", b, got.bRole}} {
					role, _, ok := f.membership(house, member.userID)
					if member.role == "" && ok {
						t.Fatalf("round %d %s still a member with role %q, want removed", round, member.label, role)
					}
					if member.role != "" && (!ok || role != member.role) {
						t.Fatalf("round %d %s role=%q member=%t want %q", round, member.label, role, ok, member.role)
					}
				}
				// Exactly the winner's audit row: a refused loser rolled back.
				roleChanges, removals := f.roleChangeCount(house), f.auditCount(house)
				if roleChanges+removals != 1 {
					t.Fatalf("round %d role-change audit rows=%d removal audit rows=%d want exactly one in total", round, roleChanges, removals)
				}
			}
		})
	}
}

// TestInstanceAdminGrantRacesAccountDeletionAgainstPostgres races the recovery
// CLI grant (`tendo instance-admin grant --login`, InstanceAdmins.Grant) with
// an instance administrator deleting the same account (ADR 0022). Both take
// installation_state FOR UPDATE first, so exactly one serial outcome is
// allowed: the grant commits first and the deletion revokes it with an audit
// row, or the deletion commits first and the grant no longer finds the login.
// A live grant on a deleted account, or an installation left without a live
// instance administrator, is never allowed.
func TestInstanceAdminGrantRacesAccountDeletionAgainstPostgres(t *testing.T) {
	ctx, f := newAccountDeletionFixture(t)
	grants := household.NewInstanceAdmins(NewInstanceAdminRepository(f.app))

	for _, existing := range []bool{false, true} {
		name := "grant to a plain account races its deletion"
		if existing {
			name = "repeated grant to an instance administrator races its deletion"
		}
		t.Run(name, func(t *testing.T) {
			f.prepare()
			grantWins, deletionWins := 0, 0
			for round := 0; round < 12; round++ {
				actor := f.newUserWithLogin(fmt.Sprintf("grant_race_actor_%t_%d", existing, round))
				f.grantInstanceAdmin(actor)
				targetLogin := fmt.Sprintf("grant_race_target_%t_%d", existing, round)
				target := f.newUserWithLogin(targetLogin)
				if existing {
					f.grantInstanceAdmin(target)
				}
				house := f.newHousehold(fmt.Sprintf("grant race house %t %d", existing, round))
				f.join(actor, house, household.RoleAdmin)
				f.join(target, house, household.RoleMember)

				var grant household.InstanceAdminGrant
				grantCall := func() error {
					var err error
					grant, err = grants.Grant(ctx, targetLogin)
					return err
				}
				deletion := func() error { return f.deletions.DeleteAccount(ctx, actor, target, targetLogin) }

				// Rounds 0-5 race freely; 6-8 queue the grant first, 9-11 the deletion.
				const installation = `SELECT setup_required FROM installation_state WHERE singleton=$1 FOR UPDATE`
				var results []error
				switch {
				case round < 6:
					results = race(grantCall, deletion)
				case round < 9:
					results = f.queueBehindLock(t, installation, true, grantCall, deletion)
				default:
					results = f.queueBehindLock(t, installation, true, deletion, grantCall)
					results[0], results[1] = results[1], results[0]
				}
				grantErr, deletionErr := results[0], results[1]

				if deletionErr != nil {
					expectRaceError(t, round, "deletion", deletionErr)
				}
				var grantFirst bool
				switch {
				case grantErr == nil:
					grantFirst = true
					grantWins++
					if grant.UserID != target || grant.Granted == existing {
						t.Fatalf("round %d grant=%+v want user %s granted=%t", round, grant, target, !existing)
					}
				case errors.Is(grantErr, household.ErrAccountNotFound):
					deletionWins++
				default:
					expectRaceError(t, round, "grant", grantErr, household.ErrAccountNotFound)
				}
				if round >= 6 && round < 9 && !grantFirst {
					t.Fatalf("round %d queued grant ran after the deletion: %v", round, grantErr)
				}
				if round >= 9 && grantFirst {
					t.Fatalf("round %d queued deletion ran after the grant: grant=%+v", round, grant)
				}

				if got := f.scalarInt(`SELECT count(*) FROM instance_admins WHERE user_id=$1::uuid`, target); got != 0 {
					t.Fatalf("round %d deleted account keeps %d instance administrator grants", round, got)
				}
				if got := f.loginOf(target); got != "~deleted-"+strings.ReplaceAll(target, "-", "") {
					t.Fatalf("round %d target login=%q want the tombstone", round, got)
				}
				if got := f.scalarInt(`SELECT count(*) FROM account_deletions WHERE user_id=$1::uuid`, target); got != 1 {
					t.Fatalf("round %d deletion records=%d want 1", round, got)
				}
				// A grant the deletion saw is revoked through the audit trail; a
				// grant that never existed leaves no revocation behind.
				wantRevocations := 0
				if existing || grantFirst {
					wantRevocations = 1
				}
				if got := f.scalarInt(`SELECT count(*) FROM instance_admin_revocations WHERE user_id=$1::uuid AND reason='account_deletion'`, target); got != wantRevocations {
					t.Fatalf("round %d revocation audit rows=%d want %d (grant first=%t)", round, got, wantRevocations, grantFirst)
				}
				if got := f.scalarInt(`SELECT count(*) FROM instance_admins g JOIN user_accounts u ON u.id=g.user_id
					WHERE u.deleted_at IS NULL AND g.user_id=$1::uuid`, actor); got != 1 {
					t.Fatalf("round %d deleting administrator lost its grant: %d", round, got)
				}
				if got := f.scalarInt(`SELECT count(*) FROM instance_admins g JOIN user_accounts u ON u.id=g.user_id
					WHERE u.deleted_at IS NOT NULL`); got != 0 {
					t.Fatalf("round %d %d grants on deleted accounts", round, got)
				}
			}
			// Free rounds depend on scheduling; the queued ones force both orders.
			if grantWins < 3 || deletionWins < 3 {
				t.Fatalf("grant won %d and deletion won %d rounds want at least the 3 queued rounds each", grantWins, deletionWins)
			}
		})
	}
}
