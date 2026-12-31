# ADR 0023: MCP OAuth grant store

Status: accepted

Builds on [ADR 0018](0018-local-password-change-and-cli-reset.md),
[ADR 0019](0019-household-membership-removal.md) and
[ADR 0022](0022-global-account-deletion.md). Issue #456 introduced per-user MCP
OAuth; Issue #457 added administrator and user control over MCP access. This ADR
states the decisions in force, organized by topic. Endpoint fields and error
codes are in [`api/openapi.yaml`](../../api/openapi.yaml); settings are in
[`docs/admin/configuration.md`](../admin/configuration.md). The table at the end
maps the slice labels of this ADR that the repository still cites to their sections.

## Context

SECURITY "MCP (per-user OAuth, V5)" requires per-user OAuth with PKCE,
short-lived audience-bound access tokens, refresh rotation, revocation and
replay protection, re-evaluated on every request. ADR 0022 requires account
deletion to erase the account's MCP credentials before the deletion record.
A password change, an admin reset and the operator CLI reset must sign the
account out everywhere (ADR 0018), and an MCP token is a sign-in.

The Go MCP SDK only provides the client side and resource-server token
verification. A general OAuth framework (for example fosite) would add a large
surface for the few flows Tendo needs, against SECURITY "no speculative identity
framework".

## Decision summary

- **A hand-written minimal authorization server** in `internal/identity`
  (`MCPService`). Public clients only (`token_endpoint_auth_method=none`), the
  authorization code grant with PKCE `S256` only, and the refresh token grant.
  There is no implicit, password or client credentials grant, and no `plain`
  PKCE.
- **Issuer and resource.** The issuer is `TENDO_PUBLIC_URL` and the protected
  resource is `<TENDO_PUBLIC_URL>/mcp`. The RFC 8707 `resource` parameter, when
  present, must equal the configured resource exactly; an absent one defaults to
  it. Every code, grant and token is bound to that resource.
- **Secrets are digested.** Codes, access tokens, refresh tokens, consent handles
  and browser bindings are 32 random bytes, base64url without padding (43
  characters). Only their digests are stored, using the installation's
  `TENDO_TOKEN_DIGEST` algorithm (SHA-256 by default, or SHA3-256), the same
  digest sessions use. Plaintext is returned once and never logged.
- **Grant at exchange.** Approving consent stores only a code carrying user,
  client, scopes, resource, PKCE challenge and redirect URI. The grant is created
  when the code is redeemed, and the code keeps `issued_grant_id`.
- **Replay revokes the grant.** Presenting a used code revokes the grant it
  issued (`code_reuse`). Presenting a consumed refresh token revokes its grant
  (`replay`). Every refusal is the same `invalid_grant`.
- **Enforcement is re-read on every request.** The installation switch, the
  account and user policy and the grant are read from the database on every
  verification, exchange, refresh and consent decision. Nothing is cached. A
  revocation, deletion or policy change takes effect on the next request.
- **Pausing is not revoking.** Turning an account, user or installation switch
  off pauses access; it never revokes a grant. Revocation stays an explicit
  action.
- **Household access is not a policy term.** Every tool call goes through the
  canonical services, which check live membership.

## Grant store and token model

### Lifetimes

| Item | Lifetime |
| --- | --- |
| Authorization code | 60 seconds, single use |
| Access token | 10 minutes (`MCPAccessTokenLifetime`, `mcp_oauth.go`) |
| Refresh token | Rotated on every use; 30 days idle |
| Grant | 90 days absolute; no token outlives its grant |
| Pending consent request | 5 minutes (`MCPAuthorizationRequestLifetime`, `mcp_authorize.go`) |
| Registered client without a grant or code | Deleted after 24 hours |

The access-token lifetime is the code constant. The migration 028 CHECK allows
`expires_at <= created_at + interval '1 hour'`, which is looser; the constant is
the rule. Lifetime CHECKs use fixed-length intervals (`'2160 hours'` for the
grant, `'10 minutes'` for codes and requests) rather than `'90 days'`, because
day arithmetic on `timestamptz` follows the session TimeZone, and a daylight
saving change would shorten the limit by an hour.

### Tables and grants

- `mcp_clients`: registered public clients (see "Client registration").
- `mcp_authorization_requests`: pending consent, with digests of the handle and
  binding only (migration 030). The runtime role has `SELECT`, `INSERT` and
  `DELETE`, and no `UPDATE`.
- `mcp_authorization_codes`, `mcp_access_tokens`, `mcp_refresh_tokens`: secret
  rows, deleted when their grant ends.
- `mcp_grants`: one row per grant. A revoked grant keeps its row with
  `revoked_at` and `revoke_reason`; its codes and token rows are deleted, so a
  revoked grant holds no secret.
- `mcp_grant_events`: append-only. It records creation and every revocation with
  its cause, a client snapshot and the human actor (empty for the CLI and for
  automatic revocations). It is the only grant audit.
- `mcp_installation_policy` and `mcp_account_policies`: see "Access policy and
  enforcement".
- `mcp_policy_events`: append-only policy audit (see "Audit").

Codes, access tokens, refresh tokens, consent handles and browser bindings are
stored only as digests. Consumed
refresh digests are kept until the grant ends, so replay of a rotated token is
still detected while the grant is live.

### Revocation

