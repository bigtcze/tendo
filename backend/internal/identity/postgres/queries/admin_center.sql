-- name: LockAssignableAccount :one
-- Same lock as invitation acceptance (LockUserForInvitation): an instance-admin
-- assignment and an acceptance or removal of the same account serialize on the
-- account row without conflicting with session foreign-key key shares. A
-- deleted account is not found, so it is never assignable.
SELECT login FROM user_accounts WHERE id=$1 AND deleted_at IS NULL FOR NO KEY UPDATE;

-- name: LockAssignableAccountByLogin :one
-- Direct household-admin add (ADR 0029): resolves the login exactly as sign-in
-- matches it and locks the row in the same statement. Deleted and
-- onboarding-pending accounts are not found, like unknown logins.
SELECT id::text AS id FROM user_accounts
WHERE login = sqlc.arg(login)::text AND deleted_at IS NULL AND NOT registration_onboarding_pending
FOR NO KEY UPDATE;

-- name: SetDefaultHouseholdIfUnset :exec
-- An assignment never moves an existing navigation hint.
UPDATE user_accounts SET default_household_id = sqlc.arg(household_id)::uuid
WHERE id = sqlc.arg(user_id)::uuid AND default_household_id IS NULL;

-- name: LockRenameableAccount :one
-- The rename's account lock (ADR 0028), FOR NO KEY UPDATE as in the other
-- identity admin locks: a session insert takes KEY SHARE here and must not be
-- blocked. Reads the login and whether a local password exists; a deleted
-- account is not found.
SELECT login, EXISTS(SELECT 1 FROM local_credentials c WHERE c.user_id = user_accounts.id) AS has_password
FROM user_accounts WHERE id = sqlc.arg(user_id)::uuid AND deleted_at IS NULL FOR NO KEY UPDATE;

-- name: RenameAccountLogin :execrows
-- Only the login changes: the account ID, sign-in bindings, memberships and
-- data keep their identity. A taken login is the user_accounts_login_key
-- violation, which the adapter maps to login_unavailable.
UPDATE user_accounts SET login = sqlc.arg(login)::text
WHERE id = sqlc.arg(user_id)::uuid AND deleted_at IS NULL;

-- name: InsertLoginRename :exec
-- Append-only audit of one actual rename (migration 038): who renamed which
-- account and when. No login or email is copied.
INSERT INTO login_renames(user_id, actor_user_id, changed_at)
VALUES(sqlc.arg(user_id)::uuid, sqlc.arg(actor_user_id)::uuid, sqlc.arg(changed_at)::timestamptz);

-- name: ListDirectoryAccounts :many
-- Keyset on (lower(login), id), served by user_accounts_lower_login_id_idx.
-- The search pattern arrives already escaped for LIKE with backslash.
-- Deleted accounts are excluded: the tombstone login is not a directory entry.
-- login_renameable is true for an account without a local password (ADR 0028).
-- instance_admin is true for a live account that holds the instance-administrator grant (ADR 0020).
-- last_activity_at is the latest authenticated activity (ADR 0030), NULL when unknown.
SELECT id::text AS id, login,
  NOT EXISTS(SELECT 1 FROM local_credentials c WHERE c.user_id = user_accounts.id) AS login_renameable,
  EXISTS(SELECT 1 FROM instance_admins g WHERE g.user_id = user_accounts.id) AS instance_admin,
  last_activity_at
FROM user_accounts
WHERE deleted_at IS NULL
  AND (sqlc.arg(pattern)::text = '' OR lower(login) LIKE '%' || lower(sqlc.arg(pattern)::text) || '%' ESCAPE '\')
  AND (sqlc.narg(after_id)::uuid IS NULL OR (lower(login), id) > (lower(sqlc.arg(after_login)::text), sqlc.narg(after_id)::uuid))
ORDER BY lower(login), id
LIMIT sqlc.arg(row_limit);
