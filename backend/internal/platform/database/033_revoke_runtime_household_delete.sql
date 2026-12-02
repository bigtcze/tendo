-- +goose Up
-- #458 A1: the runtime role no longer deletes households.
--
-- 001_setup granted the runtime role DELETE on households, but no application
-- path deletes a household. A foreign key's ON DELETE CASCADE runs with the
-- table owner's rights, so that one grant let the runtime role remove a whole
-- household together with its members, people and things, items, completion
-- history, invitations, reset links and the append-only audit tables
-- (household_role_changes, household_member_removals,
-- household_member_assignments, household_creations), none of which it can
-- delete from directly. Revoking it keeps history deletion out of reach of the
-- serving role, as docs/admin/backup-restore.md states.
--
-- Privileges only: no table, column or row changes, so an upgrade keeps every
-- row byte for byte. The other 001 grants stay: the app deletes memberships,
-- and the OIDC sign-in flow discards a just-created account, so the runtime
-- role keeps DELETE on user_accounts. That delete cannot reach history: item
-- completions, invitations and every audit table reference user_accounts
-- without ON DELETE, so an account with history is refused (23503).
REVOKE DELETE ON households FROM tendo;

-- +goose Down
-- Restores the version 32 grant exactly. No row changes.
GRANT DELETE ON households TO tendo;
