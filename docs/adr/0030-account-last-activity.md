# ADR 0030: Recording an account's last activity

Status: accepted. Part of issue [#944](https://github.com/bigtcze/tendo/issues/944). Not in any release yet.

Builds on [ADR 0020](0020-instance-admin-household-accounts.md) (the instance administrator directory) and
[ADR 0028](0028-installation-login-rename.md) (the same unreleased schema line).

## Context

The instance administrator directory (`GET /api/v1/admin/accounts`) lists accounts so that an existing account can be
assigned to a household. An administrator cannot tell which accounts are in use or stale. The admin table in #944
needs a last-activity time, and that time is a personal fact about the account holder, so it needs a clear trust
boundary before any code records it.

## Decision

### What is recorded

- `user_accounts.last_activity_at timestamptz`, nullable. It holds only the latest value. It is not a history.
- It is written when a request authenticates successfully with the account's browser session cookie, or with an MCP
  bearer access token (ADR 0023). Both paths call the same single statement.
- A request that authenticates and is then refused by a later check still counts, because the account was genuinely
  present. For example, an account that must still complete onboarding is stamped on its authenticated request even
  though that request gets `403 onboarding_required`.
- A sign-in alone does not count. The sign-in creates the session, but activity is recorded only when that session is
  next used for an authenticated request.
- An MCP call counts in the same way as a browser request.

### What is never recorded

- A refused or unknown credential records nothing: no cookie or bearer that does not authenticate, and no token that
  is expired, revoked or malformed.
- Verification and lookup code paths are read-only. `SessionService.Lookup` and `MCPService.VerifyAccessToken` never
  write. The OIDC conflict probe that checks whether a session is already signed in calls `Lookup` directly and records
  nothing, because it is not a genuine authenticated action.
- Unauthenticated requests, health checks and anything that does not authenticate.

### Throttle and failure

- The write is one autocommit statement. It updates the row only when the stored value is NULL or older than one
  minute (`last_activity_at < now - interval '1 minute'`). A write within the minute is a no-op, so the column does not
  change on every request.
- The statement takes `FOR NO KEY UPDATE SKIP LOCKED`. A row another transaction holds is skipped and the write does
  not wait. Zero affected rows is a normal result.
- The write has its own short timeout (one second). It never delays or fails the request that already authenticated.
- A write failure does not refuse the request. It is recorded as the fixed fault class `account_activity` in the access
  log, unless the client cancelled, which is not a service fault.
- The stored value may therefore lag. A skipped, locked or failed write means the value can be a minute or more behind
  the account's real last request. It is an approximation, not an audit record.

### NULL and deletion

- NULL means the activity is unknown. It is the value for every account that existed before this migration, for an
  account that has never authenticated since, and for any account whose write has never succeeded.
- Anonymization of a deleted account (ADR 0022) sets the value to NULL in the same statement as the tombstone. A deleted
  account is never written again, because the write matches only a live row.

### Exposure

- The value is returned only as `lastActivityAt` on the instance administrator directory item (`DirectoryAccount`),
  as RFC3339 UTC or `null`.
- It is not returned by household member lists, session responses or MCP tools. An administrator may use it only to
  decide who to assign, never as an authorization input.

### Contract

- `GET` and `HEAD` requests remain side-effect free for the requested resource. The API contract
  (`.agents/API_CONTRACT.md`) carries one narrow exception: authenticating a request may update the caller's own
  last-activity time, with no effect on the requested resource, its version or the response.

### Migration

- Migration 041 adds the nullable column. It does not backfill, so existing accounts start NULL. Its Down drops the
  column, which discards the recorded times. Nothing else depends on them, and the next authenticated request
  repopulates them.
- The migration adds no index and no new grant. The serving role already has table `UPDATE` on `user_accounts`.

## Consequences

- Administrators can see which accounts are in use. The time is approximate by design, so no decision should depend on
  it being exact.
- The authentication paths now perform a write, bounded to at most one row per account per minute. Hot accounts
  generate few writes, and a locked row never delays a request.
- A deployment that is partly upgraded shows NULL for existing accounts until they next sign in. Operators should not
  read NULL as "never active".
