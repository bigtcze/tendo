-- +goose Up
-- #944 slice 1: the time of each account's most recent authenticated activity
-- (ADR 0030). Nullable: NULL means unknown. No backfill, so an existing account
-- stays NULL until its next authenticated request. The serving role already has
-- table UPDATE on user_accounts, so no grant is added.
ALTER TABLE user_accounts ADD COLUMN last_activity_at timestamptz;

-- +goose Down
-- Lossy by necessity: the recorded activity times are dropped. Activity is
-- refreshed on the next authenticated request, so nothing else depends on them.
ALTER TABLE user_accounts DROP COLUMN last_activity_at;
