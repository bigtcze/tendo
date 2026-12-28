-- name: CreateRegisteredUser :one
-- A self-registered account starts with the onboarding obligation set. The flag
-- is cleared only by CompleteRegistrationOnboarding, in the same transaction
-- that creates the first household.
INSERT INTO user_accounts (login, registration_onboarding_pending) VALUES ($1, true) RETURNING id::text;

-- name: LockPendingOnboarding :one
-- Locks the account row for the onboarding transaction. A deleted account is
-- not found, so it cannot create a household.
SELECT login, registration_onboarding_pending FROM user_accounts WHERE id=$1 AND deleted_at IS NULL FOR NO KEY UPDATE;

-- name: ClearOnboardingPending :execrows
UPDATE user_accounts SET registration_onboarding_pending=false WHERE id=$1 AND registration_onboarding_pending;
