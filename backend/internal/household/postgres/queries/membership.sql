-- name: PhotoViewAccess :one
-- The household facts behind one profile photo visibility decision (ADR 0031).
-- shares_household: both accounts are current members of one household.
-- instance_admin: the actor holds a live instance-admin grant.
-- target_live: the photo's account is not deleted.
SELECT
  EXISTS (SELECT 1 FROM household_memberships a
    JOIN household_memberships t ON t.household_id = a.household_id
    WHERE a.user_id = sqlc.arg(actor_id)::uuid AND t.user_id = sqlc.arg(target_id)::uuid) AS shares_household,
  EXISTS (SELECT 1 FROM instance_admins g JOIN user_accounts u ON u.id = g.user_id
    WHERE g.user_id = sqlc.arg(actor_id)::uuid AND u.deleted_at IS NULL) AS instance_admin,
  EXISTS (SELECT 1 FROM user_accounts WHERE id = sqlc.arg(target_id)::uuid AND deleted_at IS NULL) AS target_live;

-- name: GetMembership :one
SELECT role FROM household_memberships WHERE user_id=$1 AND household_id=$2;

-- name: LockHouseholdForMembership :one
SELECT h.id FROM households h
WHERE h.id=$1 AND EXISTS (SELECT 1 FROM household_memberships m WHERE m.household_id=h.id AND m.user_id=$2)
FOR NO KEY UPDATE OF h;

-- name: AddInvitedMember :exec
INSERT INTO household_memberships(user_id, household_id, role, added_directly) VALUES($1, $2, 'member', false);

-- name: GetMembershipForInvitation :one
SELECT role FROM household_memberships WHERE user_id=$1 AND household_id=$2;

-- name: ListMembers :many
SELECT user_id::text AS user_id, role
FROM household_memberships
WHERE household_id=$1 AND ($2::uuid IS NULL OR user_id > $2::uuid)
ORDER BY user_id LIMIT $3;

-- name: MembershipExists :one
-- Reports whether the user is a current member of the household. Used by the
-- reminder job to recheck membership immediately before a send.
SELECT EXISTS (SELECT 1 FROM household_memberships WHERE household_id=$1 AND user_id=$2);
