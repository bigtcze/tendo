package postgres

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ADR 0029: a membership an administrator added without the target's consent
// is marked. A password reset needs at least one unmarked membership, so a
// direct add cannot be used to take over an account. Cancelling a marked
// membership's reset needs full reset authority.

func markDirectlyAdded(t *testing.T, ctx context.Context, admin *pgxpool.Pool, user, house string) {
	t.Helper()
	if _, err := admin.Exec(ctx, `UPDATE household_memberships SET added_directly=true WHERE user_id=$1::uuid AND household_id=$2::uuid`, user, house); err != nil {
		t.Fatal(err)
	}
}

func TestPasswordResetDirectAddTakeoverRefusedAtIssueAndRedeem(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	owner, target, house := passwordResetFixture(t, ctx, admin)
	clock := &passwordResetTestClock{at: time.Date(2026, 9, 1, 12, 0, 0, 0, time.UTC)}
	service := newPasswordResetService(t, app, clock)

	// Every membership of the target was added directly: nobody may reset it.
	markDirectlyAdded(t, ctx, admin, target, house)
	if _, err := service.IssuePasswordReset(ctx, owner, house, target); !errors.Is(err, identity.ErrPasswordResetNotPermitted) {
		t.Fatalf("issue for a directly added-only target err=%v want not_permitted", err)
	}
	if rows := resetRowCount(t, ctx, admin, target); rows != 0 {
		t.Fatalf("refused issue stored %d rows", rows)
	}

	// A consented membership in a second household makes the target resettable.
	other := addHousehold(t, ctx, admin, "direct add consented other")
	otherAdmin := createLocalMember(t, ctx, admin, other, "direct_add_other_admin")
	if _, err := admin.Exec(ctx, `UPDATE household_memberships SET role='admin' WHERE user_id=$1::uuid`, otherAdmin); err != nil {
		t.Fatal(err)
	}
	addMembership(t, ctx, admin, target, other, household.RoleMember)
	// The owner must administer every household the target belongs to, so
	// the owner joins the other household as its admin.
	addMembership(t, ctx, admin, owner, other, household.RoleAdmin)
	valid, err := service.IssuePasswordReset(ctx, owner, house, target)
	if err != nil {
		t.Fatalf("issue with a consented membership: %v", err)
	}

	// The target leaves the consented household after the link was issued.
	// The remaining membership is the directly added one, so redeem must refuse.
	if _, err := admin.Exec(ctx, `DELETE FROM household_memberships WHERE user_id=$1::uuid AND household_id=$2::uuid`, target, other); err != nil {
		t.Fatal(err)
	}
	if _, err := service.RedeemPasswordReset(ctx, valid.Token, "a-new-long-passphrase"); !errors.Is(err, identity.ErrInvalidPasswordReset) {
		t.Fatalf("redeem after the consented membership left err=%v want invalid", err)
	}
	// The refused redeem left the credential untouched at its fixture version.
	assertCredential(t, ctx, admin, target, "hash:old-password-value", 1)
}

func TestPasswordResetDirectAddCancelNeedsFullAuthority(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	owner, target, house := passwordResetFixture(t, ctx, admin)
	clock := &passwordResetTestClock{at: time.Date(2026, 9, 2, 12, 0, 0, 0, time.UTC)}
	service := newPasswordResetService(t, app, clock)

	// The target has a consented membership elsewhere, so issue is allowed.
	other := addHousehold(t, ctx, admin, "cancel rule other")
	otherAdmin := createLocalMember(t, ctx, admin, other, "cancel_rule_other_admin")
	if _, err := admin.Exec(ctx, `UPDATE household_memberships SET role='admin' WHERE user_id=$1::uuid`, otherAdmin); err != nil {
		t.Fatal(err)
	}
	addMembership(t, ctx, admin, target, other, household.RoleMember)
	addMembership(t, ctx, admin, owner, other, household.RoleAdmin)
	if _, err := service.IssuePasswordReset(ctx, owner, house, target); err != nil {
		t.Fatalf("issue while the target's membership in house is still direct: %v", err)
	}
	// The membership in the URL household was added directly; the target
	// has a consented one elsewhere, so issue is allowed but cancel from the
	// marked household needs full reset authority (ADR 0029).
	markDirectlyAdded(t, ctx, admin, target, house)

	// The owner is a member of the other household only, so the owner is
	// not an admin of every target household and lacks full authority.
	if _, err := admin.Exec(ctx, `UPDATE household_memberships SET role='member' WHERE user_id=$1::uuid AND household_id=$2::uuid`, owner, other); err != nil {
		t.Fatal(err)
	}
	if err := service.RevokePasswordReset(ctx, owner, house, target); !errors.Is(err, identity.ErrPasswordResetNotPermitted) {
		t.Fatalf("cancel of a marked membership without full authority err=%v want not_permitted", err)
	}
	if outstandingResetRows(t, ctx, admin, target) != 1 {
		t.Fatal("refused cancel revoked the link")
	}

	// Full authority over every target household allows the cancel.
	if _, err := admin.Exec(ctx, `UPDATE household_memberships SET role='admin' WHERE user_id=$1::uuid AND household_id=$2::uuid`, owner, other); err != nil {
		t.Fatal(err)
	}
	if err := service.RevokePasswordReset(ctx, owner, house, target); err != nil {
		t.Fatalf("cancel with full authority: %v", err)
	}
	if outstandingResetRows(t, ctx, admin, target) != 0 {
		t.Fatal("permitted cancel left the link outstanding")
	}
}
