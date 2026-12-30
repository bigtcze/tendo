-- name: LockHouseholdForUpdate :one
-- FOR NO KEY UPDATE (ADR 0019 step 2): an update of name or timezone changes no key
-- a foreign key references, so it does not block key-share inserts. Returns the
-- version the update compares against.
SELECT version FROM households WHERE id = $1 FOR NO KEY UPDATE;

-- name: UpdateHousehold :one
-- Runs after the caller's authority is established and the household row is
-- locked (see household_lifecycle.go). A NULL argument leaves that column as it
-- is, so a name-only, timezone-only or combined update is one committed write
-- with one version bump. Memberships and every other row are untouched. The
-- stored timezone is only the household's zone; no due date or timestamp is
-- rewritten. admin_count is the advisory count after the update, returned for
-- the PATCH response.
UPDATE households
SET name = COALESCE(sqlc.narg('name')::varchar(100), name),
    timezone = COALESCE(sqlc.narg('timezone')::varchar(128), timezone),
    version = version + 1
WHERE id = sqlc.arg('id')
RETURNING id::text AS id, name, timezone, created_at, version,
  (SELECT count(*) FROM household_memberships a WHERE a.household_id = households.id AND a.role = 'admin') AS admin_count;

-- name: DeleteHouseholdPermanently :exec
-- The only path that removes a household (migration 034). The runtime role has
-- no DELETE on households; the function runs with the migrator's rights and
-- performs every check under the locks it takes.
SELECT public.delete_household(
  sqlc.arg(household_id)::uuid, sqlc.arg(actor_id)::uuid, sqlc.arg(authority)::text,
  sqlc.arg(expected_version)::bigint, sqlc.arg(deleted_at)::timestamptz);

-- name: CountHouseholds :one
-- Advisory deletability: a household is deletable only while another exists.
-- The function re-counts under its locks before it deletes.
SELECT count(*) FROM households;
