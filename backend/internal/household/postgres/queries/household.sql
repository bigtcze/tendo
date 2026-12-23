-- name: FindMemberHousehold :one
-- admin_count is the advisory navigation hint read in the same statement, so
-- the one snapshot covers both the viewer and the count.
SELECT h.id::text AS id, h.name, h.timezone, h.created_at, h.version, m.role AS viewer_role, m.version AS viewer_membership_version,
  (SELECT count(*) FROM household_memberships a WHERE a.household_id = h.id AND a.role = 'admin') AS admin_count
FROM households h
JOIN household_memberships m ON m.household_id = h.id
WHERE h.id = $1 AND m.user_id = $2;

-- name: ListMemberHouseholds :many
SELECT h.id::text AS id, h.name, h.timezone, h.created_at, m.role AS viewer_role, m.version AS viewer_membership_version
FROM households h
JOIN household_memberships m ON m.household_id = h.id
WHERE m.user_id=$1 AND ($2::uuid IS NULL OR h.id > $2)
ORDER BY h.id LIMIT $3;

-- name: ListAllHouseholdsForReminders :many
-- Every household with the facts the reminder schedule needs: the business
-- timezone and the creation time, which decides whether today already has a
-- digest run. Read by the reminder job only; no membership or content.
SELECT id::text AS id, name, timezone, created_at
FROM households
ORDER BY id;

-- name: ListCurrentMemberUserIDs :many
-- Current members of one household. A membership row is the only source of
-- recipients for household reminders.
SELECT user_id::text AS user_id FROM household_memberships
WHERE household_id = $1
ORDER BY user_id;
