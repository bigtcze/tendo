-- +goose Up
-- #938: a new OIDC account takes its login from verified profile claims. The
-- pending continuation carries only the derived base candidate (never the raw
-- names), so the account is created with that login when it is free. The
-- column is NULL for continuations that have no usable candidate and for rows
-- written before this migration; those keep the generated member- login.
ALTER TABLE oidc_pending_logins
 ADD COLUMN login_candidate text COLLATE "C" NULL
  CHECK (login_candidate IS NULL OR login_candidate ~ '^[a-z0-9][a-z0-9._-]{2,63}$');

-- +goose Down
-- Lossy by necessity: pending continuations lose their derived login candidate
-- and the next new account from them gets a generated member- login.
ALTER TABLE oidc_pending_logins DROP COLUMN login_candidate;
