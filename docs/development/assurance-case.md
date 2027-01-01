# Security assurance case

This document argues why Tendo meets its security requirements and points to the tests that show it. It covers the threat model, the trust boundaries, how secure design principles are applied, how common implementation weaknesses are countered, and one section for each security property, linking the code that enforces the property to the tests that check it. It ends with the static analysis Tendo runs and the gaps that are known.

The requirements themselves are defined in [`.agents/SECURITY.md`](../../.agents/SECURITY.md) and [`.agents/ARCHITECTURE.md`](../../.agents/ARCHITECTURE.md). The decisions behind them are in the [ADRs](../adr/). This document does not restate them. To report a vulnerability, follow the [security policy](../../.github/SECURITY.md).

Test paths are relative to `backend/` unless shown otherwise. Layers: **unit** runs in `go test`; **PG** runs against real PostgreSQL in `scripts/setup-integration.sh`; **E2E** is the Playwright suite run by `scripts/e2e-smoke.sh`; **smoke** is a deployment script that runs in the `deployment` job of required CI or in release qualification ([CI job map](testing.md)); **release** is a check in the release workflow that blocks publication.

## Threat model

Tendo is a self-hosted household app. One installation serves one or more households. Each household's data is private to its members.

Assets:

- household data: people, things, items, completions and history;
- account credentials: local password hashes, session tokens, OIDC identity bindings;
- delegated access: invitation tokens, password-reset links, MCP OAuth codes, access tokens and refresh tokens;
- administrative authority: the household admin role and the instance administrator.

Attackers considered:

