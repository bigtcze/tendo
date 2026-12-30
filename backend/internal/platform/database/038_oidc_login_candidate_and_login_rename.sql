-- +goose Up
-- #938: a new OIDC account takes its login from verified profile claims. The
-- pending continuation carries only the derived base candidate (never the raw
-- names), so the account is created with that login when it is free. The
-- column is NULL for continuations that have no usable candidate and for rows
-- written before this migration; those keep the generated member- login.
ALTER TABLE oidc_pending_logins
 ADD COLUMN login_candidate text COLLATE "C" NULL
  CHECK (login_candidate IS NULL OR login_candidate ~ '^[a-z0-9][a-z0-9._-]{2,63}$');

-- #938 slice B: an instance administrator renames an existing account's login
-- (ADR 0028). Only accounts without a local password are renameable, and the
-- rename never touches the account ID, sign-in bindings, memberships or data.
-- Append-only audit of each actual rename: who renamed which account and when.
-- No login or email is copied. There is deliberately no foreign key on user_id,
-- so the row outlives any change to the account it describes.
CREATE TABLE login_renames (
 id uuid PRIMARY KEY DEFAULT uuidv7(),
 user_id uuid NOT NULL,
 actor_user_id uuid NOT NULL REFERENCES user_accounts(id),
 changed_at timestamptz NOT NULL
);
REVOKE ALL ON login_renames FROM PUBLIC;
GRANT SELECT, INSERT ON login_renames TO tendo;

-- +goose Down
-- Lossy by necessity: pending continuations lose their derived login candidate
-- and the next new account from them gets a generated member- login. The rename
-- audit is dropped with the table; the renamed logins themselves are kept.
DROP TABLE login_renames;
ALTER TABLE oidc_pending_logins DROP COLUMN login_candidate;
