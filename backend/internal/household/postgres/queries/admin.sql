-- name: LockInstallationForInstanceAdmin :one
-- FOR SHARE: every instance-admin command takes the installation row in share
-- mode so a future grant revoke, which must take it FOR UPDATE, serializes with
-- in-flight commands (ADR 0020). Concurrent instance-admin commands do not
-- block each other.
SELECT setup_required FROM installation_state WHERE singleton = true FOR SHARE;

-- name: IsInstanceAdmin :one
-- Only a grant whose account is still live confers authority: a deleted account
-- must not authorise instance-admin commands even if a grant row were left.
SELECT EXISTS (
  SELECT 1 FROM instance_admins g JOIN user_accounts u ON u.id = g.user_id
  WHERE g.user_id = $1 AND u.deleted_at IS NULL
) AS granted;

-- name: LockHouseholdByID :one
-- The instance-admin grant replaces the membership gate, so the household row
-- is locked by its ID alone, in the same mode as LockHouseholdForMembership.
SELECT id FROM households WHERE id=$1 FOR NO KEY UPDATE;

-- name: HouseholdExists :one
SELECT EXISTS (SELECT 1 FROM households WHERE id=$1) AS present;

-- name: ListAllHouseholds :many
SELECT id::text AS id, name, timezone, created_at
FROM households
WHERE (sqlc.narg(after_id)::uuid IS NULL OR id > sqlc.narg(after_id)::uuid)
ORDER BY id LIMIT sqlc.arg(row_limit);

-- name: InsertAssignedMembership :one
INSERT INTO household_memberships(user_id, household_id, role, added_directly) VALUES($1, $2, $3, $4)
RETURNING version;

-- name: InsertHouseholdMemberAssignment :exec
INSERT INTO household_member_assignments(household_id,target_user_id,actor_user_id,role,actor_authority,assigned_at)
VALUES($1,$2,$3,$4,$5,$6);

-- name: InsertHousehold :one
-- The instance administrator creates the household empty and inserts its first
-- membership in the same transaction, so the at-least-one-admin invariant holds
-- from the first commit (ADR 0021).
INSERT INTO households(name, timezone, created_at) VALUES($1, $2, $3)
RETURNING id::text AS id, name, timezone, created_at, version;

-- name: InsertHouseholdCreation :exec
-- Scoped to (actor, key) for the installation. A concurrent duplicate creates
-- nothing: the actor/key unique violation is the race signal (ADR 0021).
INSERT INTO household_creations(household_id, actor_user_id, creation_key, request_fingerprint, created_at)
VALUES($1, $2, $3, $4, $5);

-- name: FindHouseholdCreation :one
-- Replay lookup: returns the household and stored fingerprint for the actor's
-- key. A different fingerprint means the key was reused for another intent.
SELECT h.id::text AS id, h.name, h.timezone, h.created_at, h.version, c.request_fingerprint
FROM household_creations c JOIN households h ON h.id = c.household_id
WHERE c.actor_user_id = $1 AND c.creation_key = $2;

-- name: GetHousehold :one
SELECT id::text AS id, name, timezone, created_at, version,
  (SELECT count(*) FROM household_memberships a WHERE a.household_id = households.id AND a.role = 'admin') AS admin_count
FROM households WHERE id = $1;
