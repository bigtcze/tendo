# ADR 0028: Renaming an SSO-only account's login

Status: accepted. Not in any release as of 2026-12-30.

Builds on [ADR 0016](0016-instance-administrator.md) (instance administrator grant),
[ADR 0020](0020-instance-admin-household-accounts.md) (lock order for instance-admin commands) and
[ADR 0022](0022-global-account-deletion.md). Login generation from an OIDC profile is in migration 038, the same
unreleased migration that adds this decision's audit table.

## Context

Accounts that sign in only through an identity provider receive a generated login when they are created (see
[Sign in with an identity provider](../admin/oidc.md#how-accounts-are-matched)). The generated login can be poor: it may
be a number suffix or `member-xxxxxxxx`. The only way to change it has been to delete the account and invite the
person again, which also loses the account identifier, the single sign-on binding and the memberships.

An installation administrator needs to change that login in place. The rename must not become a way to take over
another person's account, and it must not depend on names that a provider or a profile can claim.

## Decision

### Eligibility and authority

- Only an instance administrator may rename a login (`PATCH /api/v1/admin/accounts/{userId}`).
- Only a live account with **no local password** is renameable. An account that has a local password is refused with
  `409 login_not_renameable`, because that password would otherwise keep signing in under a name its holder never saw.
- An administrator may rename their own SSO-only account.
- Renaming never links, merges or matches accounts by name, and it never derives a login from an email address.

### Precondition and idempotence

The request carries `login` (the new login) and `currentLogin` (the login the caller last read). `currentLogin` is the
concurrency precondition:

- Stored login equals `login`: `200`, no change and no audit row. A replay is therefore safe.
- Stored login differs from `currentLogin`: `409 login_changed`, nothing changes.
- The new login does not match the login pattern: `422 invalid_format` on `login`.
- The new login is held by another live account: `409 login_unavailable`. The unique index `user_accounts_login_key`
  is the final authority.

### Locks

The rename follows the lock order of [ADR 0020](0020-instance-admin-household-accounts.md):

1. The installation grant is checked under `LockInstallationForInstanceAdmin` (a shared lock). An exclusive lock is not
   used, because ordinary instance-administrator commands share it.
2. The account row is locked with `FOR NO KEY UPDATE` (`LockRenameableAccount`). `FOR UPDATE` on `user_accounts` is not
   used, because it blocks foreign-key checks from other tables.

### What does not change

Only the login changes. The account identifier, the single sign-on binding, memberships, person names in each
household, sessions and the email address are all left as they are. A future sign-in through the same provider binds to
the same account and does not overwrite the renamed login.

### Audit

Migration 038 adds the append-only table `login_renames(id, user_id, actor_user_id, changed_at)`:

- No foreign key on `user_id`, so the record remains after the account is deleted.
- Neither the old nor the new login is copied into the audit table.
- `REVOKE ALL FROM PUBLIC`, and `GRANT SELECT, INSERT` to the runtime role only.

### Module boundaries

The household module owns the rename. `InstanceAdminCenter.RenameAccountLogin` (`internal/household/login_rename.go`) runs
on the instance-administrator transaction, like every other instance-administrator command, so the grant check, the
budget and the transaction options are the same as for the rest of the center. The identity module owns account data and
implements `AccountLoginRenamer`, which household receives through `InstanceAdminEffects`. Household does not import
identity.

### Interface

`DirectoryAccount.loginRenameable` is advisory: it tells the administration screen whether to offer the action. The
server checks renameability again under the lock.

## Consequences

- A repeated single sign-on after a rename resolves to the same account with the new login, verified by the regression
  test `TestLoginRenameRepeatSignInKeepsRename`.
- An administrator can fix a poor generated login without losing anything the account has.
- The audit table records who renamed which account and when, but not the names.
- Accounts with a local password keep their login. Changing those needs a separate decision, because the holder knows
  the old login.