- **Causes.** `user`, `password_change`, `admin_reset`, `cli_reset`,
  `account_deletion`, `replay`, `code_reuse`, `client` (RFC 7009 revocation by
  the holding client, added by migration 030), and `admin` (an instance
  administrator's revocation, added by migration 032).
- **Account-wide revocation.** `CredentialReplacementTransaction.ReplaceLocalPassword`
  revokes every grant of the account after it deletes the sessions, so
  self-service change, admin reset redemption and the CLI reset all end MCP
  access. Account deletion does the same in `EraseAccountAccess`, after the
  credential and sessions and before the deletion record and tombstone. An
  account without a local password still loses its MCP grants on deletion.
- **No history of secrets.** A revoked grant's secrets are deleted in the same
  transaction, so a revoked grant holds no secret.
- **Revocation never fails on time.** `revoked_at`, `used_at` and `consumed_at`
  are clamped to the row's `created_at` in SQL with `GREATEST`. Callers truncate
  their clock (password replacement to the second), read it before lock waits,
  or run on another instance with a skewed clock. A `revoked_at >= created_at`
  CHECK must never roll back a password replacement, an account deletion or a
  code-reuse revocation.
- **Code redemption window.** Exchange and refresh read the clock before their
  lock waits, so a code may be redeemed up to one lock wait past its 60-second
  expiry. This is accepted.

## Lock order

Every MCP write runs at `READ COMMITTED` (`postgres/mcp_grants.go`) with
explicit row locks, never `REPEATABLE READ`. Locks are taken in the ADR 0019
global order, which this ADR extends. The step numbers below are this ADR's own:
they number the MCP steps for this ADR and differ from the numbering of ADR 0019,
which places MCP last (its step 8). Code comments that cite "the ADR 0023 order"
refer to this list. The "amendment 8" in
`backend/internal/identity/mcp_admin_grants.go` refers to the order of the
administration commands in "Administration commands" below.

1. **`installation_state`** `FOR SHARE`, for the installation-policy writes and
   the administrator commands (see "Administration commands"). Account deletion
   takes `installation_state` `FOR UPDATE` before the account row
   (`household/account_deletion.go`), so an administrator write meets a
   deletion there.
2. **`user_accounts`**: issuance (code, exchange, refresh), the consent decision
   and the owner's policy writes take the live account `FOR SHARE`
   (`LockLiveMCPAccount`, `queries/mcp_grants.sql`), which conflicts with
   deletion's `FOR NO KEY UPDATE`. An issuance waiting on a deletion then finds
   the account deleted, and a deletion waiting on an issuance erases what it
   committed.
3. **`local_credentials`**: issuance and an administrator's revocation take the
   row `FOR SHARE` (`ShareLocalCredential`, `queries/mcp_grants.sql`), which
   conflicts with a password replacement's `FOR UPDATE`, so each grant ends with
   exactly one revocation event. The owner's policy writes skip this step
   (`mcpPolicyTx.LockLiveAccount`, `postgres/mcp_policy.go`), because a
   policy write has nothing to serialize with a password replacement.
4. **`user_sessions`**: code issuance reads the approving session, which must
   still exist. The read takes no lock, so a code may be issued from a session
   deleted milliseconds earlier. That session approved the consent, so this is
   accepted. Password replacement and deletion still serialize through steps 2
   and 3.
5. **`mcp_clients`**: authorization and code issuance read the client
   `FOR KEY SHARE` before they insert a pending request or a code. The retention
   sweep deletes a client only `FOR UPDATE SKIP LOCKED`, so it skips a client an
   issuance holds rather than orphaning a code being inserted.
6. **`mcp_authorization_requests`**: the consent decision consumes the request
   with `DELETE ... RETURNING` after the client lock.
7. **`mcp_authorization_codes`**, then **`mcp_grants`**, then
   **`mcp_access_tokens` / `mcp_refresh_tokens`**. Refresh locks the grant's used
   codes (`LockMCPGrantCodes`, `FOR UPDATE`) before the grant row, because
   revoking the grant deletes them.

Every MCP path reaches an MCP row only after its account lock, so the account
and credential locks serialize issuance with deletion and with password
replacement. Locks that ADR 0019 takes earlier (`households`, advisory locks,
invitations) are never taken by an MCP issuance, verification or owner path. The one
exception is the household permission write, which takes the `households` row lock
(step 2) as described below.

**Household permission writes (#942).** `PUT /api/v1/households/{householdId}/mcp-permissions`
is the one MCP-table write that takes a household lock. It runs in the ADR 0019
order for `households` (step 2) and takes no account, credential or grant lock:
`households FOR NO KEY UPDATE` through the caller's membership
(`LockHouseholdForMCPMembership`), then the live membership role
(`GetHouseholdMembershipRole`, the `household.RequireAdmin` protocol), then the
`mcp_household_policies` row with a version guard. A non-member is `404`, a member
who is not an administrator is `403 admin_required`, and both are decided under the
lock. An issuance, verification or owner path never takes this lock, so the
household write cannot deadlock with them.

**Instance-administrator household writes (#943).** `GET` and `PUT
/api/v1/admin/households/{householdId}/mcp-permissions` take the same household
values without membership. They take `installation_state FOR SHARE`, then
`households FOR NO KEY UPDATE` by ID alone (`LockHouseholdByID`), then the
`mcp_household_policies` row. The instance-administrator grant is re-checked
inside the transaction. An unknown household is `404`. A change appends one
`mcp_policy_events` row, with the administrator as actor. The event records the
actor only: it does not record that the instance-administrator grant, rather than
household membership, authorized the write.

**Policy reads.** Issuance, exchange, refresh and the consent decision read
`mcp_installation_policy` and `mcp_account_policies` without a lock, after the
account lock and before any MCP row is written. Verification reads them in its
single statement.

**Administration commands.** An instance administrator's policy write or
revocation of another account's grant is the one MCP path that starts earlier in
the order: `installation_state` `FOR SHARE`, the live instance-administrator
check, the target `user_accounts` row, then the policy row `FOR UPDATE` or the
grant. Such a command never takes a lock an issuance path holds before its
account lock, so the two cannot deadlock.

## Client registration

### Registration policy

- A registration has 1 to 5 redirect URIs. One invalid URI refuses the whole
  registration. Duplicates are refused. Each URI is at most 2048 bytes, uses only
  RFC 3986 characters, has no `*`, `#` or userinfo, and round-trips through
  `net/url` byte for byte. The stored and returned value is the registered
  string.
- `https` may use any port and any host except Tendo's own host. A self-redirect
  would hand the code back to Tendo.
- `http` is accepted only for the exact hostnames `127.0.0.1`, `[::1]` and
  `localhost` (lowercase, no trailing dot), with any port or none (RFC 8252
  loopback). Loopback matching is port-insensitive (see "Redirect matching").
- Private-use schemes are lowercase, hierarchical (`scheme:/path` or
  `scheme://host/...`), have no port, and are not on a denylist: `javascript`,
  `data`, `file`, `blob`, the browser and intent schemes, and the `chrome` and
  `ms-` prefixes. The scheme pattern is `^[a-z][a-z0-9+.-]{1,63}$`.
- `client_name` is trimmed and NFC-normalized, then measured. Control (Cc),
  format (Cf), and line or paragraph separator (Zl, Zp: U+2028, U+2029)
  characters are refused, which blocks right-to-left overrides, zero-width
  characters, and line breaks that disguise a consent prompt. It is 1 to 100
  code points after normalization. An absent or empty name becomes `MCP client`.
- The metadata decoder ignores unknown keys, accepts one object of at most 16 KiB,
  requires valid UTF-8, and refuses duplicate keys and wrong JSON types. Keys are
  matched exactly, so a registration without `redirect_uris` is refused.
- `scope` is ignored and the response scope is `tendo:read tendo:write`. Any
  `token_endpoint_auth_method` is answered with `none`. A non-empty
  `grant_types` must contain `authorization_code`, and the response lists
  `authorization_code` and `refresh_token`. A non-empty `response_types` must contain
  `code`, and the response lists `code`.

### Cap and residual risk

Registration is unauthenticated. The cap counts only clients that hold no grant
(1000). Once the cap is reached, registration is refused, not queued, with 503
`temporarily_unavailable` and no `Retry-After`. A storage fault answers the same 503
and is recorded as the fault class `mcp_register`. The cap is soft under
concurrency: two registrations at the boundary may both succeed.
The sweep may delete a client 24 hours after its creation, unless it has a grant, an
authorization code or a pending authorization request
(`MCPGrantlessClientLifetime`, `identity/mcp_client.go`). A client that is
unauthorized for 24 hours must register again, because its row may have been swept.
A determined client can still
fill the cap every day. The residual denial-of-service risk is accepted and is
bounded by the request limiters (see "Limits"), which slow a flood but do not
prevent a determined client from filling the cap each day.

## Authorization, consent and redirect matching

### Pending consent

- `/oauth/authorize` reads no cookie and never redirects to the client. While MCP is
  off it answers the unknown-path 404 (see "Operator and installation switches").
  Every other outcome is `303` to `/connect#request=<handle>` or `/connect#error=<code>`,
  including a registered redirect URI with a bad `code_challenge`. An error goes
  to the client's redirect URI only after the human decides (the decision's
  `redirectTo`). This keeps Tendo from being an open redirector (RFC 9700
  section 4.11.2). Its responses carry `Cache-Control: no-store` and
  `Referrer-Policy: no-referrer`.
- A valid request is stored for 5 minutes. Only the digests of the 43-character
  handle and of a browser binding are stored. The handle goes to the SPA in the
  URL fragment. The binding goes to the browser in a cookie that is `HttpOnly`,
  `SameSite=Lax`, `Secure` on HTTPS, `Max-Age=300`, and scoped to
  `/api/v1/mcp/authorization-requests/<handle>`, so parallel consents do not
  collide. The cookie name is `__Secure-tendo_mcp_consent` on HTTPS and
  `tendo_mcp_consent` otherwise (`mcp_authorize.go`).
- Reading or deciding a request needs both the handle and the binding, compared
  by digest equality in SQL. A mismatch answers the same 404 as an unknown,
  expired or consumed request. A leaked handle alone cannot be approved from
  another browser.
- The cookie uses `__Secure-`, not `__Host-`, because `__Host-` requires
  `Path=/`. A sibling subdomain could therefore plant a binding cookie. That gains
  an attacker nothing over sending the victim an ordinary authorize link, so the
  residual risk is accepted.
- Authorization runs in one transaction: client `FOR KEY SHARE`, then the
  redirect match, then the INSERT. A foreign-key failure (the sweep won) is
  `invalid_client`.
- The decision locks the account and checks the approving session (lock steps 2
  and 4), reads the client `FOR KEY SHARE`, then consumes the request with
  `DELETE ... RETURNING`. Approval and denial both consume it, so of two
  concurrent decisions exactly one wins and at most one code exists. A refusal
  rolls back and consumes nothing.
- Expired requests answer 404 and are left to the sweep step
  `authorization_requests_expired`, which runs before `grantless_clients`. The
  client sweep keeps a client that has a pending request.
- The consent screen lists the requested scopes intersected with the account's
  allowed scopes. The decision still reads the policy again under the lock and
  issues requested ∩ allowed-now ∩ the scopes the screen sent (see "Consent
  screen").
- **Blocked consent.** When nothing requested is allowed, the approval is
  answered like a denial (`access_denied`).
- `IssueAuthorizationCode` (`backend/internal/identity/mcp_oauth.go`) has no HTTP
  caller. Production codes come only from the consent decision. It is kept as the
  direct issuance seam the tests use. It applies the same policy and answers
  `ErrMCPAccessDenied` where the decision redirects with `access_denied`.

### Redirect matching

One matcher, `MCPRedirectURIMatches`, serves authorization, the decision and code
issuance. A registered URI matches by byte equality. Otherwise only an `http`
loopback URI matches, with a byte-equal host (`localhost` never equals
`127.0.0.1`), path and query, and any port on either side (RFC 8252 sections 7.3
and 8.3). The token endpoint still requires the presented `redirect_uri` to equal
the one the code was issued for.

### Parameters

- Unknown parameters are ignored. A repeated recognized parameter is
  `invalid_request`; a repeated `resource` is `invalid_target`.
- An absent `resource` means the configured resource. Any other value must equal it
  exactly, else `invalid_target`. An empty `resource` counts as absent at
  `/oauth/authorize` and is `invalid_target` at `/oauth/token`.
- `code_challenge_method` must be present and `S256`. The exchange checks the
  verifier with `pkceS256Matches`.
- An empty `scope` counts as absent (both Tendo scopes). Unknown scopes are
  dropped and the known ones granted. An empty result is `invalid_scope`.
- `state` is optional, at most 1024 printable ASCII bytes.
- The token and revocation endpoints read parameters from the body only, take
  `application/x-www-form-urlencoded` with optional parameters such as `charset`,
  bound the body to 8 KiB, and never read or set a cookie. They use the
  canonical-authority check, a CORS policy of any Origin without credentials, and
  `CrossOriginRoute` exemptions (see "Discovery and cross-origin rules").

### Consent screen

- `/connect` is an ordinary SPA document with the same CSP (`frame-ancestors
  'none'`, `webui.go`) and `X-Frame-Options: DENY` (`webui.go`). Its
  `Referrer-Policy` is `same-origin` as every SPA response (`webui.go`). It is
  sent with `Cache-Control: no-cache` (`webui.go`), so the browser revalidates it.
  `TestConsentPageCannotBeFramed` (`webui_test.go`) pins these headers on `/connect`.
- The consent SPA route `/connect` is not under `/oauth/`, `/mcp` or `/.well-known/`.
  The reserved prefixes are `/api`, `/health`, `/mcp`, `/oauth` and `/.well-known`
  (`backend/internal/platform/httpx/server.go`), so `/connect` is served by the SPA.
- The fragment is read once and removed from the address bar. It holds exactly
  one key: `request` (43 base64url characters) or `error` (a fixed set of codes).
  Anything else is an invalid request. Fragment text is never shown.
- The handle is kept in memory and in `sessionStorage` (`tendo.mcpConnect`) for at
  most 5 minutes (`MAX_AGE_MS`, `connectEntry.ts`), so a reload or an
  identity-provider round trip keeps it. The handle is useless without the
  `HttpOnly` binding cookie, so this adds no exposure. The stored entry is
  revalidated on every read.
- Return after sign-in is restricted to `/connect` plus a handle matching the
  handle pattern. Only the sign-in action started from the `/connect` sign-in
  screen, or a session that ended on the consent page, sets the return flag. A
  successful sign-in consumes it once and opens `/connect`. On boot it is consumed
  only at `/`, `/login` and `/connect`. A sign-in started anywhere else, and a plain
  sign-out, drop the
  stored entry. A signed-out visit to `/connect` without a usable stored request
  shows the problem state, not a sign-in. If the stored entry expires while the
  sign-in form is open, the sign-in ends on Home without a message, and the app has
  to start again.
- The page shows the client name marked as unverified, and the redirect target:
  the punycode host name for https, "an app on this computer" for loopback, and
  "an app on this device" plus the scheme for a private-use scheme (RFC 8252
  section 8.6). It also shows "signed in as" with a sign-out that returns to the
  `/connect` sign-in screen.
- Allow is never focused automatically and is enabled only after the page has
  been visible and focused for one second (`ALLOW_DELAY_MS = 1000`,
  `useConnectConsent.ts`). Losing visibility or focus restarts the delay,
  against click-jacking through pop-ups and double clicks.
- A decision is sent at most once. The browser follows `redirectTo` only when it
  extends the registered redirect URI from the request (loopback port ignored)
  and is not a script-capable scheme. Then the page shows a final "returning to
  the app" state that never offers the buttons again.
- **Some allowed.** The card lists what Allow grants, then, muted and apart, what
  the app asked for but will not get.
- **None allowed (the blocked state).** The heading says the app cannot be
  connected, and the card says why: the account does not allow what the app
  requested. It lists what the app asked for, keeps the
  destination (without the private-scheme Allow warning) and offers **Not you?
  Sign out** and one button, **Back to the app**, which sends `deny`. Allow is
  never rendered or armed, and the hook refuses `approve` for a blocked request.
  A failed answer keeps the button and shows the decision alert.
- The blocked hint says that the person can allow the permissions under AI apps in
  Account settings, and to restart the connection from the app. It is the same text
  for everyone. It names no maximum, since no level is a ceiling.
- The blocked card shows no expiry line. Back after the 5-minute request expired
  shows the expired state, and the app receives no `access_denied`; the app's own
  flow times out, as for any abandoned consent.
- **Decision `scopes`.** `GET /api/v1/mcp/authorization-requests/{handle}` returns
  `allowedScopes`: the requested scopes that the stored policy allows the signed-in
  account now (installation, administrator, household and own settings, resolved per
  scope as in "Effective rights"). It is never wider than
  the request, and it is empty when nothing is allowed. It is display only. The
  decision reads the policy again under the account lock, so a narrower policy at the
  decision wins over the screen. The screen trusts `allowedScopes` only for requested
  scopes.
- The decision body takes an optional `scopes`: one or two distinct known scopes.
  Empty, unknown or repeated is 400. An approval issues requested ∩ allowed-now ∩
  `scopes`, so a policy widened between the view and Allow grants nothing the person
  did not see. The screen sends the `allowedScopes` it showed, and only on approval. A
  body without `scopes` keeps the requested ∩ allowed-now answer, so the field is
  backward compatible.

## Token, refresh and revocation

### Code exchange

- The exchange takes the account lock, then the code `FOR UPDATE`, then the grant,
  then the effective scopes from the policy (`exchangeLocked`).
- A code presented a second time revokes the grant it issued (`code_reuse`), and
  that revocation commits even though the request fails with `invalid_grant`.
- The exchange refuses with `invalid_grant` while the account or user is off or no
  consented scope is allowed. The code is left unused and expires on its own.
- The response's `scope` names the effective scopes. The grant keeps the consented
  set.

### Refresh

The refresh order is fixed:

1. Lock the account, the grant's used codes, the grant and the refresh token.
2. **Replay detection first.** A consumed refresh token revokes its grant
   (`replay`), and that revocation commits. A replayed token still revokes even if
   the policy has since been switched off.
3. **Policy next.** The installation switch, the account and user switches and the
   effective scopes are checked before the `scope` parameter. An installation
   switched off answers the disabled 404 whatever scope the client sent. Refusal
   here leaves the token unconsumed, so a paused grant refreshes again once
   re-enabled.
4. **The `scope` parameter.** A present `scope` must equal, as a set, either the
   grant's consented scopes or the effective scopes the last response returned
   (RFC 6749 section 6). Any other subset is `invalid_scope`, with nothing
   consumed. Narrowing is not supported.
5. **Consumption.** The token is consumed and the new pair is issued for the same
   grant and scopes.

`rotateRefreshLocked` (`mcp_token.go`) implements steps 3 to 5, and
`refreshLocked` (`mcp_token.go`) implements steps 1 and 2.

### Revocation endpoint

`POST /oauth/revoke` (RFC 7009) revokes the whole grant of an access token or
refresh token, consumed or not, when `client_id` names the grant's client. It
writes reason `client` with no actor and exactly one event. A consumed refresh
token presented here is a revocation, not a `replay`. A malformed, unknown,
foreign-client or already revoked token answers 200 and changes nothing. A missing
or empty `token` or `client_id` is 400 `invalid_request`.

An unknown client at the token endpoint is `invalid_grant` (400), not
`invalid_client` (401, RFC 6749 section 5.2), so the endpoint is no
client-existence oracle.

### Accepted audit gap

Presenting a code or refresh token of an already revoked grant changes nothing
and writes no further event: its secrets are gone, so later replay attempts are
refused but not audited. This is an accepted gap.

## Operator and installation switches

### Operator switch

- `TENDO_MCP_ENABLED` absent or empty means `false`. Only the exact values `true`
  and `false` are accepted; anything else stops startup (`config.go`).
  `true` requires an HTTPS `TENDO_PUBLIC_URL` or a loopback HTTP origin, because
  bearer tokens must not cross a reachable plain-HTTP origin (`isLoopbackHTTP`).
  Compose passes `${TENDO_MCP_ENABLED:-false}` (`compose.yaml`). The setting
  is documented in [`docs/admin/configuration.md`](../admin/configuration.md).
- The setting feeds `MCPService.Enabled`, so the service keeps refusing issuance,
  exchange, refresh and verification when disabled, independent of routing.
- Turning MCP off deletes nothing. Unexpired grants and refresh tokens work again
  when it is turned back on. Access tokens last 10 minutes, so a long off period
  leaves only refresh tokens usable. Owners who want grants gone must revoke them
  rather than toggle the switch.
- Routing follows the switch: every MCP protocol, OAuth and consent route, `/mcp`
  included, answers the unknown-path 404. The connected-apps routes and the
  administrator routes are the exception (see "Owner connected apps" and
  "Administrator grant list"), so owners and administrators can see and revoke
  grants while MCP is off.
- The disabled 404 on every such route is pinned by
  `TestProductionCompositionAnswersMCPDisabled404`
  (`backend/cmd/tendo/mcp_composition_test.go`), which checks the unknown-path
  404 and each route in `mcpDisabledPaths` against it.

### Installation switch

- The installation switch lives in `mcp_installation_policy.enabled`. While it is
  off, the gate answers the same route set and body as `TENDO_MCP_ENABLED` off
  (`mcpDisabledPaths`, `backend/cmd/tendo/mcp_composition_test.go`): both
  discovery documents, the preflights, `/oauth/register`, `/oauth/authorize`, the
  consent GET and POST, `/oauth/token`, `/oauth/revoke` and `/mcp`, including
  unauthenticated and non-POST requests. Each answers the unknown-path 404.
- The gate runs first on every such route, before CORS, rate limits, method
  checks, session lookups and body reads. It reads the switch per request, unlocked
  and bounded by `TENDO_DB_TIMEOUT`, with no cache, so a change applies to the
  next request. `TENDO_MCP_ENABLED` short-circuits before the row is read.
- A gate database fault fails closed per route and is recorded as a fixed fault
  class, without driver text. OAuth routes answer 503 `temporarily_unavailable`;
  problem routes answer 503 `unavailable`; and `/oauth/authorize` answers a `303`
  redirect with `error=server_error`. A missing installation row is a fault too,
  never defaulted.
- **Documentation rule.** The OpenAPI contract documents the gate fault on each
  operation the gate guards. Every JSON operation the gate guards has a 503 entry:
  `temporarily_unavailable` for registration, token, revocation and `/mcp`, and
  `unavailable` for the discovery documents and the consent read and decision.
  `/oauth/authorize` has no 503 entry: its
  gate fault is the `303` redirect, which carries `Referrer-Policy: no-referrer`
  (`backend/internal/identity/httpapi/mcp_authorize.go`) and is described by its own
  operation. The CORS preflights have no contract entry of their own; their fault shape
  is the problem 503 `unavailable`.
- Exempt while the installation switch is off: the owner's connected-apps routes,
  the owner's settings route, the administrator account policy, the
  administrator grant list and revocations, the installation policy and the policy
  audit list. These are signed-in browser operations, so
  the administrator can always read and restore the switch.
- Installation off answers the same 404 on every MCP route, which is read as the
  route set and body of `TENDO_MCP_ENABLED` off. Reading it as a 404 on the owner and
  administrator routes would hide paused grants from their owners, so the exemptions
  above keep those routes working.

### Composition seam

- `identity.MCPOptions.InstallationSwitch` (`backend/internal/identity/mcp_oauth.go`)
  is an explicit, injectable `MCPInstallationStore`
  (`backend/internal/identity/mcp_installation_api.go`). Production leaves it
  nil and the repository's store is used. When it is set it replaces the
  repository store in `NewMCPService`.
- `cmd/tendo` threads a `compositionOverrides` struct
  (`backend/cmd/tendo/main.go`) as an explicit parameter through `registerAPI`,
  `registerMCP` and `newMCPService`. There is no package-level mutable variable.
  Production and `defaultMCPSweep` pass the zero value.
- The composition tests that exercise the enabled surface set the switch to a fixed
  `true`. The production-wiring test (`TestEnabledMCPGateReadsDatabaseSwitchWithoutOverride`,
  `backend/cmd/tendo/mcp_installation_composition_test.go`) uses no override, an
  unreachable database and MCP enabled, and proves that anonymous `POST /mcp` and a
  discovery or registration route answer the gate's fail-closed 503 with no driver
  text.
- The real-database behaviour of the switch is covered by `identity/postgres` tests
  (`TestMCPInstallationAPI*`, `TestMCPPolicyEventsPageAcrossAllLevels`) against the
  real schema.

## Discovery and cross-origin rules

### Discovery and registration routes

The registration and metadata endpoints are `POST /oauth/register`, `GET
/.well-known/oauth-protected-resource/mcp` and `GET
/.well-known/oauth-authorization-server`, each with an `OPTIONS` preflight. The
paths are exact, so the root protected-resource document is not served.

- **Registration errors** use the RFC 6749 section 5.2 and RFC 7591 section 3.2.2
  shape, `{"error": ..., "error_description": ...}`, with fixed descriptions only.
  Malformed or refused metadata is 400 `invalid_client_metadata`, and a refused
  redirect URI is 400 `invalid_redirect_uri`. A non-JSON `Content-Type` is 415 and a
  body over the 16 KiB limit is 413, both `invalid_client_metadata`. Each endpoint's
  error codes are in `api/openapi.yaml`.
- **Order.** The 415 check runs before rate limiting, because it reads only the
  header and touches no state. Rate limiting runs before the body is read, so a
  flood cannot cost body I/O.
- **Caching and cookies.** Every response is `Cache-Control: no-store`. The
  endpoints never read or set cookies, and they ignore a session cookie.
- **Reserved prefixes.** `/oauth/`, `/mcp` and `/.well-known/` are reserved. An
  unknown path under them answers the API 404 and never the SPA.
- **Disabled.** While MCP is disabled, each path answers the same 404 as an
  unknown reserved path, so the disabled state is not visible. The routes stay
  mounted, so a request with another method answers 405. That is a known minor
  disclosure, accepted and covered by the contract test that checks each declared
  route.

### CORS

Responses send `Access-Control-Allow-Origin: *` without
`Access-Control-Allow-Credentials`, and expose `Retry-After`
(`mcp_oauth.go`). Each path has an `OPTIONS` preflight answered with a 600
second max-age (`mcpPreflightMaxAge`, `mcp_oauth.go`). The browser Origin check
is exempt for these exact routes, so a client can call them from any origin; the
canonical-authority check still runs.

### CrossOriginRoute

`httpx.CrossOriginRoute` exempts one exact method and path from the browser Origin
check (`backend/internal/platform/httpx/origin.go`). The rules are:

- The match is exact on the path. A request whose `RawPath` is non-empty (any
  percent-encoded form, such as `%2F`) is never exempt, so it is checked like any
  other route (`origin.go`).
- Build-time validation fails closed. An invalid entry, such as a non-absolute
  path, a wildcard or an `OPTIONS` entry, makes the policy invalid, and every
  request then answers 421 rather than being served with a partial exemption list.
- The canonical-authority check always runs first. An exemption skips only the
  browser Origin check, never the Host check.

### Authorization-handler request headers

`mcp_endpoint.go` deletes `Authorization`, `Proxy-Authorization` and
`Cookie` before the SDK handler runs, so no tool can read or forward a credential
(see "`/mcp` endpoint").

## The `/mcp` endpoint

### Serving and front checks

- One handler serves every method on `/mcp`. Disabled gives the unknown-path 404.
  Enabled non-POST gives 405 problem+json with `Allow: POST`. Every enabled response
  carries `Cache-Control: no-store`. The SDK sets its own `no-cache, no-transform`
  on success, so the endpoint wraps the response writer and forces `no-store` when
  the status is written.
- Order of front checks: the installation-switch gate, the method, the per-IP limit,
  exactly one `Authorization: Bearer` value, database verification of token, grant
  and account (bounded by `TENDO_DB_TIMEOUT`), per-grant and per-user limits, body
  limit (64 KiB), batch refusal, the protocol header rule, the step-up challenge
  (see "Step-up"), then the SDK. No body is read
  before authentication, so an oversized anonymous request is 401, not 413.
- The SDK is `github.com/modelcontextprotocol/go-sdk` v1.8.0 (`backend/go.mod`), with
  `Stateless: true` and `JSONResponse: true`. No session state exists, so
  `Mcp-Session-Id` from the client is removed before the SDK and none is ever
  returned. Server capabilities are tools only, with `listChanged: false`. Tools
  are registered once, before the handler is built, so the tool list is fixed for
  the process.
- Protocol revisions are pinned to `2026-07-28`, `2025-11-25` and `2025-06-18`
  (`mcp_server.go`). `2025-03-26` is excluded because it allows JSON-RPC
  batching. A JSON array body is refused with 400 before the SDK for every
  revision (`mcp_endpoint.go`).
- Without an `MCP-Protocol-Version` header the SDK would assume `2025-03-26`, so
  every message except `initialize` must carry the header. A message without it is
  refused with a JSON-RPC `-32600` 400 before the SDK. The check decodes the
  message with the SDK's own JSON-RPC decoder, so it cannot disagree with the SDK
  about the method (case-insensitive or duplicate keys).
- Stateless answers complete when the handler returns, so an event-stream answer
  is never long-lived. The request logger's writer unwraps, so SDK flushes reach
  the connection.
- Transport-layer refusals stay the SDK's own: plain-text 400 and 415, and, under
  `2026-07-28`, a JSON-RPC 404 for an unhandled method. `api/openapi.yaml` lists each.
- `DisableLocalhostProtection` is safe here. The SDK's localhost protection defends
  unauthenticated local servers against DNS rebinding. `/mcp` never acts without a
  bearer token that the browser never holds (no cookies are read), and the shared
  origin policy refuses a present `Origin` other than the public origin.
- Each tool declares exactly one required scope, and `tendo:write` does not imply
  `tendo:read`. A receiving middleware checks the scope on every `tools/call`, and
  each handler checks it again through `MCPUserID(req, scope)`. The middleware also
  refuses a tool name the build did not declare. A refused call is a tool error result
  inside a 200 JSON-RPC response, unless the step-up challenge answered first.
- Construction lists the server's tools over an in-memory client and fails unless they
  equal the declared set, so `Install` cannot add an unchecked tool.
- The principal comes from one fail-closed helper, `MCPUserID(req, scope)`. It
  returns the user only with a canonical user ID, a grant and the given scope. The
  SDK bearer middleware only re-reads the already verified result.
- The SDK copies the HTTP request headers into every tool request. The endpoint
  therefore deletes `Authorization`, `Proxy-Authorization` and `Cookie` after
  bearer verification and before the SDK handler. An architecture test forbids tool
  packages (`internal/*/mcptool`) from referencing the SDK request extras, token
  info or headers (`.Extra`, `GetExtra`, `TokenInfo`, `.Header`;
  `household/mcptool/architecture_test.go`).

### Declared deviations on `/mcp`

- A malformed or duplicated `Authorization` header is 401 `invalid_token` rather
  than RFC 6750 `invalid_request` with 400, so a client always gets the challenge
  that leads it back to discovery.
- A request without any credential gets 401 with a challenge that has no `error=`
  attribute (RFC 6750 section 3.1). Its JSON body says `invalid_request`.
- An oversized body is 413 `payload_too_large` problem+json, as elsewhere in the
  API, not a JSON-RPC error. Any other body read failure is 400 `invalid_request`.
- A non-positive verification timeout defaults to 5 seconds. Production always
  passes the positive `TENDO_DB_TIMEOUT`.
- `MCPGODEBUG=allowsessionsinstateless=1` is unsupported. Compose does not pass
  it, and the endpoint strips `Mcp-Session-Id` regardless.

## Tools and step-up

### Tool set

Eleven tools, each a thin adapter in the owning module (`internal/item/mcptool`,
`internal/subject/mcptool`, `internal/household/mcptool`) over the same application
service the HTTP API uses, called with the verified user ID, so membership,
visibility and not-found rules are the service's own.

| Tool | Scope | `readOnlyHint` | `destructiveHint` |
| --- | --- | --- | --- |
| `list_households` | `tendo:read` | true | not set |
| `list_items` | `tendo:read` | true | not set |
| `get_item` | `tendo:read` | true | not set |
| `list_completions` | `tendo:read` | true | not set |
| `list_subjects` | `tendo:read` | true | not set |
| `get_subject` | `tendo:read` | true | not set |
| `create_item` | `tendo:write` | false | false |
| `update_item` | `tendo:write` | false | true |
| `complete_item` | `tendo:write` | false | false |
| `undo_completion` | `tendo:write` | false | true |
| `create_subject` | `tendo:write` | false | false |

Write tools set `ReadOnlyHint: false` and `IdempotentHint: false` explicitly
(`item/mcptool/write.go`, `subject/mcptool/write.go`). `OpenWorldHint` is
unset on every tool. The composition test pins every tool's name, scope,
`readOnlyHint` and `destructiveHint`, the method sets of the read and write ports,
and that each known scope is required by at least one production tool.

No tool reaches instance administration, members, invitations, roles, accounts or
policy. The exclusion rests on the architecture scan (a tool package imports only
its own module's application package and the shared MCP packages, and uses only
the scope constants of `identity`) and on the composition test above.

### Read tool contracts

- `list_households`: input `{cursor?}` (at most 64 characters), output
  `{households: [{id, name, role}], nextCursor}`, fixed page size 50. It sees
  exactly the caller's current memberships; a removed membership disappears on the
  next call.
- `list_items`, `get_item`, `list_completions`, `list_subjects`, `get_subject`:
  input and output shapes follow the owning module's service and are pinned by the
  tool's JSON schema, which refuses unknown properties. `list_completions` includes
  undone entries.

### Input and output rules

- Input schemas are inferred from the typed input and tightened (UUID pattern,
  enums, `limit` range, `q` at most 200 characters, cursor at most 512), and refuse
  unknown properties, so malformed input is refused before a service call. Checks
  the schema cannot express (a whitespace-only `q`, control characters) are the
  service's and are refused as that argument.
- Every tool cursor is bound. `BindMCPCursor` wraps the service cursor with a
  SHA-256 fingerprint of the tool, the verified user and every argument that
  selects the collection (household, item, search, filters, sort, order, archived,
  done). The page size may change. A cursor replayed under another tool, user,
  household, item or filter is refused with one fixed text before any service call.
  A service cursor alone is not always bound to its household, so the binding is
  what stops a replay. The fingerprint is unkeyed. It is a replay check, not an
  authorization boundary: the service authorizes every call, and a cursor only
  carries a keyset position in the caller's own query.
- Errors are fixed texts (`identityhttp` `ErrMCPTool*`). One not-found text covers
  an unknown, foreign or no-longer-visible household, item, completion or subject,
  and a caller who is not a member. Invalid arguments name only the schema
  argument. Anything else is "temporarily unavailable", with no driver text.
- Outputs omit `householdId`, which the caller supplied. Dates are `YYYY-MM-DD` in
  the household's time zone, and timestamps are RFC 3339 UTC.

### Write tools

`version` mirrors `If-Match`: required wherever the HTTP route requires it. A stale
version is one fixed text asking the client to read again. Each write tool is
attributed to the token's user exactly as the HTTP call is (`created_by_user_id`,
`completed_by_user_id`, `undone_by_user_id`).

- `create_item`: `householdId`, `subjectId`, `title`, `idempotencyKey`, optional
  `responsibleUserId`, `notes`, `attentionOn`, `historicalCompletedOn`,
  `recurrence`. Returns the item. Does not report a replay, because the item
  service does not expose one.
- `update_item`: `householdId`, `itemId`, `version`, optional `title`, `subjectId`,
  `workflowState`, `archived`, and nullable `responsibleUserId`, `notes`,
  `attentionOn`, `recurrence`. Returns the item. An absent field is kept apart from
  an explicit `null` for `responsibleUserId`, `notes`, `attentionOn` and
  `recurrence`, as the HTTP merge patch does. A call that changes nothing is
  refused.
- `complete_item`: `householdId`, `itemId`, `version`, `idempotencyKey`, optional
  `completedOn`. Returns `{completion, itemVersion, replayed}`. `itemVersion` is the
  receipt's version before the Done plus one, also on a replay.
- `undo_completion`: `householdId`, `itemId`, `completionId`, `version`. Returns
  `{completion, item}`. `undo_completion` cannot derive `itemVersion` from the
  receipt (an already-undone receipt replays unchanged), so it returns the whole
  item read by the item service's `Get` right after the undo. The version and
  content then come from one read, so a concurrent change is never hidden behind a
  newer version number. If that read fails, the committed undo is still reported,
  with `item: null`.
- `create_subject`: `householdId`, `name`, `type`, `idempotencyKey`. Returns the
  subject. Does not accept `linkedUserId`; linking a member stays in the browser.

**Idempotency.** Keys are validated as the HTTP `Idempotency-Key` (1 to 128 visible
ASCII) and never reach a service raw. `identityhttp.MCPIdempotencyKey` derives
`mcp1.` + base64url SHA-256 over a fixed label, the lowercased grant ID and the
client key (`mcp_idempotency.go`). The same key from two grants is two actions,
and a retry within one grant replays. Tools never see the grant ID. Replay order,
fingerprints and conflicts are the services' own. HTTP does not reserve the `mcp1.`
prefix; a browser key could collide with a derived key only by knowing the grant
ID, and the worst case is a "key reused" refusal. This is accepted.

**Errors.** An unknown, foreign or cross-item household, item, subject, member or
completion, including `subjectId` or `responsibleUserId` refused as an invalid
reference, gives the same not-found text. Archived, done, not-latest and
superseded refusals have their own fixed texts. A Done or schedule change whose
next occurrence would pass the supported dates (`date_overflow`) has its own fixed
text, not "temporarily unavailable". Other validation names only the argument.

### Step-up

- Step-up is advisory and lives at the HTTP front, after the rate limits and body
  checks. It answers 403 `insufficient_scope` only for a single `tools/call`
  request with an id whose `params.name` is a registered tool, when the tool's
  scope is not held and the policy allows it now. A call that names a `householdId`
  is judged by that household's value (`HouseholdAllows`); without one, the
  token-level union decides. The record is read in the same query as the effective
  scopes and never passed to a tool.
- The challenge's `scope` is the held allowed scopes plus the missing one, sorted.
- Everything else passes through to the scope middleware, which stays the only
  authority. So a scope the policy refuses is the tool error result inside a 200.
- A token holder learns whether its policy allows the scope of a public tool name.
  This is accepted.
- A tool that takes a `householdId` runs `MCPHouseholdScope` after the scope check and
  before its service call (#942). It passes the handler's exact `householdId`, and it
  refuses with the same not-found error for a non-member, a denied household and a
  switched-off installation. A read error is unavailable and fails closed. The gate
  never reads the token-level union, and `list_households` omits households where
  read is denied (the page cursor is unchanged).
- A refused call is a tool error result inside a 200 JSON-RPC response. The scope
  middleware also refuses a tool name the build did not declare. Construction
  lists the server's tools over an in-memory client and fails unless they equal the
  declared set, so `Install` cannot add an unchecked tool.

## Scopes and access policy

### Effective rights (#942, permission inheritance)

```
TENDO_MCP_ENABLED AND installation enabled AND grant consented scope
AND (most specific explicit value per scope: personal -> household -> instance)
```

Each scope (`tendo:read`, `tendo:write`) resolves independently. A grant only ever
keeps what it consented to; no level expands a grant.

- **Instance** = `(admin_enabled ?? default_account_enabled) AND scope in
  (admin_max_scopes ?? default_max_scopes)`. The administrator's per-account override
  is this account's instance default.
- **Household** is inherit, allow or deny per scope in `mcp_household_policies`, written
  by a household administrator (slice 2). A household with no row inherits.
- **Personal** is one value per user across households. Deny when the user is off or the
  scope is not in `user_scopes`. Allow when the scope is in `user_allowed_scopes` and
  not denied. Otherwise inherit. Existing opt-outs stay personal denies; migration 039
  does not rewrite them and grants no allow.
- Resolution order in code: personal deny, personal allow, household explicit, instance.
  No level is a ceiling for another. A household allow can enable a scope the instance
  denies; a personal deny overrides a household allow.
- A missing installation row or account row evaluates as inactive, never as a default.
  Unknown stored scope values are dropped.
- **Token level.** A token's allowed scopes are the union over the account's current
  household memberships of the per-household effective scopes (with no membership, the
  instance and personal levels). Verification, consent, exchange and refresh intersect
  that union with the grant. The union only decides whether a token may call a tool.
- **Tool level.** A tool with a `householdId` checks (user, household, scope) on each
  call through the shared gate `MCPHouseholdScope`, using that call's exact
  `householdId`. The check is not cached. A household the account does not belong to,
  a deny and a switched-off installation all answer the same not-found error, so a
  refusal does not reveal membership. A read error is different: it answers
  unavailable and fails closed (`ErrMCPToolUnavailable`), so it is not not-found.
- **Legacy API.** `effectiveScopes` on `GET /api/v1/mcp/settings` is the token-level
  union, and it is empty while the operator or installation switch is off.
  `maximumScopes` is the instance and household levels only; it ignores the owner's
  personal terms. Both are legacy fields and keep their names. `PUT` never creates an
  allow: a stored scope is `user_allowed_scopes ∩ (enabled ? scopes : none)`.
- The scope wire values `tendo:read` and `tendo:write` are enum values that are not
  lowercase `snake_case` (`.agents/API_CONTRACT.md`, "Naming"). They are OAuth scope
  tokens (RFC 6749 section 3.3) that MCP clients send and compare verbatim, so they
  keep the colon form, also in the space-separated `scope` strings.
  `api/check-structure.test.mjs` names this exception as a declared
  deviation.

### Storage

- `mcp_installation_policy`: one row (`singleton`), inserted by migration 032 with
  MCP on, accounts on by default and a `tendo:read` and `tendo:write` default
  maximum. An upgrade therefore keeps every grant's effective scopes.
  `TENDO_MCP_ENABLED` stays the operator's opt-in. The runtime role may only
  update the `enabled`, `default_account_enabled`, `default_max_scopes`,
  `version` and `updated_at` columns.
- `mcp_account_policies`: one row per account. Migration 032 backfills a row for
  every existing account, and an `AFTER INSERT` trigger on `user_accounts` adds one
  for every new account, whichever path creates it. The administrator columns are
  NULL while the account follows the installation default. The user columns
  default to on with read and write. The runtime role may insert and update, and
  never delete or change `user_id`.
- `mcp_household_policies` (migration 039): one row per household with a nullable
  boolean `read_allowed` and `write_allowed` (NULL inherit, true allow, false deny) and
  a version. Household deletion cascades. The runtime role may insert and update only
  these value columns, never delete.
- `mcp_account_policies.user_allowed_scopes` (migration 039): the owner's personal
  allows, empty by default.
- `mcp_policy_events`: append-only audit of policy changes (see "Audit"). The actor
  is required. No secret or household content is stored. Migration 039 adds the
  `household` level with `household_id`, and `allowed_scopes` and `denied_scopes` for
  household and personal values. Migration 039 Down refuses once any household value,
  personal allow or new-shape event exists.
- Revoke reason `admin` is added to `mcp_grants` and `mcp_grant_events` (migration
  032). `mcp_grant_events` stays the only grant audit.

### Enforcement

- **Verification** checks on every request that the access token is unexpired, the
  grant is unrevoked and unexpired, the account is not deleted and the grant's
  resource is the configured one. Only an access token Tendo issued is accepted: an
  upstream OIDC ID token is never a bearer token.
- `/mcp`: an account or user switched off, or a policy that leaves the grant no
  scope, is 401 `invalid_token`. Otherwise the request proceeds with the token-level
  effective scopes; each household tool call is then checked again for its
  `householdId` (see "Effective rights").
- The token endpoint refuses while the account or user is off, or while no
  consented scope is allowed. The refusal is `invalid_grant`, and it writes nothing
  (see "Refresh" and "Code exchange").
- The consent code carries the requested scopes that the policy allows. When none
  is allowed the approval is answered like a denial (`access_denied`).
- Switching off pauses; it never revokes.

## Owner connected apps

A signed-in person lists their own MCP grants and revokes one, through
`GET /api/v1/mcp/grants` and `DELETE /api/v1/mcp/grants/{grantId}`, on the
**Connected apps** section of Account. Field and error details are in
`api/openapi.yaml`.

### Availability and transport

- Both routes work whether or not `TENDO_MCP_ENABLED` is set, and whether or not the
  installation switch is on. They are served by a separate handler with a narrow
  interface (list and revoke only), and they are not in the disabled-404 set. While
  MCP is off, listed grants are paused, not removed.
- Session cookie only. An `Authorization: Bearer` request without a session is 401,
  so an MCP token never reaches these routes. They are not MCP cross-origin routes
  and send no `Access-Control-Allow-Origin`. `DELETE` needs the canonical `Origin`
  (missing or foreign is 403) through the shared origin policy.
- Every status carries `Cache-Control: no-store`.

### List

- Filter: `user_id = $me AND revoked_at IS NULL AND expires_at > $now`. No resource
  filter and no join on `user_accounts`. Ordered newest first by the UUIDv7 id,
  with keyset pagination. Default 50, at most 100 (`MCPGrantListDefaultLimit`,
  `MCPGrantListMaxLimit`, `mcp_grants.go`).
- The cursor is opaque and strict: a version prefix (`g1`, `mcp_grants.go`) and
  the 16 id bytes in unpadded base64url. It must decode to exactly 16 bytes and
  re-encode to the same text. Otherwise the request is refused with `invalid_query`
  naming `cursor`.
- Items carry id, client name (unverified, as on the consent screen), scopes,
  creation and expiry time. They carry no token, secret, redirect URI or last use.
- `expiresAt` is the latest moment access can last, so the UI says "Access ends by".
  The existing `mcp_grants_user_id_idx` serves the query; no migration was needed.

### Revoke

- The path ID must be canonical lowercase UUID text. Anything else is the same 404
  `mcp_grant_not_found`, with no database call.
- Order, consistent with the lock order: an unlocked pre-read of the grant's owner
  (`user_id` is immutable for the runtime role). An unknown or another user's grant
  is 404 before any lock is taken, so another user's held grant lock can neither
  delay the request nor reveal the grant. Then the caller's account is locked
  (`LockLiveAccount`), then the grant (`LockGrant`), then the grant is re-checked
  to be neither revoked nor expired. `RevokeGrant` runs with reason `user` and the
  caller as actor, and deletes the grant's codes and access and refresh tokens in
  the same transaction.
- An account gone under the lock is 401, with the session cookie cleared. Not found,
  foreign, revoked or expired is the same 404. Other failures record the fault class
  `mcp_grant_revoke` and answer 503 `unavailable`.
- A per-user limiter (its own instance, 30 per minute) runs after the session check
  and before any other database call. A refusal carries `Retry-After: 60`
  (`mcpGrantRevokePerUser`, `mcp_grants.go`).
- Reason `user` means the actor is the grant's own user.
- A `/mcp` request already past token verification finishes. The revocation applies
  from the next request and the next refresh.

### Interface

- **Connected apps** is the last Account section. It is hidden while the first page
  loads and when there are no grants, so instances that never used MCP see no
  change. A failed first load shows the section with an error and a retry, because
  hiding it would stop a person cutting access.
- The live notice and focus target stay outside the grant list, so removing the last
  app still announces. Focus after removal goes to the next row's **Disconnect**,
  else the previous one, else the section heading, else the Account heading. Each
  **Disconnect** has an accessible name with the client name. The confirmation says
  access ends at once and the app must be connected again.

## Administrator policy and grant administration

### Administration commands

Administrator commands run in one policy transaction and are ordered as the lock
order states (`mcp_admin_grants.go`). The instance-administrator check runs
first and answers `403 instance_admin_required` before the query, the rate limit,
`If-Match` or the body.

### Account policy

- `GET`/`PUT /api/v1/admin/accounts/{userId}/mcp-policy`: an instance administrator
  reads or replaces one account's override. `enabled` and `maxScopes` are each a
  value or `null`, and `null` returns the term to the installation default.
- The account policy write takes `installation_state` `FOR SHARE`, the live
  instance-administrator check, the target `user_accounts` row `FOR SHARE`, then the
  policy row `FOR UPDATE`. The update is guarded by the expected previous version
  and must affect exactly one row. Both read the policy back under the row lock
  before answering.
- The pre-check for the instance administrator runs before `If-Match`, the body and
  any lookup, and is repeated inside the command's transaction. A malformed, unknown
  or deleted account is the same 404. A deleted owner is 401 with the cookie cleared.
- The owner's writes start at the account row and do not take `local_credentials`
  (see the lock order).

### Installation policy

- `GET`/`PUT /api/v1/admin/mcp-policy`: an instance administrator reads or replaces
  the installation policy: `enabled`, `defaultAccountEnabled` and
  `defaultMaxScopes`, all required and non-null on `PUT`. `operatorEnabled` is
  read-only and mirrors `TENDO_MCP_ENABLED`. Sending it is rejected as an unknown
  field. The strong `ETag` is the row version, and both answers carry
  `Cache-Control: no-store`.
- The installation write takes `installation_state` `FOR SHARE`, then the live
  instance-administrator check, then `mcp_installation_policy` `FOR UPDATE` with a
  version compare. The version compare uses the row that `LockInstallationPolicy`
  returned under that lock (`postgres/mcp_policy.go`). The update is guarded by
  the previous version (`WHERE version = new - 1`) and must affect exactly one row.
  It does not re-read the row afterwards. A write that changes nothing writes no
  event and keeps the version.
- Both routes use the session cookie only. The installation writes need the
  canonical `Origin`, and a strong `If-Match`. A missing header is 428 and a stale or
  malformed one is 412 (`httpx/jsonapi.go`). The routes work whether or not
  `TENDO_MCP_ENABLED` or the installation switch is set. The audit list takes no
  `Origin` header.

### Owner settings

- `GET`/`PUT /api/v1/mcp/settings`: the signed-in account's own switch and scopes.
  The response also reports `maximumScopes` (what the operator, the installation
  and the administrator allow, without the owner's personal terms) and
  `effectiveScopes` (the token-level union; see "Effective rights"). A `PUT` never
  creates a personal allow: a stored scope is `user_allowed_scopes ∩ (enabled ? scopes :
  none)`, so storing a scope the maximum lacks grants nothing. Personal allows are
  written by `/api/v1/mcp/permissions` (see "Household and personal permissions").
- Session cookie only. An MCP bearer token is never a session. Writes need the
  canonical `Origin` and a strong `If-Match` (428 missing, 412 stale or malformed).
  The routes work whether or not `TENDO_MCP_ENABLED` is set. While it is off, the
  reported effective and maximum scopes are empty.
- Owner settings writes have their own per-user limit of 30 per minute, checked after
  the session check and before any other database call (`mcpSettingsWritePerUser`,
  `httpapi/mcp_policy.go`).

### Household and personal permissions (#942 slice 2)

- `GET`/`PUT /api/v1/households/{householdId}/mcp-permissions`: the household's own
  `read` and `write` values, each `inherit`, `allow` or `deny`. Each permission also
  reports the installation `instance` default and the `effective` value (the household
  value when explicit, else the instance default). The personal choice is never in
  this answer. `GET` is open to any member. `PUT` needs a live household administrator,
  checked under the household lock (see "Lock order"). The strong `ETag` is the
  household row version; a household with no row reads and writes as version 1.
- `GET`/`PUT /api/v1/mcp/permissions?householdId=...`: the signed-in person's own
  values. Each permission reports `personal` (the value across every household),
  `household` (the selected household's value, `inherit` when none is selected),
  `instance`, and the `effective` `allow|deny` with its `source`
  (`instance`, `household` or `personal`) for the selected household. Without
  `householdId` the chain is instance then personal. A malformed or non-member
  household is `404`. `available` reports the operator switch and the installation
  switch apart from the values. The `ETag` is the account policy version.
- Both `PUT`s replace both permissions and take a strong `If-Match`, the canonical
  `Origin`, and the 30-per-minute per-user settings limit. The personal `PUT` is
  session only; an MCP bearer token is refused.
- Denying both personal permissions is the same state as the legacy switch off:
  `user_enabled` is false. A personal allow stores the scope in
  `user_allowed_scopes`; a personal `PUT` never widens the legacy settings meaning.
- Audit: a real change appends one `mcp_policy_events` row (`household` with
  `household_id`, or `user` with the owner as actor and target). A `PUT` that changes
  nothing appends no row and keeps the version. The one exception is the personal repair
  of a live account with no policy row: that `PUT` always stores and appends one audited
  row, even when the submitted values equal the defaults (see "Version and audit"). A
  household with no row needs no repair, since its inherited default is the stored value.
  Household and personal rows report
  `allowedScopes` and `deniedScopes` as empty arrays when a list is empty, never
  `null`.

### Version and audit

- The account row has one version shared by the administrator columns and the
  owner's columns, so a concurrent change by either side is 412 for the other.
- A change bumps the version and appends exactly one `mcp_policy_events` row. The
  row is `account` with the administrator as actor, or `user` with the actor and
  the target both the owner. It holds the stored values after the change. A write
  that changes nothing writes no row and keeps the version.
- A missing account row reads as inactive with version 1. A write with `If-Match:
  "1"` inserts the default row and always stores and audits the submitted values,
  so the repair is never silent.
- The strong entity tag is a positive integer, so the missing row reads as version 1,
  the version the migration 032 default row starts at. A version 0 precondition for a
  missing row would have the same effect, one precondition value that repairs the row
  with an audited write, but the strong entity tag grammar has no 0.

### Policy audit list

- `GET /api/v1/admin/mcp-policy-events`: the audit list across the installation,
  account and user levels, newest first by `id`. `limit` defaults to 50 and is
  capped at 100 (`MCPPolicyEventListMaxLimit = 100`, `mcp_installation_api.go`).
- The cursor is opaque and versioned with the prefix `p1` (`mcp_installation_api.go`).
  The grant list uses `g1`. A malformed cursor is refused before any SQL runs.
- Items are `McpPolicyEvent` and pages are `McpPolicyEventList {items, nextCursor?}`.
- For `household` and `user` events the item adds `allowedScopes` and `deniedScopes`
  (empty arrays, never `null`). A `household` event adds `householdId`, and
  `householdName` (the current name, or `null` once the household is deleted). Other
  levels report `null` for these fields. The additions are additive to the contract.
- Each `McpPolicyEvent` carries `actorLogin` and `targetLogin`, both required and
  `string | null`. The logins are read in the same statement as the page:
  `ListMCPPolicyEvents` left-joins `user_accounts` twice, once for the actor and
  once for the target, each restricted to `deleted_at IS NULL`. The audit row still
  stores only ids. A live login change shows the current login.
- A deleted account reads as `null`. Its former login is cleared by the anonymization
  and its tombstone is never returned, so the list cannot reveal a deleted login.
  `targetLogin` is also `null` at the installation level, which has no target.
- The audit list takes the session cookie and the instance-administrator check, and
  works whether or not the switches are set.
- The audit list is installation-wide and not filtered by level or account.

### Administrator grant list

An instance administrator lists one account's live MCP grants, revokes one, or
revokes all of them. The policy is not changed: the owner can connect again unless
the policy forbids it.

| Method | Path | Answer |
| --- | --- | --- |
| `GET` | `/api/v1/admin/accounts/{userId}/mcp-grants` | `McpGrantList`, with the `g1` cursor and the limits of the owner list |
| `DELETE` | `/api/v1/admin/accounts/{userId}/mcp-grants/{grantId}` | `204`, one grant revoked |
| `DELETE` | `/api/v1/admin/accounts/{userId}/mcp-grants` | `204`, every unrevoked grant revoked |

- Session cookie only. An MCP bearer token is refused with `401`. The `DELETE`s need
  the canonical `Origin`.
- Every `404` is `not_found`, the code of the other administrator routes. An account
  or grant ID that is not canonical lowercase, an unknown or deleted account, and a
  grant that is unknown, owned by another account, revoked or expired all read the
  same.
- The routes answer whether or not the switches are on, so paused grants can be
  reviewed and revoked.
- Both `DELETE`s share one per-administrator bucket (30 per minute, `429
  rate_limited` with `Retry-After: 60`, `mcp_admin_grants.go`), charged after the
  administrator check and before the transaction. The list is not limited, like
  the other administrator reads.

**Single revocation.** An unlocked owner read refuses a grant of another account
before any account or grant lock. Then the account is locked `FOR SHARE`, the
credential `FOR SHARE`, and the grant. The grant is re-checked live under the locks,
and `RevokeGrant` writes reason `admin` with the administrator as actor, then
deletes the grant's codes and token rows.

**Revoke-all.** `RevokeAccountGrants` is the account-wide statement a password
replacement uses (`revokeAccountMCPAccess`): every account code, then every
unrevoked grant with one `admin` event each, then every access and refresh token
row. An account with nothing to revoke writes no event. Like the password path,
revoke-all also revokes an unrevoked grant past its expiry, so it can write an
`admin` event for a grant the list no longer shows.

**Concurrency.** The credential `FOR SHARE` lock serializes a revocation with
password replacement, so each grant ends with exactly one revocation event.
Whichever commits first revokes, and the other finds nothing live: a single revoke
answers 404, and revoke-all answers 204 with no event. Account deletion meets the
command at `installation_state`, and the later one sees the deleted account (404).
A refresh that holds the grant makes a single revoke wait in `LockGrant`; the
revoke then removes both the presented and the rotated pair.

Revoke-all does not exclude a concurrent authorization: a code or grant that
commits while it runs can survive. This is accepted, because the policy is unchanged
and the owner may connect again anyway. To stop new connections, the administrator
changes the account policy.

For a revoked grant, the next `/mcp` request and the next refresh fail; a request
already past verification finishes. The list reads inside the same transaction, after
the administrator check and the live-account read, without locks.

## Administrator and owner AI app screens

The screens below use the API described above. They state the rules a person can
observe on screen; endpoint fields and error codes stay in `api/openapi.yaml`.

### Shared form rules

- The session's `instanceAdmin` hint decides only whether the administrator screens
  are offered. It is never authority. A 403 `instance_admin_required` is the calm
  refusal: the session is read again and the page shows the installation refusal.
  Any other 403 is a refused save that changed nothing.
- A form saves the full replacement with the `ETag` of the read it was made from,
  sent as `If-Match`. A read without `ETag` is a failed read and is never saved
  blind. A 200 without `ETag` is not usable either: the screen reads again before
  another save.
- Nothing changes on screen before the 200. Its body and `ETag` then replace the
  form and its version.
- A 412 means the stored settings changed, by this person's other page or by
  someone else. The screen reads them again, shows what is stored and says they
  changed. The losing edit is not kept, and the form stays disabled until the
  re-read lands.
- A 422 marks the field and moves focus to it. The installation's default permissions
  are two checkboxes, and an empty set is refused locally ("Choose at least one.")
  with no request. A 422 on the checkboxes marks the field as well.
- A 428 on save (no version sent) and a foreign 403 refuse the save, keep the edit
  and send nothing new. A 401 hands over to sign-in. A 503 or network failure keeps
  the edit and offers a retry. A read refused with any other 4xx says so without a
  retry. A 404 on read or save means the account no longer exists, shown without a
  retry.
- A second submit while a save is in flight sends nothing.
- Focus moves only when a refusal took the form (a save, or the re-read that
  followed one), to the refusal's heading. A refusal on arrival leaves focus where
  the page put it.
- **Accepted focus case.** A refusal on arrival that answers after the reader has
  moved focus into the settings form leaves focus on the page body when the form
  leaves. Falling back to the heading whenever the body has focus would also move
  focus on a first page load, which the arrival rule forbids.
- Visible copy says "AI apps", "permissions", "Read" and "Change". No scope, policy,
  version or MCP vocabulary appears.

### Installation screen (`/admin/ai-apps`)

- The screen is the third installation section of the Admin center, next to
  **Households** and **Accounts**.
- One form holds the installation switch, the default for accounts and the default
  permissions. **Read** and **Change** are two separate checkboxes, because
  `tendo:write` does not imply `tendo:read`. The defaults are what accounts use where
  they have no own choice; households and people can override them, so the form
  describes no ceiling. An empty set is refused as above.
- When `operatorEnabled` is false, one neutral sentence says that the server
  configuration keeps apps off. The form stays editable, because the routes work
  regardless and an administrator may prepare the settings first.
- Recent changes (below) sit on this screen, after the form.

### Household AI apps (`Members`, household administrators)

- A section **AI apps** on the household's Members page, after the accounts and
  before the household settings. It mounts only after the account list has confirmed
  administrator access, so a member gets no controls and makes no request for it.
- Per **Read** and **Change**: **Inherit**, **Allow** or **Deny**. Above the choices
  stands what applies now and which level decides it (household or Tendo default),
  both as the server last answered. The line under **Inherit** says that each member
  follows their own default: the Tendo default allows or doesn't allow the permission,
  and an administrator can set individual accounts differently. It names no value for
  a particular member, and it claims no "yours". The section also says the settings
  apply while AI apps are available in Tendo.
- Saved whole with the household's version as `If-Match`. A 412 reads again and says
  the settings changed; a refused or failed save keeps the edit. Only a household
  administrator can save; a member sees the section gone, not a refusal.

### Account screen (`/admin/accounts/{userId}/ai-apps`)

- Reached from an **AI apps** action in the row menu of every account in the account directory, the
  viewer's own row included: the grant concerns the installation, not whose row it
  is. The action is a link, so it can be opened in a new tab or window. The installation screen points to **Accounts** for it. The route is an
  installation route; a malformed identifier or any deeper address is the ordinary
  not-found page.
- The heading names the login the directory row carried in. That login is display
  state for that visit only. It is never kept in history or storage, and it is
  dropped for another account. A direct visit, Back or Forward shows a generic
  heading instead of a second read.
- Read only: what apps may do now, as the server reports it for the account across its
  households, and what the person has denied, with the note that only that person
  changes it. A person's own **Deny** applies in every household, and an own **Allow**
  applies even where a household denies (see "Household and personal permissions").
- The form holds the administrator's default. The account has a three-way radio:
  use account defaults (`null`), allowed, not allowed. Its default permissions have a
  four-way radio: use account defaults (`null`), Read, Change, Read and change.
- **Not allowed** sets the account's default to off. Apps that depend on it stop, but a
  household or the person can still allow them, and nothing is disconnected.
- The owner's own saves share the version, so after a 412 the facts follow the
  re-read. A server 422 on the access field clears on any edit that leaves the draft
  acceptable.
- A radio row is one label, so the whole row is the target. The option is named by
  its label alone and described by its hint.
- Connected apps for this account follow the form (next section).

### Connected apps for one account

- The section always shows, unlike the person's own Account: a loading line, a plain
  empty sentence, and the same load error with retry. An administrator came to
  check.
- Sentences addressed to "your" or "you" use administrator forms: the section body,
  the read-only access sentence and the dialog body. Every other string is shared.
- A row answers as on the person's own Account. 204 removes the row. A row 404
  drops the row and reads again quietly; a 404 on that re-read means the account is
  gone. 429, 503, a network failure and a foreign 403 keep the row and say so in the
  dialog. 401 signs out.
- The calm 403 `instance_admin_required` from the list or either revocation, and a
  404 from the list (including its re-read) or from Disconnect all, replace the whole
  page with the installation refusal or with "This account no longer exists". Focus
  goes to that heading when the answer followed an action (a disconnect, Disconnect
  all, a retry or a re-read), even if the settings above failed to load. A refusal on
  arrival leaves focus alone. The session is read again once per page.
- After a single disconnect, focus goes to the next row's **Disconnect**, else the
  previous one, else the section heading. Each **Disconnect** has an accessible name
  that includes the client name.
- **Disconnect all** shows only while there are rows. It asks once, says that the
  person can connect apps again, and points to **Not allowed** as the way to stop
  that. One request is sent. Rows leave only on 204, and the list is then read again.
  Focus goes to the section heading, because the button left with the rows; that
  heading focus is kept until the next request, since the dialog's close runs after
  the rows and button are gone. A cancelled dialog returns focus to the button.

### Recent changes

- One row per audit event, newest first, 20 a page, **Show more** by cursor. Each
  row says who the change was for (everyone, one account by its login, a household by
  its current name, or a person's own choices), what the setting became, in the words
  the settings use, and who made it and when, in the browser's time zone. A household
  or personal row states each permission as allow, inherit or deny. A household that
  no longer exists has no name in the list, so its row says "AI apps in a deleted
  household".
- A row is the whole setting as it stood after the change, never a diff: the audit
  row stores the result. An account row with `null` terms says that it uses the
  account defaults.
- A `null` login reads as "a deleted account". No ids, scope codes or policy
  vocabulary are shown. The list is not filtered by level or account.
- The list is read again after a save that stored something (200, or 200 without a
  version) and after a 412, because each puts a new row on it. A refused or failed
  save does not read it again. A failed re-read keeps the rows.
- States: a loading line, a plain empty sentence, and a load error with retry for
  503, network failures and other refusals. A failed **Show more** keeps the rows and
  offers a retry. 401 signs out. The calm 403 replaces the section with the
  installation refusal, and focus moves to its heading only when the refusal followed
  an action.
- A settled first page invalidates any **Show more** still in flight. Its cursor came
  from the rows the new page replaced, and appending its page would skip a row. The
  same rule covers Connected apps.
- **Show more** stays focusable while its page loads (`aria-disabled`), and one read
  is made however often it is pressed. When the last page removes the button, focus
  moves to the first row that page added (for Connected apps, its **Disconnect**
  button).
- Both reads on this screen can be refused for the grant on arrival; the session is
  read again once.

### Owner settings on Account

- The section appears when it applies: AI apps are available (the operator and
  installation switches are on, the server's `available`), or the person has an own
  value that is not inherit for either permission, or the read failed or was refused.
  An installation that has AI apps off and no own value sees no section, unless the
  read fails; then the section shows its error. A household or instance denial never
  hides it, because the person may allow the permission.
- Once shown, the section stays for the visit, so a save never removes the form from
  under the reader. A retry shows a loading line inside it.
- It sits after the household stack and before **Connected apps**. It names the
  selected household ("Showing what applies in {household}"), and the household is
  the one the session's default household names. A household switch remounts the
  signed-in tree, so a read never shows the values of the household left behind.
- It holds two read and change choices, each **Inherit**, **Allow** or **Deny**, saved
  whole with the version read. Above each choice stands what applies now and which
  level decides it (instance, household or personal), as the server last answered. The
  line under **Inherit** names what it gives in the selected household. When AI apps
  are unavailable (the operator or installation switch is off), a notice says no app
  can use these permissions now, and that the values shown apply once they are
  available again; `available` is reported apart from `effective`, which is unchanged,
  and the person can still save their own values.
- The personal values apply in every household. Only the selected household changes
  what the screen reads.
- An explicit personal **Allow** applies even where a household denies, and a personal
  **Deny** applies in every household. Clearing a choice to **Inherit** restores live
  inheritance for that permission only. The other permission keeps its own value.
- Saves: a 412 reads again and says the settings changed elsewhere. A 422 marks the
  field and moves focus to it. Each choice group always has one value chosen, so
  there is no empty choice to refuse locally. A 429 says nothing changed and to try again in a minute. A 503 or no answer
  shows the retryable message. A 401 hands over to sign-in. A 403, a 428 (never sent
  without a version) and any other 4xx show the refusal message. The administrator
  forms name no rate-limit message and keep their refusal message for a 429.
- The blocked consent hint names these settings (see "Consent screen"), also when the
  section is hidden.

## Audit

- `mcp_grant_events` (see "Tables and grants") is the grant audit. It records
  creation and every revocation with its reason and actor, and it is append-only for
  the runtime role.
- `mcp_policy_events` records each policy change at the installation, account,
  household or user level (#942 added `household`, with `household_id` and no foreign
  key so the event survives the household's deletion). It is append-only for the runtime role; the no-UPDATE and no-DELETE
  grant is proven by `TestMigrationThirtyTwoUpAndPrivileges`
  (`backend/internal/household/postgres/migrate_mcp_policy_test.go`).
- Audit rows hold no secret and no household content. A policy event stores the
  values after the change, never a diff.
- Request logs carry the route template only, never a handle, binding, code, token
  or query string.
- Logins are added to the audit list only on an instance-administrator read.
- The accepted gap is that presenting a revoked grant's code or refresh token writes
  no event (see "Accepted audit gap").

## Limits

| Route | Limit | Source |
| --- | --- | --- |
| `/oauth/register` | 10 per minute per client IP, 60 per minute globally | `mcp_oauth.go` |
| `/oauth/authorize` | 20 per minute per client IP, 120 per minute globally; a refusal lands on `/connect#error=temporarily_unavailable` | `mcp_authorize.go` |
| Decision | 30 per minute per user | `mcp_authorize.go` |
| `/oauth/token` | 60 per minute per client IP and `client_id`, 600 per minute globally | `mcp_token_endpoint.go` |
| `/oauth/revoke` | 30 per minute per client IP | `mcp_token_endpoint.go` |
| `/mcp` | 300 per minute per client IP (front), 120 per minute per grant, 240 per minute per user | `mcp_endpoint.go` |
| Owner grant revoke | 30 per minute per user | `mcp_grants.go` |
| Administrator revoke | 30 per minute per administrator, both `DELETE`s | `mcp_admin_grants.go` |
| Owner settings write | 30 per minute per user | `mcp_policy.go` |

Source files are in `backend/internal/identity/httpapi/`.

Each limit has its own instance and key space. None is shared with another limit or
with sign-in.

Other bounds:

- Registration: 1 to 100 code points for `client_name` after normalization;
  redirect URIs at most 2048 bytes; 1 to 5 redirect URIs; metadata body at most
  16 KiB.
- Authorization: `state` at most 1024 bytes.
- Token and revocation bodies: at most 8 KiB.
- `/mcp` body: at most 64 KiB. Verification timeout defaults to 5 seconds when not
  positive.
- Registered clients: cap of 1000 grantless clients.
- Sweep: batches of 1000 rows per statement, `lock_timeout = 100ms` per batch,
  and `TENDO_DB_TIMEOUT` bounding the whole run.

A 429 refusal carries `Retry-After: 60`. An `/oauth/authorize` refusal is a `303` to
`/connect#error=temporarily_unavailable` without that header. Limits run after the
installation-switch gate on the routes it guards, and after the session check (and
the administrator check) on signed-in routes. No other database call comes before
them, except on `/mcp`, where token verification runs before the per-grant and
per-user limits.

Rate limits are not tripped in the live smoke, because that would disturb it; they
stay covered by backend tests.

## Retention sweep

The sweep runs once at startup and then every 10 minutes until shutdown
(`mcpSweepInterval = 10 * time.Minute`, `cmd/tendo/mcp_sweeper.go`;
`startup.go` wires it). It runs regardless of whether MCP is enabled, so a
disabled installation still clears expired secrets. `startup.go` records that.

### Steps and order

Six steps run in this order (`MCPSweepSteps`, `mcp_sweep.go`):

1. `access_tokens_expired`
2. `refresh_tokens_expired`
3. `ended_grant_secrets`
4. `unused_codes_expired`
5. `authorization_requests_expired`
6. `grantless_clients`

Each batch of a step runs in its own transaction with `lock_timeout = 100ms`
(`sweepLockTimeout`, `postgres/mcp_grants.go`, applied with `SET LOCAL`), and
deletes at most 1000 rows per statement by primary key. Batches commit on their
own, so progress survives a timeout: a run that ends early leaves the completed
batches in place, and the next run continues.

- **Lock yield.** A step that cannot get a lock yields for the run (`ErrMCPSweepLocked`).
  That ends only that step, and the next run retries it. Other storage failures stop
  the run with `ErrMCPSweepFailed`.
- **Whole-run timeout.** `TENDO_DB_TIMEOUT` bounds the whole run, not each step. This
  is a declared deviation (see "Declared deviations"). Per-step bounds belong in
  `MCPService.Sweep` and are not in place.
- **Fault classes.** The sweep logs counts and fixed fault classes (`timeout`,
  `canceled`, `step_failed`, `unknown`, from `mcp_sweeper.go`), never driver
  text.
- **Lock semantics.** `lock_timeout` means the sweep itself never waits for a lock.
  Other transactions may still wait briefly on a sweep batch that holds a lock, so
  the sweep bounds its own waiting but does not promise that issuance or revocation
  is never delayed.

### What the sweep deletes

- Expiry is not revocation. The sweep deletes expired access tokens, unconsumed
  expired refresh tokens, and the codes and token rows of grants past their
  absolute expiry. It keeps each grant row, and it writes no `mcp_grant_events` row.
- Consumed refresh digests are kept until the grant ends, so replay of a rotated
  token is still detected while the grant is live.
- Unused expired authorization codes are deleted. A used code of a live grant is
  kept, because it is the replay evidence for that grant.
- A client is deleted only when it is older than 24 hours and has no grant, no
  authorization code and no pending authorization request. The delete uses
  `FOR UPDATE SKIP LOCKED`: an issuance that
  found the client holds `FOR KEY SHARE` until commit, so the sweep skips it rather
  than orphaning a code being inserted. `lock_timeout` and `SKIP LOCKED` mean the
  sweep does not wait on a lock.
- The client `NOT EXISTS` set is pinned by a test that parses the
  `SweepMCPGrantlessClients` SQL and compares its tables with every foreign key into
  `mcp_clients` in `pg_constraint` (`identity/postgres/mcp_sweep_test.go`).

### Shutdown

On shutdown the sweeper is stopped and awaited after the HTTP server drains and
before the pool closes (`serveWithSweeper`, `main.go`). A nil stop function
is a no-op, and a sweep still running at the deadline is abandoned, because the pool
close that follows is bounded by the same deadline.

## Live smoke and browser journey

- **Live smoke.** `scripts/mcp-smoke.sh` runs the Compose app with
  `TENDO_MCP_ENABLED=true` on the loopback origin `http://localhost:<port>`.
  `scripts/mcp_smoke_driver.py` acts as both the public client and the browser. The
  smoke is an entry in the required `deployment` matrix. Its coverage scope holds the
  MCP protocol and OAuth operations, and the smoke-scope exclusion is removed. Every
  captured response, including each `Set-Cookie` value as a list, goes through the
  shared checker.
- **One role per grant.** Code replay and refresh replay revoke the whole grant, so
  each grant serves one purpose: A (wrong verifier, exchange, code
  replay), B (refresh rotation, then replay of the old refresh token), C (`/mcp`
  protocol checks, then RFC 7009 revocation), D (connected-apps disconnect), E (kept
  across the kill switch), W (`tendo:write` only), R (the write-tool and
  administrator checks below), and M (a second account for cross-household
  isolation). The driver runs them in the order A, B, C, W, R, D, M, E. Each revoked
  grant records exactly its own reason: A `code_reuse`, B `replay`, C `client`,
  R `admin`, D `user`.
- **Recurrence and receipts.** The golden recurrence table is not repeated in the live
  smoke. Its MCP tool layer is `backend/internal/household/postgres/mcp_write_tools_test.go`.
  The smoke's grant R and the browser journey in `frontend/e2e/mcp-done-undo.spec.ts`
  pin the fixed short-month clamp and the anchor restoration end to end. The journey
  also checks that the item detail draws an MCP receipt exactly as it draws an app completion.
- **Kill switch.** The app alone is recreated with MCP off. All MCP routes answer
  the unknown-path 404 with no cookie, and connected apps still list the paused
  grant. After it is recreated with MCP on, grant E's refresh token rotates and the
  new access token works. The 10-minute access token is not expected to survive.
- **Installation switch.** With `TENDO_MCP_ENABLED` still on, the driver switches the
  installation off through the API. Registration, both discovery documents,
  authorize, token and `/mcp` with a valid token answer the unknown-path 404 with no
  cookie, and connected apps still list the grant. Switched on again, the same access
  token works.
- **Read tools in the smoke.** The driver checks the full tool list and calls every
  read tool on records created through the browser API. An unknown ID and another
  household's records give the same refusal, and search does not find the foreign
  item. This exercises the production adapters in `cmd/tendo`.
- **Setup smoke.** `scripts/setup-smoke.sh` runs with MCP off. It covers the
  signed-in REST operations: connected apps, the owner settings, the account and
  installation policies, the policy audit list, and the administrator grant list and
  revocations. It checks their refusals and that each revocation is audited once. It
  clears the account override and restores the installation policy's migrated defaults.
- **Disabled decision 404.** While MCP is off, the decision route answers the
  unknown-path 404 and sets no cookie. The disabled probe is asserted to match the
  unknown-path 404 (status, body bytes, `Content-Type`, `Cache-Control`, no cookie)
  and is not recorded as a fixture, because the decision 404 schema documents the
  enabled response.
- **Secrets.** Every token, code, verifier, handle, binding and session value is
  collected. None may appear in the MCP tables, neither as text nor as its raw
  decoded bytes. This proves the plaintext is absent, not which digest is stored.
  None may appear in the logs of the three app containers, which are saved before
  each recreation. A driver failure report is redacted of all of them.
- **Write tools in the smoke.** Grant R creates a fixed monthly item anchored on the
  31st through `create_item` (replayed by its key), renames it with `update_item`,
  and is refused a stale version. It completes the item on 31 January (clamped to
  28 February) with a replay of the same key, then on 28 February (restoring 31
  March), and undoes the second completion. After the create, each completion and the
  undo, the item, its `ETag` and its history are read back through the browser API.
  The Compose app runs on
  the real clock, so completion dates are past dates, never today. Grant W creates
  and replays a subject, and a read tool call is the step-up 403 naming both scopes.
- **Administrator checks in the smoke.** The account switched off refuses `/mcp` and
  refresh. The override cleared lets the same access token work and the same refresh
  token rotate, because the refusal did not consume it. A read-only account override
  (`tendo:read` only) turns `complete_item` into the scope tool error while a read tool
  still works. The administrator's revocation ends the grant, and its one `revoked` event
  has reason `admin`. Each override is cleared after its check, whether the check passes or
  fails. A clear that also fails is reported with the check's own failure.
- **Cross-household isolation.** Grant M's check covers the write tools too:
  `complete_item`, `update_item`, `create_item` and `create_subject` against another
  household's records give the same not-found result as an unknown ID, and
  PostgreSQL shows nothing written.
- **Not tested live.** Rate limits are not tripped in the live smoke, and no real AI
  client is used.
- **Browser journey 17.** The `n32` end-to-end journey runs in Chromium against the
  production binary with `TENDO_MCP_ENABLED=true` on a loopback origin. It keeps only
  what needs a real browser. Rate limits, audience, issuer, cross-household isolation,
  the CSRF Origin check and disabled MCP stay with the live smoke and unit tests.
  - A client registers with the fixed redirect `http://127.0.0.1:9/callback`. The
    browser routes that address to a page with no script, so each decision's redirect
    is caught exactly once and nothing is contacted there.
  - Signed out, the consent page asks for sign-in. A sign-in through the test IdP
    returns to the same request, not to Home.
  - The page clock is paused before the consent loads. Allow is disabled after 999 ms
    and enabled after 1000 ms.
  - Allow follows a redirect whose query keys are exactly `code`, `iss` and `state`.
    The code is exchanged, and the token's `list_households` matches the households
    the browser sees.
  - After each decision, an approve replayed with the browser's own binding cookie,
    Origin and session answers 404. Deny follows a redirect with `error`, `iss` and
    `state` and no `code`. Back navigation is not tested, because Playwright's
    Chromium has no back-forward cache.
  - Disconnect in Account asks for confirmation. Afterwards the notice is shown, no
    row remains, the server lists no grant, and a reload shows no section. The token
    then gets 401 at `/mcp` and its refresh `invalid_grant`.
- **Visual baselines.** One real authorization request serves every consent capture
  with the page clock paused: waiting and enabled Allow, dark and Czech. A carried
  `#error=` is captured on its own page. That request is then approved through the
  API and its code exchanged, so Account shows one connected app in light, dark and
  Czech, and the app is disconnected at the end.
- **Documentation claim.** The configuration reference says that Tendo is tested with
  a scripted MCP client, not with particular AI products.

## Declared deviations

Each deviation below is a choice that departs from a referenced requirement or an
earlier draft of the design, stated with its reason.

- **Dotless private-use schemes.** The #456 review text asked for a dot in the
  scheme. Cursor registers `cursor://anysphere.cursor-mcp/oauth/callback`, which has
  no dot in the scheme, so the scheme pattern does not require one.
- **`http://localhost`.** Loopback `http` redirects are accepted as RFC 8252 section
  7.3 requires for native clients. Claude Code uses `http://localhost:<port>`.
- **Scope and auth method substitution.** The server does not honor a requested
  scope or auth method. Every client is public and receives the fixed policy, so a
  client cannot widen its scope or select a secret method.
- **Unknown client at the token endpoint** is `invalid_grant` (400), not
  `invalid_client` (401), as stated under "Revocation endpoint".
- **`OAuthError.error` is widened** to the RFC 6749, RFC 7591 and RFC 8707 codes
  that the token and revocation endpoints emit.
- **Consent API casing.** The consent API under `/api/v1/mcp/` uses camelCase and
  problem+json. Only `/oauth/*` uses the RFC snake_case wire names.
- **Request logs** carry the route template only, as stated under "Audit".
- **Whole-run sweep timeout.** The sweep timeout bounds the whole run, not each step.
- **Smoke-scope exclusion.** The MCP operations were excluded from the smoke-scope
  partition until MCP could be enabled in a live smoke. They are now partitioned
  across the smoke scopes (`api/check-health.test.mjs`), with the MCP
  operations in `mcp-smoke.sh`.
- **`OPTIONS` preflight allowlist.** The OpenAPI contract forbids `options:`
  operations, so the preflight routes are named in an allowlist in the contract
  security test (`backend/cmd/tendo/security_contract_test.go`).
- **415 before rate limiting.** The media-type check runs first. It reads only the
  header and changes no state, so the limiter does not count a request that is
  refused for its media type.
- **Disabled mount keeps the routes.** A disabled mount keeps the routes mounted, so
  405 for other methods is accepted (see "Disabled" under the discovery routes).
- **Scope wire values.** The scopes `tendo:read` and `tendo:write` keep the colon form
  (see "Scopes and access policy").
- **Administrator 400 examples.** The administrator policy and settings `400`
  examples in `api/openapi.yaml` (`getAdminAccountMcpPolicy`, `getMcpSettings`) say
  "The problem carries no code". The origin middleware's forwarded-metadata 400 has
  no code, so no MCP route emits `invalid_forwarded_request`.
- **Installation switch reading.** Installation off is read as the route set and body of
  `TENDO_MCP_ENABLED` off (see "Installation switch").
- **Settings version precondition.** `If-Match` uses version 1 for a missing row,
  not version 0 (see "Version and audit").
- **Lossy migration Downs.** See "Migrations".
- **Blocked-consent hint.** The blocked card points to the administrator and to the
  person's own settings in Account (see "Consent screen").
- **Smoke coverage.** No live smoke uses a real AI client; the live smoke uses a
  scripted client. The `deployment` matrix runs `mcp-smoke.sh`.

## Migrations

- **Migration 028** creates the MCP tables and changes no existing row. Its Down
  drops the MCP tables and the grant audit, so it is lossy by design: earlier
  releases have no MCP endpoint, and the grant audit is recovered from a backup if
  needed (`028_mcp_grants.sql`).
- **Migration 029** adds the registration privileges and the retention indexes.
- **Migration 030** adds `client` to the revocation reason sets in `mcp_grants` and
  `mcp_grant_events`, and creates `mcp_authorization_requests`. Its Down maps `client`
  to `user` in both tables before it restores the 028 sets. The mapping is lossy and
  accepted, because a downgraded release has no `client` cause
  (`030_mcp_authorization_requests.sql`).
- **Migration 032** adds the policy tables and the `admin` reason. Its Down refuses
  with `RAISE EXCEPTION` once the policy was used (`032_mcp_policy.sql`). The
  policy counts as used when any of these holds: an `admin` revocation exists, any
  `mcp_policy_events` row exists, any row differs from its default, a live account
  lacks its policy row, or the installation row is missing or not at its defaults.
  Otherwise the Down restores the migration 030 reason sets, without `admin`, and
  drops the policy tables. It never maps an `admin` revocation to another cause. An
  earlier release has no policy, so a rollback after use would silently widen access
  or falsify an audited cause. Restore a backup instead.
- **Restore caveat.** A `--data-only` restore of `user_accounts` into an existing schema
  fires the policy trigger `user_accounts_mcp_account_policy`
  (`backend/internal/platform/database/032_mcp_policy.sql`) before the policy rows
  load. Restore into an empty database.
- **Revocation reason sets** by migration: 028 `user`, `password_change`,
  `admin_reset`, `cli_reset`, `account_deletion`, `replay`, `code_reuse`; 030 adds
  `client`; 032 adds `admin`.

## Rejected alternatives

- **A general OAuth framework (for example fosite).** It would add a large surface
  for the few flows Tendo needs, against SECURITY "no speculative identity
  framework".
- **Client ID Metadata Documents (CIMD).** They need outbound fetches, which
  ARCHITECTURE does not allow: it permits only optional OIDC and optional SMTP
  (`.agents/ARCHITECTURE.md`, "Operations").
  Dynamic client registration covers the supported clients.

## Residual risks and accepted limitations

- **Soft cap under concurrency.** Two registrations at the boundary may both succeed.
- **Determined client fills the cap daily.** The request limiters slow a flood but do
  not stop it.
- **`__Secure-` binding cookie sibling-subdomain risk.** A sibling subdomain can plant
  the binding cookie. Accepted, because it gains nothing over an ordinary authorize
  link.
- **Revoke-all does not exclude a concurrent authorization.** Accepted; see "Revoke-all".
- **Refusal-on-arrival focus.** A refusal on arrival that answers after the reader
  has moved focus into the settings form leaves focus on the page body when the form
  leaves. Accepted: the fallback would also move focus on a first page load, which the
  arrival rule forbids.
- **Whole-run sweep timeout.** See "Declared deviations".
- **415 before rate limiting** and **disabled 405 disclosure.** See "Declared
  deviations".
- **Accepted audit gap.** Presenting a revoked grant's code or refresh token writes no
  event (see "Accepted audit gap").
- **Expired code in lock wait.** A code may be redeemed up to one lock wait past its
  60-second expiry (see "Revocation never fails on time").
- **Session read without lock.** Code issuance reads the approving session without a
  lock (lock step 4).
- **Unlocked owner pre-read.** The owner's grant revoke reads the grant's owner
  without a lock and relies on the immutable `user_id`.
- **Token holder learns its policy.** A token holder learns whether its policy allows
  the scope of a public tool name (see "Step-up").
- **Refresh-only use after a long pause.** After a long off period only refresh tokens
  are usable (see "Operator switch").
- **Unkeyed cursor fingerprint.** The cursor binding is a replay check, not an
  authorization boundary (see "Input and output rules").
- **Scripted client only.** The live smoke uses a scripted client. No real AI client
  is claimed to have been tested.

## Consequences

- No MCP code or token row survives an account deletion or a password replacement,
  including one issued by a request that raced with it.
- A leaked refresh token is useful at most until the legitimate client next refreshes.
  After that both copies are dead and the grant is revoked.
- Grants and their events stay as minimal, secret-free history.
- Expiry is not revocation. A grant past its absolute expiry is unusable, and the
  sweep deletes its codes and token rows, keeps the grant row and writes no event.
- Clients older than 24 hours with no grant, authorization code or pending
  authorization request are deleted.
- The owner and administrator routes keep working while MCP is off, so paused grants
  can be reviewed and revoked.

## Slice labels

Code comments, tests, scripts and OpenAPI descriptions cite the slices of this ADR by
label. Each label maps to the section that now states its rule. Labels written
`V5-10 B2a` and `V5-10 B2b` in `frontend/e2e/admin-household-*.spec.ts` belong to a
different series and are not listed.

| Label | Scope | Section |
| --- | --- | --- |
| A1 | Grant store, migration 028 (`028_mcp_grants.sql` header, `V5-12 slice A1`) | "Grant store and token model" |
| A2 | Client registration, retention, migration 029 (`028`, `029` headers) | "Client registration", "Retention sweep" |
| A3a | Authorization, consent API, token, revocation, migration 030 | "Authorization, consent and redirect matching", "Token, refresh and revocation" |
| A3b | Consent screen (`webui_test.go`, `connect-errors.spec.ts`) | "Consent screen" |
| A4a | `/mcp` endpoint, kill switch, `list_households` (`mcp_endpoint.go`, `mcp_endpoint_test.go`) | "The `/mcp` endpoint", "Operator switch", "Tools and step-up" |
| A4b | Owner connected apps | "Owner connected apps" |
| A4c | Live smoke, journey, baselines, documentation | "Live smoke and browser journey" |
| A4c1b | Live MCP smoke (`scripts/mcp-smoke.sh`) | "Live smoke and browser journey" |
| A4c2 | Browser journey 17 and consent baselines | "Live smoke and browser journey" |
| A4c3 | Marker lift and user and admin documentation | "Live smoke and browser journey" |
| B1a | Access policy, migration 032 | "Scopes and access policy" |
| B1b | Administrator policy API before its split into B1b1 to B1b3 (cited by `identity/postgres/mcp_policy_test.go`) | "Administrator policy and grant administration" |
| B1b1 | Account policy API | "Administrator policy and grant administration" (Account policy, Version and audit) |
| B1b2 | Installation policy, switch, policy audit | "Operator and installation switches" (Installation switch), "Administrator policy and grant administration" (Installation policy, Policy audit list) |
| B1b3 | Administrator grant list and revocation | "Administrator policy and grant administration" (Administrator grant list) |
| B2 | Read tools | "Tools and step-up" (Tool set, Read tool contracts) |
| B3 | Write tools and step-up | "Tools and step-up" (Write tools, Step-up) |
| B4a1 | Admin installation settings screen | "Administrator and owner AI app screens" (Installation screen) |
| B4a2a | One account's access screen | "Administrator and owner AI app screens" (Account screen) |
| B4a2b | One account's connected apps screen | "Administrator and owner AI app screens" (Connected apps for one account) |
| B4a3a | Logins on the policy audit list | "Administrator policy and grant administration" (Policy audit list) |
| B4a3b | Recent changes list | "Administrator and owner AI app screens" (Recent changes) |
| B4b1 | Consent screen allowed scopes | "Authorization, consent and redirect matching" (Consent screen) |
| B4b2 | Person's own AI app settings | "Administrator and owner AI app screens" (Owner settings on Account); API in "Administrator policy and grant administration" (Owner settings) |
| B5 | Live smoke and journey | "Live smoke and browser journey" (Write tools in the smoke, Administrator checks in the smoke) |
