-- name: FindLogin :one
-- A deleted account cannot sign in: its tombstone login is not found.
SELECT u.id::text AS user_id, u.login, COALESCE(u.default_household_id::text, '')::text AS default_household_id,
  EXISTS(SELECT 1 FROM instance_admins a WHERE a.user_id=u.id) AS instance_admin,
  u.registration_onboarding_pending AS onboarding_required,
  c.password_hash, c.credential_version
FROM user_accounts u JOIN local_credentials c ON c.user_id=u.id WHERE u.login=$1 AND u.deleted_at IS NULL;

-- name: LockCredentialForLogin :one
SELECT password_hash, credential_version FROM local_credentials WHERE user_id=$1 FOR SHARE;

-- name: MemberLogins :many
SELECT id::text AS user_id, login FROM user_accounts WHERE id = ANY($1::uuid[]);

-- name: PhotoByUserID :one
-- The stored photo pair of one configured-issuer identity. No row means no
-- identity; a NULL pair means no photo. The endpoint fetches the URL after this
-- read, outside any transaction.
SELECT picture_url, picture_revision FROM oidc_identities WHERE issuer=$1 AND user_id=$2;

-- name: PhotoRevisionsByUserIDs :many
-- The configured issuer's stored photo revision per account. A row exists only
-- for an identity with a photo; an account with no photo has no row.
SELECT i.user_id::text AS user_id, i.picture_revision AS revision
FROM oidc_identities i WHERE i.issuer=$1 AND i.user_id = ANY($2::uuid[]) AND i.picture_url IS NOT NULL;

-- name: SignInMethodsByUserIDs :many
SELECT u.id::text AS user_id,
  EXISTS(SELECT 1 FROM local_credentials c WHERE c.user_id=u.id) AS password,
  EXISTS(SELECT 1 FROM oidc_identities i WHERE i.user_id=u.id) AS oidc
FROM user_accounts u WHERE u.id = ANY($1::uuid[]);

-- name: DeleteExpiredSessions :exec
DELETE FROM user_sessions WHERE user_id=$1 AND expires_at <= $2;

-- name: CreateSession :one
INSERT INTO user_sessions(user_id,token_hash,created_at,expires_at,sign_in_method) VALUES($1,$2,$3,$4,$5) RETURNING id::text AS id;

-- name: FindActiveSession :one
SELECT s.id::text AS id, u.id::text AS user_id, u.login, COALESCE(u.default_household_id::text, '')::text AS default_household_id,
  EXISTS(SELECT 1 FROM instance_admins a WHERE a.user_id=u.id) AS instance_admin,
  u.registration_onboarding_pending AS onboarding_required,
  s.expires_at, s.sign_in_method
-- A session of a deleted account is inert even if a racing insert survived.
FROM user_sessions s JOIN user_accounts u ON u.id=s.user_id
WHERE s.token_hash=$1 AND s.expires_at>$2 AND u.deleted_at IS NULL;

-- name: DeleteSession :exec
DELETE FROM user_sessions WHERE token_hash=$1;

-- name: RecordAccountActivity :exec
-- The activity stamp of an authenticated request (ADR 0030). It does not wait on
-- a row another transaction holds: that row is skipped. A row written within the
-- last minute, or a deleted account, matches nothing. Zero rows is normal. The
-- subselect takes FOR NO KEY UPDATE, so it does not block session key shares.
UPDATE user_accounts SET last_activity_at = sqlc.arg(now)::timestamptz
WHERE id = (
  SELECT id FROM user_accounts
  WHERE id = sqlc.arg(user_id)::uuid AND deleted_at IS NULL
    AND (last_activity_at IS NULL OR last_activity_at < sqlc.arg(now)::timestamptz - interval '1 minute')
  FOR NO KEY UPDATE SKIP LOCKED
);

-- name: SetAccountDefaultHousehold :execrows
UPDATE user_accounts SET default_household_id=$2 WHERE id=$1;
