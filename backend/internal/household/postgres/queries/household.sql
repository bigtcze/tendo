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
