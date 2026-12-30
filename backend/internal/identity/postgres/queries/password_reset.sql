-- name: LockPasswordResetTarget :one
-- FOR NO KEY UPDATE serializes concurrent issuances for one target without
-- conflicting with the foreign-key KEY SHARE that inserting a session takes on
-- the same row. A plain FOR UPDATE would let reset issuance and a password
-- change deadlock (ADR 0018). A deleted account is not found: no reset is ever
-- issued against a tombstone.
SELECT id::text AS id, login FROM user_accounts WHERE id=$1 AND deleted_at IS NULL FOR NO KEY UPDATE;

-- name: FindUserLogin :one
-- A deleted account has no login to report: redemption answers it as an
-- invalid link (ADR 0022).
SELECT login FROM user_accounts WHERE id=$1 AND deleted_at IS NULL;

-- name: HasLocalCredential :one
SELECT EXISTS(SELECT 1 FROM local_credentials WHERE user_id=$1);

-- name: RevokeOutstandingPasswordResetsForTarget :execrows
UPDATE password_reset_tokens SET revoked_at=$2
WHERE target_user_id=$1 AND used_at IS NULL AND revoked_at IS NULL;

-- name: CreatePasswordReset :one
INSERT INTO password_reset_tokens(household_id,target_user_id,created_by_user_id,token_hash,created_at,expires_at)
VALUES($1,$2,$3,$4,$5,$6)
RETURNING id::text, household_id::text, target_user_id::text, created_by_user_id::text, created_at, expires_at, used_at, revoked_at;

-- name: FindPasswordResetByToken :one
SELECT id::text, household_id::text, target_user_id::text, created_by_user_id::text, created_at, expires_at, used_at, revoked_at
FROM password_reset_tokens WHERE token_hash=$1;

-- name: FindPasswordResetByTokenForUpdate :one
SELECT id::text, household_id::text, target_user_id::text, created_by_user_id::text, created_at, expires_at, used_at, revoked_at
FROM password_reset_tokens WHERE token_hash=$1 FOR UPDATE;

-- name: CompletePasswordReset :execrows
UPDATE password_reset_tokens SET used_at=$2
WHERE id=$1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > $2;

-- name: LockLocalCredential :one
SELECT password_hash, credential_version FROM local_credentials WHERE user_id=$1 FOR UPDATE;

-- name: OutstandingPasswordResetsByUserIDs :many
-- A link replaces the account-wide password, so it is reported whichever
-- household it was issued through, but only when its issuer currently
-- administers the household asking: any other link is void at redemption and
-- would disclose another household's activity (ADR 0017, #478).
SELECT t.target_user_id::text AS user_id, t.created_at, t.expires_at
FROM password_reset_tokens t
WHERE t.target_user_id = ANY($2::uuid[])
  AND t.used_at IS NULL AND t.revoked_at IS NULL AND t.expires_at > $3
  AND EXISTS (
    SELECT 1 FROM household_memberships a
    WHERE a.user_id = t.created_by_user_id AND a.household_id = $1 AND a.role = 'admin'
  );

-- name: MembershipAddedDirectly :one
-- The membership's consent mark (ADR 0029). Callers check membership first.
SELECT added_directly FROM household_memberships WHERE user_id=$1 AND household_id=$2;

-- name: HasConsentedMembership :one
-- At least one membership not added directly by a household admin (ADR 0029).
-- A target whose memberships were all added directly cannot be the subject of a new reset.
SELECT EXISTS(SELECT 1 FROM household_memberships WHERE user_id=$1 AND NOT added_directly);

-- name: PasswordResetPermitted :one
-- A reset replaces the target's global credential, so the actor must
-- administer every household the target belongs to, and only an instance
-- administrator may reset another instance administrator (ADR 0017).
SELECT
  NOT EXISTS (
    SELECT 1 FROM household_memberships t
    WHERE t.user_id = sqlc.arg(target_user_id)::uuid
      AND NOT EXISTS (
        SELECT 1 FROM household_memberships a
        WHERE a.user_id = sqlc.arg(actor_user_id)::uuid AND a.household_id = t.household_id AND a.role = 'admin'
      )
  )
  AND (
    NOT EXISTS (SELECT 1 FROM instance_admins i WHERE i.user_id = sqlc.arg(target_user_id)::uuid)
    OR EXISTS (SELECT 1 FROM instance_admins i WHERE i.user_id = sqlc.arg(actor_user_id)::uuid)
  ) AS permitted;
