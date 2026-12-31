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
- It is written when a request authenticates successfully with the account's browser session cookie, with an MCP
  bearer access token (ADR 0023), or as the signed-in caller of a completed OIDC account link (`purpose=link`). These
  paths call the same single statement.
- An OIDC link callback that succeeds with an accepted session records the linked account. A sign-in callback
  (`purpose=login`) does not, because it creates a session rather than using one, and a refused or failed callback
  records nothing.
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

- Each authenticated request issues one autocommit `UPDATE`. The write is synchronous: the request waits for it, bounded
  by its own one-second budget. The throttle limits how often the row changes, not how often the statement runs. The
  statement updates the row only when the stored value is NULL or older than one minute
  (`last_activity_at < now - interval '1 minute'`), so a write within the minute matches no row and changes nothing.
  Every authenticated request still sends that statement.
- The statement takes `FOR NO KEY UPDATE SKIP LOCKED`. A row another transaction holds is skipped, and the statement
  does not wait on that lock. Zero affected rows is a normal result.
- The write has its own short timeout (one second). A slow or failed write cannot fail the request that already
  authenticated, but it can add up to that second of latency to it.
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
- It is not returned by household member lists, session responses or MCP tools. It is informational: it lets the
  instance administrator see when each account was last active (#944). It is never an authorization input.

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
- Every authenticated request now issues one statement, synchronous and bounded by the one-second budget. The
  row itself changes at most once per account per minute. A locked row is skipped without waiting on its lock, so the
  statement itself never blocks on that lock, but the request still pays the statement's round trip.
- An upgraded installation shows NULL for existing accounts until each one's next authenticated request. Operators
  should not read NULL as "never active".