| Attacker | Can do | Main defenses |
|---|---|---|
| Anonymous network client | Send any HTTP request to the public URL | Origin and authority checks, authentication on every API route, rate limits, request size and time limits |
| Malicious website visited by a signed-in user | Make the browser send cross-site requests with its cookies | `SameSite=Lax` cookies, canonical `Origin` required on unsafe methods, `frame-ancestors 'none'` |
| Signed-in member of another household | Use a valid session to probe other households | Server-side membership check on every household-scoped query, identical 404s |
| Household member without the admin role | Try admin-only actions | Server-side role checks, last-admin protection |
| Holder of a stolen or leaked token | Replay a session, invitation, reset or MCP credential | Tokens stored only as digests, single use, expiry, revocation on password change, refresh-replay detection |
| Malicious or compromised OIDC provider response | Send forged or replayed ID tokens | State, nonce and PKCE, issuer and audience checks, issuer-scoped email trust |
| Malicious MCP client | Request more scope than granted, replay codes | PKCE S256, exact redirect and resource, scope intersection, refresh rotation |
| Untrusted client claiming to be the proxy | Forge `Forwarded` or `X-Forwarded-*` | Forwarded headers trusted only from `TENDO_TRUSTED_PROXY_CIDRS` |
| Attacker who substitutes a release image or file | Serve a tampered image or `compose.yaml` from a mirror, cache or modified download | Keyless Sigstore build provenance on the image and release files, verified by the release workflow before publishing and by self-hosters on request ([release signing](#release-signing)) |

Out of scope, as in the [security policy](../../.github/SECURITY.md#scope): an attacker who already controls the host, the Docker daemon, the app container or the database, and weaknesses in a reverse proxy or identity provider that the operator runs.

## Trust boundaries

1. **Browser or MCP client to reverse proxy.** Untrusted. The proxy terminates TLS and must forward exactly one sanitized hop ([reverse proxy trust boundary](../admin/reverse-proxy.md#trust-boundary)).
2. **Reverse proxy to app.** Trusted only for peers inside `TENDO_TRUSTED_PROXY_CIDRS`. Any other peer is treated as a direct client, and its forwarded headers are ignored. The published app port binds to `127.0.0.1` unless the operator opts in ([configuration](../admin/configuration.md#make-the-app-port-reachable-from-other-devices)).
3. **App to PostgreSQL.** The app serves with a restricted runtime role and refuses to start with a superuser or a role that has memberships. Only the startup phase uses the admin connection, for role bootstrap and migrations. PostgreSQL publishes no host port.
4. **App to OIDC provider.** The provider is trusted to authenticate users, not to name Tendo accounts. Its responses are checked as described in [OIDC](#oidc).
5. **Frontend to API.** The frontend is untrusted input to the API. Every authorization decision is made on the server.

## Secure design principles

This section argues how Tendo applies the Saltzer and Schroeder principles and related ones. The [properties](#properties-and-evidence) below hold the code and tests that back each claim.

| Principle | How Tendo applies it | Evidence |
|---|---|---|
| Economy of mechanism | One Go binary and one PostgreSQL database, with no message broker, cache, plugin system or outside service needed for basic use. Tendo's own code imports neither `os/exec` nor `unsafe` and is built with `CGO_ENABLED=0`; some dependencies use `unsafe` internally (`golang.org/x/sys`, and `segmentio/encoding` through the MCP SDK). This is kept by review; no lint rule enforces it. Authorization is a single membership check per household-scoped query, not a rules engine. | [ARCHITECTURE](../../.agents/ARCHITECTURE.md); [container](#container) |
| Fail-safe defaults | Every `/api/v1` route needs a session unless the contract marks it public. Unknown routes, unknown JSON keys, duplicate keys and unknown setting values are refused. Without a setup code, setup is off (503). MCP is off unless `TENDO_MCP_ENABLED` is exactly `true`, and then needs HTTPS or loopback. The published port binds to `127.0.0.1`. OIDC is off until it is configured. Startup stops on any invalid setting rather than guessing. | `cmd/tendo/security_contract_test.go` `TestComposedRoutesEnforceContractSecurity`; `internal/platform/httpx/jsonapi_test.go` `TestDecodeObjectStrictness`; `internal/identity/httpapi/setup_test.go` `TestSetupDisabled`; `internal/platform/config/mcp_enabled_test.go`; [reverse proxy trust](#reverse-proxy-trust) |
| Complete mediation | The server checks household membership and role on every request, inside the same query or transaction that reads or writes. The frontend makes no authorization decision. MCP tools run with the caller's own household access, checked on every call. | [household isolation](#household-isolation); [roles and administration](#roles-and-administration); [MCP OAuth](#mcp-oauth) |
| Open design | Security rests on secrets (tokens, password hashes, signing keys), never on hiding the code or the API. The source, the OpenAPI contract and this document are public. | `api/openapi.yaml`; this document |
| Separation of privilege | Instance administration and household administration are separate grants, and neither comes from an invitation or OIDC. An MCP consent needs both the consent handle and its `HttpOnly` binding cookie. Database migrations need the admin connection, but serving uses a restricted role. The app container still holds the PostgreSQL administrator password while it runs: in its environment in inline `.env` mode, or as a mounted file in secret-file mode, where it stays readable inside the container for its lifetime ([4.0 trade-off](https://github.com/bigtcze/tendo/releases/tag/v4.0.0)). | [roles and administration](#roles-and-administration); [MCP OAuth](#mcp-oauth); [database role and startup](#database-role-and-startup) |
| Least privilege | The app serves as a PostgreSQL role that is not a superuser and holds no memberships. The container runs as `65532` with a read-only root filesystem, no capabilities and `no-new-privileges`. MCP scopes are the intersection of what the app asked for and what the instance allows. Pull-request and `main` CI jobs get `contents: read` only, plus `actions: read` and `security-events: read` in the pull-request `security` job and `id-token: write` in the `main` Scorecard job to publish its results. Package, attestation, signing and release write permissions exist only in the tag-triggered `image` and `release` jobs. | [database role and startup](#database-role-and-startup); [container](#container); [release signing](#release-signing) |
| Least common mechanism | Households share one database and one set of tables, so every household-scoped query carries the household and membership filter itself rather than relying on a shared cache or session state. A non-member gets the same 404 as for a missing household, so the shared mechanism does not reveal which households exist. | [household isolation](#household-isolation) |
| Psychological acceptability | Safe choices are the defaults: the install guide gives exact, CI-tested commands, cookie security needs no configuration, and the reverse proxy guide has tested Caddy, Nginx and Traefik examples. Errors say what to do next without exposing internals. | [install](../admin/install.md); [reverse proxy](../admin/reverse-proxy.md) |
| Limited attack surface | Since 5.0.0 the image ships the static binary on `static-debian13` (CA certificates, user and network files, time-zone data, no C library, OpenSSL or shell); 4.0.0 and earlier ran on `base-debian13`. PostgreSQL publishes no host port. With MCP off, its routes answer like unknown paths. | [container](#container); `cmd/tendo/mcp_installation_composition_test.go` `TestInstallationOffAnswersEveryMCPPathAsTheUnknownPath` |
| Input validation with allowlists | JSON bodies are decoded against a fixed field list: valid UTF-8, known keys only, exact types and size limits. List parameters, enums, redirect URIs, `TENDO_PUBLIC_URL` and the OIDC issuer are checked against allowed forms, not denylists. | `internal/platform/httpx/jsonapi_test.go`; `internal/identity/mcp_client_test.go` `TestValidateRedirectURIPolicy`; `internal/platform/config/config_test.go` |

## Common implementation weaknesses

This section maps the [OWASP Top 10](https://owasp.org/Top10/) and the most relevant [CWE Top 25](https://cwe.mitre.org/top25/) weaknesses to how Tendo counters them.

| Weakness | Countermeasure | Evidence |
|---|---|---|
| Broken access control, missing authorization (CWE-862, CWE-863), IDOR (CWE-639) | Server-side membership and role checks on every household-scoped query. Foreign and missing IDs give the same 404. | [household isolation](#household-isolation); [roles and administration](#roles-and-administration) |
| Missing authentication (CWE-306) | The route contract test proves that every non-public `/api/v1` operation refuses a request without a session before any handler runs. | `cmd/tendo/security_contract_test.go` `TestComposedRoutesEnforceContractSecurity` |
| Cross-site request forgery (CWE-352) | `SameSite=Lax` cookies, plus the canonical `Origin` required on every unsafe method before authentication. | [cross-site request forgery and origin](#cross-site-request-forgery-and-origin) |
| Cross-site scripting (CWE-79) | JSX escaping, no raw-HTML sinks, and a strict CSP without inline scripts. | [frontend](#frontend); [HTTP hardening](#http-hardening) |
| SQL injection (CWE-89) | sqlc parameterized queries; SQL is never built from input. | [database role and startup](#database-role-and-startup) |
| OS command injection (CWE-78) | Tendo's own code runs no external commands (the MCP SDK's unused `CommandTransport` links `os/exec`); the image has no shell. | `Dockerfile`; [container](#container) |
| Memory-safety bugs (CWE-787, CWE-125, CWE-416) | Memory-safe Go built without cgo, and TypeScript in the browser. Tendo's own code does not import `unsafe`; dependencies that do (`golang.org/x/sys`, `segmentio/encoding` through the MCP SDK) are kept current through Renovate. | `Dockerfile` (`CGO_ENABLED=0`) |
| Path traversal (CWE-22) | Static files are served only from the embedded file system. | `internal/platform/webui/webui_test.go` `TestTraversalNeverEscapes` |
| Server-side request forgery (CWE-918) | The app makes outbound requests only to the configured OIDC issuer, the endpoints its discovery document names and its own readiness endpoint. On `main`, but in no release as of 2026-12-23, it also connects to the configured SMTP host when `TENDO_SMTP_ENABLED=true`. On `main`, but in no release as of 2027-01-01, it also connects to the host named in a verified ID token's `picture` claim to fetch a profile photo (ADR 0031). That fetch sends no credentials, caps the response at 1 MiB and the whole fetch at 5 s, follows at most two redirects without an HTTPS-to-HTTP downgrade, and dials only public unicast addresses, checked on the IP actually dialed; only the configured issuer origin is exempt. None is taken from a request. | [static analysis](#static-analysis) (G704 entry); [SMTP](#smtp-transport); `internal/identity/oidcprovider/photo_fetch_test.go` `TestPublicDestinationClassification`, `TestPhotoFetchDialAndRedirectRules`, `TestPhotoFetchCheckRedirect` |
| Open redirect (CWE-601) | MCP redirect URIs must match a registered URI exactly; only loopback URIs may differ in port (RFC 8252). Errors are shown by Tendo instead of redirecting. The OIDC callback redirects only to fixed app paths. | `internal/identity/mcp_redirect_test.go` `TestMCPRedirectURIMatches`; `internal/identity/httpapi/mcp_authorize_test.go` `TestAuthorizeErrorsAlwaysRedirectToConnect` |
| Weak credential storage and brute force (CWE-916, CWE-307) | Argon2id with a per-hash salt; rate limits on login, reset, password change and invitation acceptance; equal timing for unknown logins. | [local passwords and rate limits](#local-passwords-and-rate-limits) |
| Insufficient randomness, broken crypto (CWE-330, CWE-327) | Tokens are 32 bytes from `crypto/rand`; bearer tokens are stored and looked up only as digests, SHA-256 by default or SHA3-256 when the operator sets `TENDO_TOKEN_DIGEST=sha3-256`, and a switch fails closed; the setup code, password hashes and PKCE verifiers are compared in constant time. The production code has no MD5, SHA-1, DES or RC4. ID tokens accept only asymmetric algorithms (RS, PS, ES and EdDSA), never HS or `none`, and RSA signing keys below 2048 bits are refused, including after key rotation. | [sessions and cookies](#sessions-and-cookies); [OIDC](#oidc) |
| Session fixation and token replay (CWE-384, CWE-294) | A fresh session token at every sign-in; single-use codes, invitations and reset links; refresh-token rotation with replay revocation. | [sessions and cookies](#sessions-and-cookies); [MCP OAuth](#mcp-oauth); [invitations and password-reset links](#invitations-and-password-reset-links) |
| Sensitive data in logs (CWE-532) | Route templates without query strings; fixed fault classes; no credentials in startup errors. | [secrets in logs](#secrets-in-logs) |
| Resource exhaustion (CWE-400, CWE-770) | Header, read, write and idle timeouts; body and header size limits; bounded password hashing; paginated lists capped at 100. | [HTTP hardening](#http-hardening); [local passwords and rate limits](#local-passwords-and-rate-limits) |
| Race conditions (CWE-362) | Row locks, advisory locks and a global lock order. Concurrency tests prove a single outcome for OIDC account creation, invitation acceptance, refresh, demotion and removal, and the race detector runs on every unit test. | [roles and administration](#roles-and-administration); [invitations and password-reset links](#invitations-and-password-reset-links) |
| Vulnerable and outdated components | Dependabot alerts, Renovate updates, dependency review on pull requests, a weekly audit workflow (`mise run audit` for npm audit and govulncheck on the source, a govulncheck scan of the published image's binary, and a Grype scan of its Debian OS packages for fixable medium-or-higher findings), and, since v5.0.0, a static distroless runtime base without a C library or OpenSSL. | [dependencies](dependencies.md); [container](#container) |
| Software and data integrity failures | Toolchains pinned with checksums, base images pinned by digest, signed release artifacts since v5.0.0, and a signed source archive since v5.2.0. | [release signing](#release-signing) |

## Properties and evidence

### Household isolation

Enforcement: every household-scoped repository query filters by household and by the caller's membership; services map "not a member" and "does not exist" to the same error ([ADR 0002](../adr/0002-household-access-policy.md), [ADR 0015](../adr/0015-multi-household-membership.md)).

| Claim | Test | Layer |
|---|---|---|
| Non-member, malformed and missing household IDs give one identical 404 | `internal/household/httpapi/household_test.go` `TestNotFoundResponsesAreIdentical` | unit |
| Completions refuse a foreign household | `internal/item/httpapi/completion_test.go` `TestCreateCompletionHouseholdIsolation`, `TestUndoCompletionHouseholdIsolation` | unit |
| A user in two households sees each household's items, summary and subjects separately | `internal/item/postgres/item_test.go` `TestItemServiceHouseholdIsolationForDualMembers`; `internal/item/postgres/summary_test.go` `TestSummaryIsolatesDualMemberHouseholds`; `internal/subject/postgres/subject_test.go` `TestSubjectDualAdminHouseholdIsolation`; `internal/household/postgres/accounts_dual_member_test.go` `TestAccountsDualMemberHouseholdIsolation` | PG |
| Invitations of another household cannot be listed or revoked | `internal/identity/postgres/invitations_test.go` `TestInvitationPostgresNonOwnerAndForeignHouseholdIsolation` | PG |
| A foreign household looks like a missing one in the browser | `frontend/e2e/tenancy.spec.ts` `n10` | E2E |
| Through the production HTTP composition, every REST `/api/v1/households/{householdId}/…` read and write by a household admin, or by an instance administrator who is not a member, against another household's path, IDs, filters or body references answers the identical 404, an `invalid_reference` byte-identical to an unknown reference, or an empty result, without leaking it or writing any row, while the same request by its owner succeeds | `cmd/tendo/foreign_id_matrix_test.go` `TestForeignHouseholdIDsAreRefusedWithoutWritesAgainstPostgres` | PG |
| MCP read and write tools refuse every foreign household, item, subject, member or completion reference with the one not-found result and write nothing, for a household admin and for an instance administrator who is not a member; `list_households` shows only the caller's own households | `internal/household/postgres/mcp_tools_test.go` `TestMCPReadToolsRefuseEveryForeignReferenceIdenticallyAgainstPostgres`; `internal/household/postgres/mcp_write_tools_test.go` `TestMCPWriteToolsRefuseEveryForeignReferenceIdenticallyAgainstPostgres` | PG |

### Roles and administration

Enforcement: `internal/household` services check the household admin role and the instance administrator grant before any write; removals and demotions take the global lock order in [ADR 0019](../adr/0019-household-membership-removal.md) so a household can never lose its last admin.

| Claim | Test | Layer |
|---|---|---|
| Members are refused admin actions against real data, including after an in-flight demotion | `internal/household/postgres/accounts_test.go` `TestAccountsAgainstPostgres`, `TestInFlightDemotionForbidsAdminWrites` | PG |
| The refusal is 403 `admin_required` over HTTP | `internal/household/httpapi/removal_test.go` `TestRemoveMemberHTTPContractAndErrors`; `internal/household/httpapi/accounts_test.go` `TestGetAccountHTTPETagAndNotFound` | unit |
| Instance-admin routes refuse others with 403 `instance_admin_required` before validating the request | `internal/household/httpapi/admin_test.go` `TestAdminRoutesInstanceAdminGatePrecedesValidation` | unit |
| Concurrent demotions and self-leaves never leave a household without an admin | `internal/household/postgres/admin_test.go` `TestInstanceAdminCenterRacesAgainstPostgres` | PG |
| A household time zone change is refused for a member, a non-member and a foreign admin, writes nothing for them, and is allowed for the household admin and for an instance administrator without membership | `internal/household/postgres/household_lifecycle_test.go` `TestHouseholdTimezoneUpdateAgainstPostgres` | PG |
| An invalid time zone is refused with `422` before any write, and an admin route body with only a time zone reaches the core with instance-admin authority | `internal/household/httpapi/lifecycle_test.go` `TestUpdateHouseholdTimezoneValidationProblem`, `TestAdminUpdateTimezoneOnlyPassesThrough` | unit |
| A time zone change moves the household-local day for attention and reminders, leaves stored due dates and timestamps unchanged, and sends each local day's run once | `internal/item/item_test.go` `TestZoneChangeMovesDerivedAttentionAndKeepsStoredDates`; `internal/reminder/service_test.go` `TestScanZoneChangeMovesTheClaimedLocalDay`; `internal/reminder/postgres/store_integration_test.go` `TestClaimRunAndInsertIsOncePerDay` | unit; PG |
| Invitations and OIDC sign-in never grant instance administrator | `internal/identity/postgres/instance_admin_test.go` `TestInstanceAdminNotGrantedByInvitationOrOIDC` | PG |
| Deleting an account ends its sessions and memberships | `internal/household/postgres/account_deletion_test.go` `TestAccountDeletionAgainstPostgres`, `TestAccountDeletionRacesAgainstPostgres` | PG |
| A login rename is refused without the grant, for an account with a local password, and for a stale or taken login; it leaves the account and its sign-in unchanged and is audited ([ADR 0028](../adr/0028-installation-login-rename.md)) | `internal/household/postgres/login_rename_test.go` `TestLoginRenameAgainstPostgres` | PG |
| A repeat single sign-on after a rename resolves to the same account and keeps the renamed login | `internal/identity/postgres/oidc_login_candidate_test.go` `TestLoginRenameRepeatSignInKeepsRename` | PG |

### Cross-site request forgery and origin

Enforcement: `internal/platform/httpx/origin.go` refuses a wrong scheme or authority with 421 and an unsafe method without the canonical `Origin` with 403, before authentication runs. The only exemption is the MCP endpoint list, which uses bearer tokens instead of cookies.

| Claim | Test | Layer |
|---|---|---|
| Authority, `Origin` and forwarded-header rules | `internal/platform/httpx/origin_test.go` `TestOriginMiddleware`, `TestOriginRejectsUnicodeFoldedBrowserHost` | unit |
| Every unsafe `/api/v1/` operation in the OpenAPI contract needs a valid `Origin` before authentication | `cmd/tendo/security_contract_test.go` `TestContractUnsafeOperationsRequireOriginBeforeAuthentication`, `TestComposedRoutesEnforceContractSecurity` | unit |
| The exemption covers only the listed MCP method and path pairs | `internal/platform/httpx/origin_crossorigin_test.go` `TestCrossOriginAnyExemptsOnlyListedMethodAndPath`; `cmd/tendo/mcp_composition_test.go` `TestProductionOriginExemptionIsExactlyTheMCPList` | unit |
| The real proxies pass a foreign `Origin` through to a 403 | `scripts/proxy-smoke.sh` (`Origin: https://attacker.test`) | smoke |

### Sessions and cookies

Enforcement: `internal/identity/httpapi/session.go`, `oidc.go`, `oidc_pending.go` and `mcp_authorize.go` set every cookie `HttpOnly` and `SameSite=Lax`. When `TENDO_PUBLIC_URL` is https they also set `Secure`, the session and OIDC cookies use the `__Host-` prefix, and the path-scoped MCP consent cookie uses `__Secure-`. The session token is stored only as a digest, SHA-256 by default or SHA3-256 under `TENDO_TOKEN_DIGEST`, which is released in v5.2.0 ([ADR 0026](../adr/0026-token-digest-agility.md); [ADR 0001](../adr/0001-local-session-model.md)).

| Claim | Test | Layer |
|---|---|---|
| Session cookie attributes on https and http; token never in the body | `internal/identity/httpapi/session_test.go` `TestLoginCookiePolicyFollowsPublicURL` | unit |
| OIDC flow and pending-account cookies on https and http | `internal/identity/httpapi/oidc_test.go` `TestOIDCStartCookiePolicy`; `internal/identity/httpapi/oidc_pending_test.go` `TestOIDCPendingCookiePolicyOnHTTPS`, `TestOIDCPendingCancelAndDiscard` | unit |
| MCP consent cookie | `internal/identity/httpapi/mcp_authorize_test.go` `TestAuthorizeSuccessSetsBindingCookieAndNeverReadsSession`, `TestAuthorizePlainHTTPUsesUnprefixedCookie` | unit |
| Attributes survive the real proxies, with no `Domain` | `scripts/proxy_smoke_oidc.py` `assert_host_cookie_attrs` | smoke |
| Only the digest is stored; sessions expire after 30 days | `internal/identity/session_test.go` `TestLoginStoresOnlyDigestAndExpiresInThirtyDays` | unit |
| The `TENDO_TOKEN_DIGEST` setting is parsed exactly and defaults to SHA-256; the digests are the SHA-256 and SHA3-256 known answers | `internal/platform/config/token_digest_test.go` `TestLoadFromTokenDigest`; `internal/platform/security/token_digest_test.go` `TestTokenDigestKnownAnswers` | unit |
| The same PostgreSQL database switches in both directions over HTTP: old sessions 401, fresh SHA3-256 sessions 200, stored digest is SHA3-256, a SHA3-256 password change succeeds, and the switch back refuses the SHA3-256 session | `cmd/tendo/token_digest_composition_test.go` `TestTokenDigestSwitchAgainstPostgres` | PG |
| Password reset and password change end the target's other sessions | `internal/identity/postgres/password_reset_test.go` `TestPasswordResetPostgresRedeemSuccessAndFailures`; `internal/identity/postgres/password_change_test.go` `TestPasswordChangePostgresRotatesCallerAndSignsOutEverywhere`; `internal/identity/postgres/session_credential_race_test.go` `TestLoginRacingPasswordResetKeepsNoOldPasswordSession` | PG |

### Local passwords and rate limits

Enforcement: `internal/platform/security/password.go` hashes with Argon2id (64 MiB, 3 iterations, 1 lane, 16-byte salt) and bounds concurrent hashing. Unknown logins are hashed against a fixed dummy hash so they take as long as a wrong password. Limiters in `internal/identity/httpapi` answer 429 with `Retry-After`.

| Claim | Test | Layer |
|---|---|---|
| Hash format, verification and refusal of malformed hashes | `internal/platform/security/password_test.go` `TestPasswordHashAndVerify`, `TestVerifyPasswordRejectsMalformedOrUnsupportedHashes`, `TestPasswordLengthLimit` | unit |
| Hashing concurrency is bounded | `internal/platform/security/password_test.go` `TestPasswordGateBoundsConcurrentHoldersAndAdmitsAfterRelease` | unit |
| Login failures are indistinguishable and write nothing | `internal/identity/session_test.go` `TestLoginFailuresAreIndistinguishableAndCreateNothing` | unit |
| Login, password reset, password change and invitation acceptance are rate limited | `internal/identity/httpapi/session_test.go` `TestLoginRateLimits`; `internal/identity/httpapi/password_reset_test.go` `TestPasswordResetIssueStrictBodyAndLimiter`, `TestPasswordResetIssueTargetThrottle`, `TestPasswordResetRedeemHTTPContract`; `internal/identity/httpapi/password_change_test.go` `TestPasswordChangePerAccountLimit`, `TestPasswordChangeHourlyLimit`, `TestPasswordChangePerAddressLimitPrecedesAuthentication`; `internal/identity/httpapi/invitations_test.go` `TestPerClientAcceptanceRateLimits` | unit |
| A wrong current password changes nothing; concurrent changes have one winner | `internal/identity/postgres/password_change_test.go` `TestPasswordChangePostgresRejectsWithoutWriting`, `TestPasswordChangePostgresConcurrentChangesHaveOneWinner` | PG |

### Email digests

> **Unreleased as of 2026-12-23.** The email digest and SMTP delivery code is on `main` but in no release tag, including `v5.4.0`. The claims below describe `main` and are not evidence about any published artifact.

Enforcement: `internal/reminder` plans digests from pure rules and records each send in durable, lease-claimed job state; the restricted runtime role has only the grants the store needs. A household's run and its digest rows are claimed in one transaction. Delivery is at least once in the crash window ([ADR 0027](../adr/0027-email-digest-jobs.md)).

| Claim | Test | Layer |
|---|---|---|
| Attention and advance due rules, including cadence, cycle and advance-off cases | `internal/reminder/plan_test.go` `TestPlanAttentionAndAdvanceRules`, `TestPlanCoalescesOnlyCurrentDue` | Unit |
| Household run is due at 08:00 local time, across DST and two time zones | `internal/reminder/service_test.go` `TestHouseholdRunDueRules`, `TestHouseholdRunDueAcrossDST`, `TestHouseholdRunDueTwoTimezones` | Unit (injected clock) |
| A run is claimed once per day, and a failed insert does not lose the day | `internal/reminder/postgres/store_integration_test.go` `TestClaimRunAndInsertIsOncePerDay`, `TestClaimRunAndInsertIsAtomicAcrossAFailedInsert` | PostgreSQL |
| Each digest's clock is read per claim | `internal/reminder/service_test.go` `TestScanReadsClockPerDigest` | Unit |
| A crashed attempt is recovered after its lease expires; a live lease is not claimed | `internal/reminder/postgres/store_integration_test.go` `TestDigestLeaseExpiryIsRecoveredOnce` | PostgreSQL |
| Transient failures retry on the same local day with bounded backoff; permanent failure ends the day | `internal/reminder/service_test.go` `TestBackoffSchedule`, `TestRetryNeverCrossesLocalDay`; `internal/reminder/postgres/store_integration_test.go` `TestDigestRetryThenPermanentFailure`; `cmd/tendo/reminder_adapter_test.go` `TestClassifySMTPUsesRealErrorType` | Unit, PostgreSQL |
| An accepted digest writes one sent record per reminder; only the digest's done mark is guarded by attempt | `internal/reminder/postgres/store_integration_test.go` `TestRecordSentSetBasedManyItemsNullCycleAndUpdate` | PostgreSQL |
| Digests reach a real SMTP server through the real sender, in Czech and English, with the expected section titles and links | `cmd/tendo/reminder_delivery_test.go` `TestDigestDeliveryThroughRealSenderEnglish`, `TestDigestDeliveryThroughRealSenderCzech` | Integration (in-process SMTP) |
| The job starts at startup when SMTP is on, is absent when it is off, repeats and stops on shutdown | `cmd/tendo/reminder_startup_test.go` `TestReminderSweeperStartsWithSMTPAndStopsOnShutdown`, `TestReminderSweeperAbsentWithoutSMTP`, `TestReminderSweeperRepeatsUntilCancelled` | Unit |
| A slow send is not cut off by the database call timeout, and the scan has no total budget | `cmd/tendo/reminder_sweeper_test.go` `TestReminderScanIsNotCutByAnyTotalBudget`; `cmd/tendo/reminder_wiring_test.go` `TestReminderScanRunsWithoutDBTimeoutOnSends` | Unit |
| Two concurrent scanners send each digest once; a repeated or restarted scan sends nothing twice | `cmd/tendo/reminder_e2e_test.go` `TestReminderTwoScannersSendOnce`, `TestReminderRepeatedAndRestartedScanSendNothingTwice` | Integration (PostgreSQL) |
| Lease recovery: an expired lease is retried once; a live lease is skipped by a scan and refused by the store's claim; a lease that expires after local midnight is closed without a send | `cmd/tendo/reminder_e2e_test.go` `TestReminderLeaseRecovery`, `TestReminderLiveLeaseIsNotReclaimed`, `TestReminderLeaseExpiringAfterMidnightIsClosedNotSent`; store refusal in `internal/reminder/postgres/store_integration_test.go` `TestDigestLeaseExpiryIsRecoveredOnce` | Integration (PostgreSQL) |
| Transient failure then success sends once; permanent reject and exhausted attempts stop; no retry crosses local midnight | `cmd/tendo/reminder_e2e_test.go` `TestReminderTransientThenSuccessSendsOnce`, `TestReminderPermanentRejectEndsTheDay`, `TestReminderNoRetryCrossesMidnight`; `cmd/tendo/reminder_e2e_exclusion_test.go` `TestReminderExhaustedAttemptsStopTheDay` | Integration (PostgreSQL) |
| Catch-up after days offline sends only the current state; the 7-day cadence holds; an advance record does not change it | `cmd/tendo/reminder_e2e_test.go` `TestReminderCatchUpSendsOnlyCurrentState`, `TestReminderSevenDayCadence`, `TestReminderStaleAdvanceIsNotSentAfterAttentionStarts`; `cmd/tendo/reminder_e2e_cycles_test.go` `TestReminderAdvanceRecordDoesNotChangeAttentionCadence` | Integration (PostgreSQL) |
| Completion, undo, early and late completion (fixed and after-completion), month-end clamp and date change give no duplicate and start the right cycle, through the item service; a recurring undo is not resent the next day and is reminded again after 7 days | `cmd/tendo/reminder_e2e_test.go` `TestReminderCompleteThenUndoSendsNoDuplicate`; `cmd/tendo/reminder_e2e_cycles_test.go` `TestReminderEarlyAndLateCompletionFixedAndAfterCompletion`, `TestReminderRecurringUndoRemindsAgainAfterSevenDays`, `TestReminderMonthEndAnchorSendsOnTheClampedDay`, `TestReminderDateChangeStartsNewCycle` | Integration (PostgreSQL) |
| Routing: responsible member only; unassigned to every opted-in member; a reassignment after the claim and before the candidate read is respected; an instance admin without membership and a former member who created the item get nothing; an item's creator and its subject's linked person are not recipients; a member with two due items gets one digest | `cmd/tendo/reminder_e2e_test.go` `TestReminderRoutingResponsibleAndUnassigned`, `TestReminderResponsibleNotOptedInGetsNothing`; `cmd/tendo/reminder_e2e_more_test.go` `TestReminderReassignmentAfterClaimIsRespected`; `cmd/tendo/reminder_e2e_exclusion_test.go` `TestReminderInstanceAdminWithoutMembershipGetsNothing`, `TestReminderFormerMemberWhoCreatedTheItemGetsNothing`, `TestReminderCreatorAndLinkedPersonAreNotRecipients` | Integration (PostgreSQL) |
| Member, account and household removal stop mail; a member removed inside the run gets nothing | `cmd/tendo/reminder_e2e_test.go` `TestReminderRemovedMemberStopsMail`; `cmd/tendo/reminder_e2e_more_test.go` `TestReminderAccountDeletionStopsMail`, `TestReminderHouseholdDeletionStopsMail`; `cmd/tendo/reminder_e2e_exclusion_test.go` `TestReminderMemberRemovedInsideTheRunGetsNothing` | Integration (PostgreSQL) |
| A disabled preference and an unverified address get nothing; a user in two households gets one digest per household, each carrying exactly one household's titles | `cmd/tendo/reminder_e2e_test.go` `TestReminderDisabledPreferenceAndUnverifiedAddressGetNothing`, `TestReminderOneUserInTwoHouseholdsGetsSeparateDigests` | Integration (PostgreSQL) |
| Retention deletes only sent records past the cutoff; a recent record survives and the item is not resent inside 7 days | `cmd/tendo/reminder_e2e_more_test.go` `TestReminderRetentionDeletesOnlyOldRecords`, `TestReminderRetentionKeepsRecentRecordSoItIsNotResent` | Integration (PostgreSQL) |
| The restricted `tendo` role performs allowed work and is refused ungranted work | `cmd/tendo/reminder_e2e_more_test.go` `TestReminderRestrictedRoleRefusesUngrantedWork` | Integration (PostgreSQL) |
| The digest job logs counts and fixed classes only, and only when something happened | `cmd/tendo/reminder_wiring_test.go` `TestReminderLogsOnlyWhenThereIsActivity` | Unit |
| Candidates are open, not done and not archived, dated NULL, on or before today, or exactly today+3, across every workflow state; each is returned once, undated first, then by attention date and id (the id tie-break alone is not proven: removing it does not fail the test) | `internal/item/postgres/reminder_candidates_states_integration_test.go` `TestListReminderCandidatesFiltersWorkflowDoneAndArchived` | Integration (PostgreSQL) |
| A paused item sends nothing and is reminded once it is resumed on a later day | `cmd/tendo/reminder_e2e_cycles_test.go` `TestReminderPausedItemSendsNothingUntilResumed` | Integration (PostgreSQL) |
| Many due reminders are recorded in one set-based write and read back through `ListSent`: NULL cycles, an advance key beside an attention key, a second write updating `last_sent_on` | `internal/reminder/postgres/store_integration_test.go` `TestRecordSentSetBasedManyItemsNullCycleAndUpdate` | Integration (PostgreSQL) |
| A locally refused recipient is permanent; a `message`-stage fault that is not a refused recipient is transient | `cmd/tendo/reminder_adapter_test.go` `TestClassifySMTPUsesRealErrorType` | Unit |
| The run starts at 08:00 local, not 07:59 | `cmd/tendo/reminder_e2e_exclusion_test.go` `TestReminderRunStartsAtTheLocalEightOClock` | Integration (PostgreSQL, injected clock) |
| Migration 036 applies, reverts and re-applies; upgrading a populated version-35 database keeps existing rows; runtime grants are least-privilege; household and member removal cascade | `internal/reminder/postgres/migrate_reminder_test.go` `TestMigration036UpDownUp`, `TestMigration036UpgradePreservesPopulatedData`, `TestMigration036RuntimeGrantsAreLeastPrivilege`, `TestMigration036CascadesRemoveBookkeeping` | PostgreSQL |

Not covered by a test: a member removed in the short time between the recipient read and the SMTP send, who can still get that one digest. Delivery in the crash window (a lost or duplicated message) is documented in ADR 0027 and is not claimed as exactly once.

### SMTP transport

> **Unreleased as of 2026-12-23:** this transport is on `main` only and in no release tag.

Enforcement: `internal/platform/email/sender.go` refuses a server without STARTTLS in `starttls` mode and, when credentials are set, one without AUTH PLAIN, both before any envelope, and sends credentials only over TLS; `internal/platform/config/smtp.go` validates settings without dialing at startup. Transport tests use an in-process SMTP server on 127.0.0.1, never a live mail service. Rendered links are absolute URLs built from root-relative paths and the public origin given to the renderer.

| Claim | Test | Layer |
|---|---|---|
| Disabled SMTP ignores all other SMTP settings; enabled settings fail closed with value-free errors | `internal/platform/config/smtp_test.go` `TestLoadSMTPDisabledIgnoresAllOtherSettings`, `TestLoadSMTPRefusals` | unit |
| STARTTLS is required before AUTH or MAIL; AUTH needs TLS and an advertised PLAIN mechanism | `internal/platform/email/sender_test.go` `TestSendRefusesBeforeEnvelopeWhenTransportIsUnsafe`, `TestSendRefusesCredentialsOnPlaintextConnection` | unit (in-process SMTP) |
| Certificate and host name verification with STARTTLS and implicit TLS | `internal/platform/email/sender_test.go` `TestSendRefusesUntrustedCertificate`, `TestSendRefusesHostnameMismatch` | unit (in-process SMTP) |
| Rejections expose only the SMTP reply code and no recipient, body or credentials; malformed replies are redacted | `internal/platform/email/sender_test.go` `TestSendRejectionExposesOnlyReplyCode`, `TestSendMalformedReplyIsRedacted` | unit (in-process SMTP) |
| Stalled servers and cancellation are bounded | `internal/platform/email/sender_test.go` `TestSendStalledServerIsBounded`, `TestSendCancellationStopsBlockedConnection` | unit (in-process SMTP) |
| A failing or stalled QUIT after the server accepted DATA is not a send failure | `internal/platform/email/sender_test.go` `TestSendSucceedsWhenQUITFailsAfterAcceptance`, `TestSendStalledQUITIsBoundedSuccess` | unit (in-process SMTP) |
| Header injection is refused or encoded; links stay on the public origin; hostile HTML is escaped | `internal/platform/email/render_test.go` `TestBuildMessageRefusesOrEncodesHeaderInjection`, `TestRenderRefusesOffOriginPaths`, `TestRenderEscapesHostileContent` | unit |

### OIDC

Enforcement: `internal/identity/oidc_stages.go` creates random state, browser binding, nonce and PKCE verifier; `internal/identity/oidcprovider/provider.go` validates the ID token; `internal/identity/postgres/oidc_jit.go` binds accounts to the issuer and subject pair and trusts a verified email only for the issuer that verified it ([ADR 0008](../adr/0008-oidc-account-linking.md), [ADR 0012](../adr/0012-oidc-jit-and-verified-email.md)).

| Claim | Test | Layer |
|---|---|---|
| Bad signature, wrong issuer, audience or `azp`, expiry, nonce mismatch, bad subject, disallowed algorithms and undersized RSA signing keys are refused | `internal/identity/oidcprovider/provider_test.go` `TestProviderValidation`; `exchange_order_test.go` `TestExchangeValidationOrder` | unit |
| RSA signing keys below 2048 bits (RS and PS) are never cached or accepted, including after key rotation or a kid-miss refresh; compliant RSA, ES256 and EdDSA keys verify | `internal/identity/oidcprovider/keyset_test.go` `TestKeySetRejectsUndersizedRSAAndAcceptsCompliantKeys`, `TestKeyRotationCannotReintroduceUndersizedRSAKey` | unit |
| PKCE S256 challenge, nonce and state are sent, and the verifier is sent at exchange | `internal/identity/oidcprovider/provider_test.go` `TestProviderSuccessAndAuthorizationParameters`; the test provider that checks the verifier is itself tested in `internal/testoidc/provider_test.go` | unit |
| The callback is single use and strict | `internal/identity/oidc_test.go` `TestOIDCCallbackConsumeReplayCancelAndStrictParams` | unit |
| Email trust is scoped to the issuer; one account per subject under concurrency | `internal/identity/postgres/oidc_jit_test.go` `TestOIDCJITEmailTrustIsIssuerScoped`, `TestOIDCJITConcurrentCallbacksSameSubjectCreateOneUser` | PG |
| A provider outage does not affect local sign-in | `internal/identity/postgres/oidc_outage_test.go` `TestOIDCProviderOutageDoesNotAffectLocalLogin` | PG |
| The authorization URL ignores forged forwarded headers | `scripts/proxy_smoke_oidc.py` (`forged=True`) | smoke |

### MCP OAuth

Enforcement: `internal/identity/mcp_authorize.go`, `mcp_token.go` and `mcp_policy.go` implement per-user OAuth with PKCE S256, an exact resource indicator, scope intersection with the instance policy, and refresh-token rotation with replay revocation ([ADR 0023](../adr/0023-mcp-oauth-grant-store.md)).

| Claim | Test | Layer |
|---|---|---|
| PKCE is S256 with a constant-time comparison; failed exchanges create nothing | `internal/identity/mcp_oauth_test.go` `TestMCPPKCES256Matches`, `TestMCPExchangeCodeRefusalsCreateNothing` | unit |
| A missing or other resource indicator is refused with `invalid_target` | `internal/identity/mcp_authorize_test.go` `TestMCPBeginAuthorizationResourceAbsentOrConfiguredOnly`; `internal/identity/httpapi/mcp_authorize_test.go` `TestAuthorizeErrorsAlwaysRedirectToConnect` | unit |
| Refresh rotates; a replayed refresh token or code revokes the grant and deletes its secrets | `internal/identity/mcp_oauth_test.go` `TestMCPRefreshRotatesAndReplayRevokesCommitted`; `internal/identity/postgres/mcp_grants_test.go` `TestMCPCodeReuseRevokesGrantAndDeletesEverySecret`, `TestMCPConcurrentRefreshReplayExactlyOneWinner` | unit, PG |
| Only access tokens work as bearer: refresh tokens, codes, session tokens and JWT-shaped strings get 401 | `internal/household/postgres/mcp_endpoint_tokens_test.go` `TestMCPEndpointRejectsNonAccessTokensAsBearer` | PG |
| Revocation and password change stop access on the next request | `internal/household/postgres/mcp_endpoint_revocation_test.go` `TestMCPEndpointRejectsRevokedAndEndedGrantsOnTheNextRequest` | PG |
| Another account's connected apps cannot be listed or disconnected through the production HTTP composition, also by an instance administrator; the refusal equals an unknown grant's and writes nothing | `cmd/tendo/foreign_id_matrix_test.go` `TestForeignMCPGrantRevocationIsRefusedWithoutWritesAgainstPostgres` | PG |
| RFC 7009 revocation by another registered client is a silent success that revokes and writes nothing; the owning client's revocation works (service level) | `internal/household/postgres/mcp_endpoint_revocation_test.go` `TestMCPRevocationByAnotherClientIsSilentAndWritesNothingAgainstPostgres` | PG |
| The MCP endpoint refuses browser origins and a wrong host | `cmd/tendo/mcp_enabled_composition_test.go` `TestEnabledMCPEndpointRefusesBrowserOriginsAndWrongHost` | unit |

The consent handle is a bearer secret for one pending consent. The browser keeps it in the address fragment, which is never sent to a server, and in `sessionStorage` only while the person finishes the consent (`frontend/src/features/mcp/connectEntry.ts`). It is also bound to the `HttpOnly` consent cookie, so the handle alone cannot approve a consent.

| Claim | Test | Layer |
|---|---|---|
| Without this consent's binding cookie the request cannot be viewed or decided | `internal/identity/httpapi/mcp_authorize_test.go` `TestGetAuthorizationRequestRequiresSessionAndBinding`, `TestDecisionWithoutBindingCookieNeverDecides` | unit |
| A wrong binding does not consume the pending request | `internal/identity/postgres/mcp_authorize_test.go` `TestAuthorizationRequestWrongBindingIsNotConsumed` | PG |

### Invitations and password-reset links

Enforcement: invitation and reset tokens are stored as digests (SHA-256, or SHA3-256 under `TENDO_TOKEN_DIGEST`; [ADR 0026](../adr/0026-token-digest-agility.md)), are single use and expire; terminal rows keep no digest ([ADR 0007](../adr/0007-invitation-admission.md), [ADR 0024](../adr/0024-invitation-digest-retention.md), [ADR 0017](../adr/0017-password-reset-account-authority.md)).

| Claim | Test | Layer |
|---|---|---|
| Only the digest is stored; a retry returns no token | `internal/identity/postgres/invitations_test.go` `TestInvitationPostgresDigestIdempotencyConcurrencyAndAdmission` | PG |
| Accept against revoke, and concurrent accepts, have one outcome | `internal/identity/postgres/invitations_test.go` `TestInvitationPostgresConcurrentAcceptAndRevoke`; `invitations_concurrency_test.go` `TestInvitationPostgresConcurrentAcceptOneWinner` | PG |
| Terminal rows hold no digest; the sweep clears only expired digests | `internal/identity/postgres/invitations_retention_test.go` `TestInvitationRetentionTerminalRowsHoldNoDigest`, `TestInvitationRetentionSweepClearsOnlyExpiredDigests` | PG |
| A reset link from another household stays hidden from non-admins | `internal/identity/postgres/password_reset_cross_household_test.go` `TestPasswordResetPostgresLinkFromNonAdminOfHouseholdStaysHidden` | PG |

### Secrets in logs

Enforcement: the request log in `internal/platform/httpx` records route templates without query strings, replaces unsafe request IDs and logs faults with a fixed class. The serving-role check reports a fixed error without connection details.

| Claim | Test | Layer |
|---|---|---|
| Query strings and unsafe request IDs are not logged | `internal/platform/httpx/server_test.go` `TestMiddlewareRequestIDAndSafeLogging`, `TestRecordFaultRaisesAccessLogToErrorWithFixedClass` | unit |
| OIDC callback logs contain no code, state or cookie | `internal/identity/httpapi/oidc_test.go` `TestOIDCCallbackRequestLogOmitsSecrets` | unit |
| MCP logs contain no code, token or verifier | `internal/identity/httpapi/mcp_authorize_log_test.go` `TestMCPRequestLogsCarryNoSecrets` | unit |
| The serving-role check error contains no URLs or role names | `internal/platform/database/serving_role_test.go` `TestValidateServingRoleAcceptsRuntimeAndRejectsMigrator` | PG |

### Reverse proxy trust

Enforcement: `internal/platform/httpx/origin.go` reads `Forwarded` or `X-Forwarded-*` only from peers in `TENDO_TRUSTED_PROXY_CIDRS` and refuses conflicting or repeated values; `internal/platform/config` requires a canonical `TENDO_PUBLIC_URL`.

| Claim | Test | Layer |
|---|---|---|
| Forged headers from an untrusted peer are ignored; conflicting or repeated headers from a trusted peer are refused | `internal/platform/httpx/origin_test.go` `TestOriginMiddleware` | unit |
| `TENDO_PUBLIC_URL` and proxy CIDRs are validated | `internal/platform/config/config_test.go` `TestCanonicalPublicURL`, `TestLoadFromProxyCIDRs` | unit |
| Caddy, Nginx and Traefik strip client forwarding and reject a host mismatch; a direct client with forged headers gets 421 | `scripts/proxy-smoke.sh` | smoke |
| In TLS mode a direct client on the app port, over HTTPS with the canonical Host and Origin and forged `X-Forwarded-*`, gets 421: socket TLS never supplies the public origin | `backend/internal/platform/httpx/origin_tls_socket_test.go`; `backend/cmd/tendo/origin_policy_wiring_test.go`; `scripts/proxy-smoke.sh` (upstream-TLS phase, direct HTTPS 421 check) | unit, wiring, smoke |
| With the opt-in HTTPS hop, each proxy verifies the app certificate under the name `app` against the smoke CA, serves `/health/ready` and an origin-checked login through that hop, and refuses an app certificate from an untrusted CA (502 for Caddy and Nginx, 500 for Traefik, with its verification error logged); plain HTTP to the app port gets only Go's TLS refusal | `scripts/proxy-smoke.sh` (upstream-TLS phase) | smoke |
| An invalid TLS setting (cert without key, unreadable key, missing key) stops startup before any listener opens, with value-free messages | `scripts/compose-startup-smoke.sh` | smoke |
| The app's HTTPS listener serves a client that verifies its leaf (TLS 1.2 or later), and startup refuses a mismatched key, an expired or not-yet-valid leaf, and a leaf without a DNS or IP name | `backend/cmd/tendo/tls_listener_test.go` `TestTLSListenerServesOnlyVerifiedHTTPS`; `backend/internal/platform/config/tls_test.go` `TestLoadTLSConfigurationRefusals` | unit |
| The published port binds to `127.0.0.1` unless `TENDO_HOST_IP` opts in | `scripts/compose-startup-smoke.sh` | smoke |

### Database role and startup

Enforcement: `cmd/tendo/startup.go` bootstraps the runtime role and migrates with the admin connection, then serves with the runtime role only after `internal/platform/database/serving_role.go` confirms it is not elevated ([ADR 0013](../adr/0013-app-startup-database-initialization.md)). SQL is written in sqlc query files and runs as parameterized statements. Hand-written SQL is concatenated only with compile-time constants or with identifiers quoted by `pgx.Identifier.Sanitize` (the bootstrap `GRANT` statements).

| Claim | Test | Layer |
|---|---|---|
| The serving role must not be elevated or hold memberships | `internal/platform/database/serving_role_test.go` `TestValidateServingRoleAcceptsRuntimeAndRejectsMigrator` | PG |
| Bootstrap is idempotent, serialized, and refuses other roles | `internal/platform/database/bootstrap_test.go` `TestBootstrapRoleIsIdempotentAndAppliesGrants`, `TestBootstrapRoleSerializesConcurrentInstances`, `TestBootstrapRoleRefusesOtherRolesAndMissingPassword` | PG |
| Role creation sends a SCRAM-SHA-256 verifier, never the password | `internal/platform/database/bootstrap_internal_test.go` `TestCreateRuntimeRoleNeverSendsThePassword`, `TestScramSHA256VerifierMatchesPostgreSQL`, `TestRuntimeRoleVerifierRefusesNonASCIIAndSaltsFreshly` | unit |
| Dirty, newer, older or missing migration state is refused | `internal/identity/postgres/setup_test.go` `TestSetupPostgresAtomicAndSingleWinner` | PG |
| No listener opens when the privileged phase or the role check fails | `cmd/tendo/startup_test.go` `TestStartupDoesNotListenWhenPrivilegedPhaseFails`, `TestStartupDoesNotListenWhenRuntimeRoleViolatesRestriction` | unit |

### HTTP hardening

Enforcement: `cmd/tendo/main.go` `newRuntimeServer` sets header, read, write and idle timeouts and a 16 KiB header limit. `internal/platform/httpx/jsonapi.go` caps request bodies and answers 413. `internal/platform/webui/webui.go` serves only embedded files with a strict Content-Security-Policy, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin`.

| Claim | Test | Layer |
|---|---|---|
| Header timeout, idle timeout and header size limit | `cmd/tendo/runtime_test.go` `TestRuntimeServerBoundsHeadersAndIdleConnections` | unit |
| The write timeout covers the read and service budgets | `cmd/tendo/runtime_test.go` `TestRuntimeServerWriteBudgetCoversReadAndServiceBudgets` | unit |
| Body size and media type limits | `internal/platform/httpx/jsonapi_test.go` `TestReadObjectMediaTypeAndLimit` | unit |
| Exact CSP; framing, sniffing and referrer headers; no path traversal | `internal/platform/webui/webui_test.go` `TestDocumentCSPIsExactlyUnchanged`, `TestIndexFallback`, `TestConsentPageCannotBeFramed`, `TestTraversalNeverEscapes` | unit |

### Container

Enforcement: the `Dockerfile` builds a static binary (`CGO_ENABLED=0`) on the distroless `static-debian13:nonroot` base pinned by digest, which holds CA certificates, the `nonroot` user and time-zone data but no C library, OpenSSL or shell. `compose.yaml` runs the app as `65532:65532` with a read-only root filesystem, a small `noexec` `/tmp`, `no-new-privileges` and all capabilities dropped.

| Claim | Test | Layer |
|---|---|---|
| Non-root user, read-only root filesystem, no capabilities, `no-new-privileges`, PostgreSQL without a host port | `scripts/setup-smoke.sh` (`docker inspect` checks) | smoke |
| The app image contains CA certificates but no C library or OpenSSL | `scripts/setup-smoke.sh` (`docker export` file list) | smoke |

### Release signing

Enforcement: `.github/workflows/release.yml` signs the published multi-platform image digest, the `compose.yaml` and `example.env` release files, the source archive `tendo-vX.Y.Z-source.tar.gz` and the `SHA256SUMS` checksum file over the three files, with SLSA build provenance through `actions/attest` (keyless Sigstore; the certificate names the repository, the workflow file and the tag). The source archive is built from the tag by `scripts/release-source.sh`, which refuses unless the tag is the commit being released and the archive embeds that commit. Before it creates the GitHub release, the workflow runs `gh attestation verify` for the image (from GitHub's attestation API and from the registry), for `compose.yaml`, `example.env`, `SHA256SUMS` and the source archive, pinned to this repository, `.github/workflows/release.yml`, the tag and GitHub-hosted runners; the archive is also pinned to the tagged commit. GitHub's automatic "Source code" archives are not signed. Self-hosters run the same commands ([check that a release is genuine](../admin/update.md#check-that-a-release-is-genuine)). Each platform image also carries an SPDX 2.3 SBOM attested to that platform's manifest digest, generated by `scripts/release-sbom.py`, and the release job verifies both before it creates the release ([software bill of materials](release.md#software-bill-of-materials)).

| Claim | Test | Layer |
|---|---|---|
| A release is published only when the image and both files carry valid signatures from this workflow and tag. Since v5.2.0 the source archive is included in that check. Checked on `v5.4.0`: each of the four artifacts verifies with `gh attestation verify` (exit 0) on 2026-12-23 | `release.yml` job `release`, step `Verify signatures before publishing`; [`update.md`](../admin/update.md#check-that-a-release-is-genuine) | release |

Releases up to 4.0.0 were published before signing and carry no signatures. Releases 5.0.0 and 5.1.1 sign the image and the two release files but have no source archive, and the source archive is signed from v5.2.0 on. The release workflow runs only for a pushed tag; pull requests cannot run it, but they lint it with actionlint ([static analysis](#static-analysis)). Residual risk: the third-party build actions in the `image` job run in a job that may request a signing certificate, so a compromised build action could have its own output signed; the actions are pinned to the full commit SHAs of exact release tags (tag kept as a comment) and updated through reviewed Renovate pull requests ([immutable pins](dependencies.md#immutable-pins)).

### Frontend

Enforcement: the React frontend renders text through JSX escaping; production code uses no `dangerouslySetInnerHTML`, `innerHTML`, `eval` or `new Function`. The CSP forbids inline and foreign scripts. Authentication lives only in the `HttpOnly` session cookie; `localStorage` holds only theme and language.

| Claim | Test | Layer |
|---|---|---|
| An unknown OIDC error code containing markup renders as a fixed message, never as markup | `frontend/src/features/auth/Oidc.test.tsx` (`/login#oidcError=%s shows a calm notice and scrubs the fragment`) | unit |
| The CSP forbids inline scripts | `internal/platform/webui/webui_test.go` `TestDocumentCSPIsExactlyUnchanged` | unit |

## Static analysis

Every pull request and the local gate run these checks; a finding fails the build ([CI job map](testing.md)):

- `golangci-lint` with `go vet`, `staticcheck`, `errcheck` and [gosec](https://github.com/securego/gosec) for security-oriented analysis of production Go code (`backend/.golangci.yml`);
- ESLint and TypeScript strict type checking for the frontend;
- [actionlint](https://github.com/rhysd/actionlint) with ShellCheck for every GitHub Actions workflow, including the tag-only release workflow;
- dependency review on every pull request (fails at moderate or higher); the CodeQL gate on pull requests, which fails only on new serious alerts (`scripts/codeql_pr_gate.py`).

Outside the build, Dependabot alerts and Renovate updates track vulnerable and outdated dependencies ([dependencies](dependencies.md)). CodeQL default setup analyses pull request heads. The `security` job in the `required` gate reads that analysis and fails on new serious alerts; it runs no second analysis, and it also fails when a head has no analysis. The `npm audit` and `govulncheck` audit runs weekly and in release qualification, and the published-image scans (govulncheck for the Go binary, Syft and Grype for the OS packages) run weekly; none of them runs on pull requests ([dependencies](dependencies.md)).

In tests and the test-only OIDC provider (`internal/testoidc`, `test/oidc-provider`, never linked into `cmd/tendo`), only the gosec rules inherent to fixtures are accepted, such as fixed credentials and seeded `math/rand`; every other rule still fails. Each accepted production finding is an exclusion rule in `backend/.golangci.yml` that names the gosec rule, the file and, where possible, the exact source line, with the reason it cannot be exploited and the owning module. The configuration is the canonical list; the table below summarizes it. `exclusions.warn-unused` reports a rule that no longer matches anything.

| Rule | Where | Why it is accepted |
|---|---|---|
| G704 (SSRF) | `cmd/tendo/startup.go` healthcheck | Dials the app's own readiness endpoint on loopback or the operator's `TENDO_LISTEN_ADDR`; no request input reaches the URL |
| G705 (XSS) | `internal/platform/webui/webui.go` | Writes files embedded in the binary at build time, never request input |
| G115 (integer conversion) | `internal/identity/postgres/oidc_jit.go` | Intended bit-for-bit reinterpretation of a SHA-256 prefix as a PostgreSQL advisory-lock key |
| G115 | `internal/{item,subject,household}` create fingerprints | Length prefixes of fields from bodies capped far below 2^32 |
| G115 | `internal/*/postgres` page limits and recurrence intervals | Services validate or clamp limits to at most 100 (plus one look-ahead row) and validate intervals to 1..999 before the repository |
| G115 | `internal/item/postgres/item_rows.go` | Anchor days are validated to 1..31 |
| G124 (cookie attributes) | `internal/identity/httpapi` cookie writers | Cookies are `HttpOnly` and `SameSite=Lax`, `Secure` on https; see [sessions and cookies](#sessions-and-cookies) |
| G101 (hardcoded credentials) | `internal/identity/session.go`, `httpapi/mcp_token_endpoint.go` | A public dummy-password constant used for timing equalization, and the token endpoint path |

## Known gaps

These are not covered by an automated test today. None is a known vulnerability.

- No global test scans every log line for passwords and session tokens; the log tests above cover the request log, OIDC and MCP paths.
- No test runs SQL injection payloads; protection rests on sqlc's parameterized queries and the review rule that SQL is never concatenated with input.
- Bootstrap identifier quoting is not tested with an unusual database name.
- No end-to-end browser test sends a cross-origin POST; the origin rules are covered by unit and proxy smoke tests.
- No end-to-end test renders hostile text in item or subject names; rendering relies on JSX escaping and the CSP.
- No lint rule forbids `dangerouslySetInnerHTML`, `innerHTML` or `eval` in frontend production code; their absence is checked only by review.
- The page-limit conversion exclusion matches by pattern across the four PostgreSQL repository packages, and the bound it relies on is enforced by the services, not by the repositories.
