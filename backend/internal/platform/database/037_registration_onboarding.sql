-- +goose Up
-- #901: public self-registration creates an account before any household
-- exists. This flag marks an account that still has to create its first
-- household through the registration onboarding route. While it is set, the
-- account may only read and end its session; every other API surface refuses it.
--
-- The default only backfills existing accounts as complete, and it stays on the
-- column: every row written by setup, invitation and OIDC paths keeps the
-- complete state unless the registration path sets it explicitly.
ALTER TABLE user_accounts ADD COLUMN registration_onboarding_pending boolean NOT NULL DEFAULT false;

-- +goose Down
-- Lossy by necessity: the pending marker is dropped. An account that was still
-- waiting to create its household becomes an ordinary account with no
-- household. Resolve pending accounts before downgrading.
ALTER TABLE user_accounts DROP COLUMN registration_onboarding_pending;
