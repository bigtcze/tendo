-- Email notification preferences and the verified notification address (#841).
-- Every write runs in a transaction that first locks the live account row FOR
-- NO KEY UPDATE (see LockLiveAccount), so a deleted account can never gain a row.

-- name: LockLiveAccount :one
-- The first lock of every notification write. No row means the account is
-- unknown or tombstoned and the request is unauthenticated.
SELECT id FROM user_accounts WHERE id=$1 AND deleted_at IS NULL FOR NO KEY UPDATE;

-- name: UpsertNotificationSettings :exec
-- The caller computes the complete next row and the version; this statement
-- only stores it.
INSERT INTO email_notification_settings(user_id, enabled, advance_reminder, language, address, address_verified_at, version, updated_at)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
ON CONFLICT (user_id) DO UPDATE SET enabled=EXCLUDED.enabled, advance_reminder=EXCLUDED.advance_reminder,
  language=EXCLUDED.language, address=EXCLUDED.address, address_verified_at=EXCLUDED.address_verified_at,
  version=EXCLUDED.version, updated_at=EXCLUDED.updated_at;

-- name: LockNotificationVerification :one
-- Confirmation locks the challenge row so that concurrent attempts serialize:
-- the attempt count is checked and incremented under this lock.
SELECT address, code_hash, created_at, expires_at, attempts FROM email_notification_verifications
WHERE user_id=$1 FOR UPDATE;

-- name: UpsertNotificationVerification :exec
-- A new challenge replaces any earlier one for the account, with zero attempts.
INSERT INTO email_notification_verifications(user_id, address, code_hash, created_at, expires_at, attempts)
VALUES ($1,$2,$3,$4,$5,0)
ON CONFLICT (user_id) DO UPDATE SET address=EXCLUDED.address, code_hash=EXCLUDED.code_hash,
  created_at=EXCLUDED.created_at, expires_at=EXCLUDED.expires_at, attempts=0;

-- name: IncrementNotificationVerificationAttempts :exec
UPDATE email_notification_verifications SET attempts=attempts+1 WHERE user_id=$1;

-- name: DeleteNotificationVerification :exec
DELETE FROM email_notification_verifications WHERE user_id=$1;

-- name: DeleteNotificationVerificationExact :execrows
-- Removes only the challenge this request created, so a send failure never
-- removes a newer challenge that a concurrent request stored.
DELETE FROM email_notification_verifications WHERE user_id=$1 AND address=$2 AND code_hash=$3;

-- name: DeleteExpiredNotificationVerifications :execrows
-- Opportunistic cleanup of other accounts' expired challenges. Rows locked by
-- a concurrent transaction are skipped; the batch is bounded by the caller.
DELETE FROM email_notification_verifications WHERE user_id IN (
  SELECT c.user_id FROM email_notification_verifications c
  WHERE c.expires_at <= $1 AND c.user_id <> $2
  ORDER BY c.expires_at LIMIT $3 FOR UPDATE SKIP LOCKED
);

-- name: ReadNotificationSnapshot :one
-- The whole notification state of a read in one statement, so the answer is one
-- snapshot: a concurrent confirmation cannot show neither the destination nor the
-- pending challenge. This is the only place the sign-in destination rule lives:
-- the account email proved by the configured issuer, with a live identity from
-- that issuer. #842 reuses this query. An empty issuer matches nothing. A row
-- missing for the account yields NULL columns, which read as defaults.
SELECT u.id AS live_user_id,
  s.enabled, s.advance_reminder, s.language, s.address, s.address_verified_at, s.version,
  v.address AS pending_address, v.expires_at AS pending_expires_at, v.attempts AS pending_attempts,
  COALESCE((SELECT ua.email::text FROM user_accounts ua
    WHERE NULLIF(sqlc.arg(issuer)::text, '') IS NOT NULL
      AND ua.id=u.id AND ua.email IS NOT NULL AND ua.email_verified_at IS NOT NULL
      AND ua.email_issuer=sqlc.arg(issuer)::text
      AND EXISTS (SELECT 1 FROM oidc_identities i WHERE i.user_id=ua.id AND i.issuer=sqlc.arg(issuer)::text)
  ), '')::text AS sign_in_email
FROM user_accounts u
LEFT JOIN email_notification_settings s ON s.user_id=u.id
LEFT JOIN email_notification_verifications v ON v.user_id=u.id
WHERE u.id=$1 AND u.deleted_at IS NULL;

-- name: DeleteAccountNotificationVerifications :exec
DELETE FROM email_notification_verifications WHERE user_id=$1;

-- name: DeleteAccountNotificationSettings :exec
DELETE FROM email_notification_settings WHERE user_id=$1;
