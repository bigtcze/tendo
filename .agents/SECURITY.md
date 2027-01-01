# Security and identity contract

## Identity model
- UserAccount is a GLOBAL identity. It may have a local login/password, an OIDC identity, or both.
- Household membership is many-to-many: user <-> household, one household-scoped role per membership. Roles are `admin` and `member`. The former V1 `owner` role is retired in favour of household admin (see "Migration compatibility").
- Instance administrator is an independent, explicitly granted, installation-wide capability. It is NOT implied by household admin and is never granted by invitation, OIDC claims or household role edits.
- Household admin has no implicit cross-household authority.
- A tracked person subject needs no login.
- Authenticated human accounts only; no shared accounts, no shared privileged key.

## Authorization invariants
- Every request resolves an explicit Principal (identity + memberships/roles + instance capabilities). Local session, OIDC session and MCP OAuth are adapters that create it (ARCHITECTURE "Durable architecture rules").
- The current household MUST be explicitly selected and validated on the server, regardless of frontend state.
- Route IDs, SQL filters, search, subject references, completion history and counts MUST enforce the household boundary.
- Stale sessions, stale roles and membership removal are tested and take effect on the next request.
- 404/403 policy is consistent and must not leak inaccessible resource details (API_CONTRACT.md "Security").
- Protection is enforced in the backend. UI disabled buttons do not count as protection.
- Last-admin protection (atomic under concurrency):
  - the last active instance administrator cannot be demoted, removed or deleted;
  - the last active admin of each household cannot be demoted, removed or deleted;
  - self-removal, cross-household delete, invitation acceptance and revoked members are covered by tests.

## Local authentication
- Passwords use a modern password hash. Never reversible or plaintext.
- Browser auth uses secure HttpOnly cookies. No long-lived bearer token in localStorage.
- Local password sign-in keeps working when OIDC is unavailable.
- Public self-registration is off unless `TENDO_REGISTRATION_ENABLED` is exactly `true`. It is refused during first-run setup. It reuses local credential validation and the password-work and rate limits.
- A self-registered account starts with onboarding pending. Until its first household is created, only session reads and logout, and the household completion route, are allowed. Every other session route refuses it with 403 `onboarding_required`, including invitation joins. MCP bearer tokens are not refused with that code: a pending account's MCP token fails verification and answers 401 `invalid_token`, the same as an unknown or revoked token.
- Household creation for a self-registered account grants household admin only. It never grants instance administration.
- Local password change:
  - requires a LOCAL authenticated session, the current password, CSRF/origin protection and rate limiting;
  - a session established via OIDC cannot use this flow, even if the account also has a local password;
  - on success, other sessions and tokens are invalidated as appropriate.
- Admin CLI password reset:
  - the command is `tendo users set-password --login <login>`, interactive; its usage is documented in `docs/admin/troubleshooting.md`;
  - no password in argv, `ps`, shell history or logs; no cleartext in logs;
  - admin access is restricted through container/SSH access;
  - resets and revokes sessions and tokens.
- Admin-initiated password reset for local-password accounts:
  - only instance/household admins acting within the same household; only accounts with a local password;
  - the target must hold at least one membership not added directly by a household administrator (ADR 0029; instance-administrator assignments are not marked); issue and redeem refuse a target whose every membership was added directly;
  - a membership added directly by a household admin may be cancelled from that household only by an actor with full reset authority over the target (ADR 0029);
  - single-use, time-limited reset token stored hashed, shown ONCE; no email service;
  - throttled; audited; CSRF/authorization checked;
  - never reveals a password or lets the admin discover another user's password;
  - invalidates affected sessions/tokens after reset;
  - expired, reused, revoked and failure paths are tested.

## OIDC
- Optional. Works with PocketID and generic standards-compliant providers. Tested against a deterministic local test provider at the protocol boundary.
- Identity binding: after first login, identify by immutable (issuer, subject). Existing linked identities are authoritative by issuer+subject even if email changes.
- OIDC login alone never grants household membership. Membership requires an explicit invitation, or a direct add by the current household admin of that household (ADR 0029). A direct add is refused while `TENDO_REGISTRATION_ENABLED=true`, and the added membership is marked so that it cannot be used to reset the account's password.
- OIDC never grants instance-admin or household-admin rights by default or from claims.
- Just-in-time (JIT) account creation: a first successful OIDC login creates an account idempotently, bound to (issuer, subject). The user then sees a working signed-in state and, if not yet a member, a "join household by invitation" screen.
- Email matching and provenance:
  - Email is an optional, provenance-tracked attribute with a verification flag.
  - Obtain `email` and `email_verified` claims, or validated userinfo with the identical `sub`.
  - When BOTH sides have established email ownership, the match is unique and no conflicting identity binding exists, verified matching email MUST automatically attach OIDC to the existing account instead of creating a duplicate. Automatic attachment is permitted ONLY under these conditions; JIT creation must not bypass this resolution or unsafe-case recovery.
  - Never infer ownership from display name or unverified strings.
  - Duplicate, conflicting, unverified or absent email means NO automatic attach and NO membership merge; present an understandable, actionable recovery route.
  - Legacy v3 accounts have no email column and no recorded email: the safe recovery path is a one-time verification or admin-mediated resolution, never blanket "all old accounts are mergeable by email".
  - Concurrent callbacks and email changes are handled safely.
  - Account takeover via unverified or mutable email, issuer mismatch, or race conditions must be blocked.
- SSO profile photo (ADR 0031): the `picture` claim is read only from the verified ID token and stored as a URL, never as bytes. Sign-in performs no photo network I/O. The server fetches the URL on demand with a 5 s timeout, a 1 MiB cap, no credentials, and a public-unicast-only dial check (the configured issuer origin excepted). The photo is visible only to the account, household co-members and instance administrators, and every refusal is a 404.
- A provider outage never breaks local password login.
- Legacy manual SSO account-linking/pairing UI and flow is removed from the frontend. Existing linked identities keep signing in. Legacy API compatibility is kept or removed only after a proven-safe audit.
- Callback/state/nonce/PKCE handling and public-origin/callback URLs follow ARCHITECTURE "Reverse proxy / networking".

## Sessions
- Local session and OIDC session are distinct session kinds; the kind is recorded and drives which flows are allowed (local password change is local-only).
- Logout, password reset, admin reset and account deletion revoke affected sessions.
- Session cookies follow the canonical public URL policy for `Secure`.

## Household operations and account lifecycle
- Instance admin creates households, assigns and removes members, changes scoped roles and can delete accounts.
- Household admin manages only their own household within granted permissions.
- User account deletion:
  - an explicit, confirmed, destructive action;
  - revokes sessions, OIDC links and MCP credentials;
  - removes or anonymizes personal fields while retaining required non-identifying household completion history and references;
  - covers active items, ownership transfers, person links and multi-household members;
  - transaction and retention decisions are documented and tested.
- Stable historical task references are preserved.

## Invitations
- Cancelled or revoked invitations must not persist as secret-bearing rows. Remove the active token and optionally record a minimal redacted audit event.
- Expired invitations are purged by bounded-retention cleanup that handles the concurrent accept/revoke race.
- Migration purges existing cancelled/revoked rows with secrets while preserving history separately from invite tokens.
- Expired invitations are hidden from all frontend lists, pages and counts, even when backend cursor pagination includes them. Audit history stays intact.
- Invitation acceptance is race-tested against revocation.

## MCP (per-user OAuth)
- MCP runs over HTTPS (deployment terminates TLS at the reverse proxy) using Streamable HTTP. Use standard libraries; no speculative identity framework.
- Protocol: validate the MCP authorization revision appropriate to supported clients. Advertise Protected Resource Metadata and OAuth Authorization Server Metadata as required. Issue OAuth codes with PKCE. Use correct redirect and client-registration strategy. Access tokens are short-lived and audience-bound. Support refresh, rotation, revocation and replay protection where provided.
- OIDC login authenticates the human at the authorization step only. Never accept an upstream OIDC ID token as a Tendo MCP bearer token.
- Each MCP request resolves its own user identity and authorized households. No shared singleton user state, no globally privileged API key, no ambient cookie elevation, no token forwarding to third parties, no anonymous write endpoint, no silent PAT fallback.
- Disabled-MCP state is enforced at the endpoint, not only in admin UI.
- Effective permission, per scope (`tendo:read` and `tendo:write` are independent):
  `effective = global_MCP_enabled AND installation_enabled AND grant_consented_scope AND (most specific explicit value of: personal → household → instance)`
  - the instance value is `(admin_enabled ?? default_account_enabled) AND scope in (admin_max_scopes ?? default_max_scopes)`;
  - a personal value is Deny when the user is off or the scope is not in `user_scopes`, Allow when the scope is in `user_allowed_scopes`, and inherit otherwise;
  - a household value is inherit, allow or deny per permission; no level is a ceiling for another, and the grant never gains a scope it did not consent to;
  - the token-level union over current households only gates the token; each household tool call is checked again for its own `householdId`;
  - the user's own settings no longer only reduce; an explicit personal Allow can switch on a scope the instance or household denies;
  - re-evaluated server-side on every request;
  - revocation takes effect on the next request;
  - both UI and backend expose and verify per-user grants; mutations are audited.
- Tool surface: small and useful (households, items list/search/detail/create/update, complete/undo, schedule/repeat, history, people and things as allowed). Excluded: instance-admin tools, user deletion, permission self-elevation, arbitrary database access.
- Every MCP tool has a guarded, testable input/output schema and explicit error results, calls the existing application services and honours idempotency, audit and household isolation.
- Required negative tests: rate limits, token audience/issuer, cross-household exfiltration, unauthorized tool calls, CSRF on browser flows, disabled-MCP endpoint refusal.
- OAuth login is validated locally with a deterministic test IdP plus protocol conformance checks.

## Cryptographic agility
- The operator chooses the digest algorithm for stored application tokens (sessions, invitations, password-reset links, OIDC flow and pending handles, MCP codes, tokens and consent requests) with `TENDO_TOKEN_DIGEST`: `sha256` (default when unset or empty) or `sha3-256`. No other value is accepted, and startup stops without echoing it.
- Only the two named, standard algorithms are offered. No weak, truncated or legacy option exists, and the digest is never negotiated per request.
- The switch is fail closed while it is in effect: a token stored under one algorithm is not accepted under the other. It deletes no data, changes no schema and never runs automatically. Rows written under the old algorithm that are not removed first stay until they expire, and they become usable again if the installation switches back or rolls back to a release that uses SHA-256. While the new algorithm is active, sign-out with an old cookie and RFC 7009 revocation of an old MCP token do not remove the old row. A password change, admin reset or app disconnect does remove the affected rows. The operator steps are documented in the admin guide.
- Protocol-defined algorithms are not configurable: PKCE S256, SCRAM-SHA-256 for the PostgreSQL role, password hashing (Argon2id) and OIDC signature algorithms keep their standard definitions. Non-secret fingerprints, ETags, idempotency and cursor keys are not credentials and are out of the setting's scope.

## Logging, audit and secrets
- No secrets, passwords, OAuth tokens, session tokens, invitation tokens, password hashes or OIDC secrets in logs, audit records or API responses.
- Audit records for security-sensitive mutations (role changes, deletes, MCP grants, resets) hold minimal facts, not unnecessary household content.
- No telemetry or external tracking by default.
- Optional SMTP: TLS verifies certificates and host names with no plaintext downgrade; credentials are sent only over TLS; `none` is for a trusted internal relay only. SMTP passwords, message content, recipients and server reply text never appear in logs or errors (see ARCHITECTURE "Backend module boundaries").
- Email notification destination:
  - Self-service only, with the session cookie; no administrator, household or MCP access.
  - Stored separately from sign-in email provenance. It never authenticates, links an identity, resets a password or grants membership, and is never inferred from a login or name.
  - Usable only when verified by a code sent to that address, or, while the account has no own address, when it is the verified sign-in email of a still-linked identity of the currently configured issuer.
  - The code is random, stored only as a digest, single-use, and expires after 15 minutes or 5 wrong entries. A new address replaces the current one only after confirmation.
  - Mail to an unverified address carries only the verification message: no login, household content or user-supplied text.
  - Verification and test sends are rate limited; responses never reveal whether another account uses an address. Account deletion erases the settings, the address and any pending code.
- Household digest emails:
  - Routing: an item goes to its explicit responsible member alone, if that member has reminders on; an unassigned item goes to every member with reminders on. Routing never uses a subject, linked identity, creator, instance-admin status or default household. A member is re-checked fresh before each send; a removed member, deleted account, turned-off preference or missing destination receives nothing. A member added directly by a household admin (ADR 0029) is a member for routing like any other, so receives that household's digests and reminders without having asked to join.
  - Destination: the same verified destination rule as above (own verified address, else the verified sign-in address of a still-linked identity). No address is stored with the job.
  - Content: a digest is sent only when it has at least one item, lists at most 50 items, and contains only fixed localized template text, the household name, item titles, subject names, attention dates (or a "no date" text), a count of items not listed, and links to each listed item, to Home and to notification settings. It carries no session, token, login or server reply text. Item and Home links carry `?household=<id>` for the household the email is about; the settings link is the account page and carries no household. The recipient is a member of that household.
  - Bookkeeping: the job stores household, user, day, status, attempt count and lease times, plus sent records of item, kind and cycle. It stores no address, title or body. Sent records are deleted 30 days after their last send. Logs carry counts and fixed fault classes only.
  - Delivery is at least once in the crash window: if the mail server accepts a digest and Tendo then fails to record it (a crash, a timeout or a database failure), the digest can be sent again once its lease expires. A later scan retries only while the same household-local day is still open, with at most five attempts in total that day; each retry rechecks eligibility and what is still due, and sends nothing if nothing qualifies. After the household-local day ends, the leftover digest is closed without a send, and because the accepted send was never recorded, its attention reminders can still be due and appear again in the next day's digest; a crash before acceptance can lose that day's digest once the same-day retry window ends. See ADR 0027.

## Deployment security
- Two-service Compose only (see ARCHITECTURE "Deployment and startup"). The opt-in secret-file overlay keeps two services; root `secrets:` is permitted only in that overlay; root `configs:` stays prohibited.
- Database passwords and the setup code may come from separate mounted files through the opt-in overlay, and the OIDC client secret from its own `TENDO_OIDC_CLIENT_SECRET_FILE` mount; conflicting sources fail closed without revealing values, and rotation is documented, data-preserving and never automatic (ARCHITECTURE "Deployment and startup").
- Runtime DB role is restricted; never a superuser. See ARCHITECTURE "App startup privilege tradeoff".
- Optional HTTPS between the proxy and the app: the operator-supplied certificate and key are mounted read-only from `TENDO_TLS_DIR`; invalid or unreadable TLS settings fail startup without revealing values (ARCHITECTURE "Reverse proxy / networking").
- Host bind defaults to localhost (ARCHITECTURE "Secure host IP").
- Trusted-proxy rules: forged `X-Forwarded-*` from untrusted clients are ignored; trusted proxy CIDRs/hops only (ARCHITECTURE "Reverse proxy / networking").
- Config validation fails clearly on unsafe production settings.
- Container runs non-root with explicit writable paths.

## Migration compatibility
- Preserve stable v4 user IDs, household IDs, OIDC issuer/sub bindings, login credentials, tasks, persons/subjects and ledger entries.
- Initial instance administrator: identify the existing v4 owner/bootstrap authority using documented evidence. Do NOT grant instance-wide rights to every household admin by assumption.
- If an unambiguous mapping is not possible, FAIL CLOSED and provide a safe explicit CLI setup/recovery path.
- The migration is reviewed; no silent data overrides.

## Supply chain and vulnerability response
- Keep dependency and toolchain locks synchronized; review dependency provenance, licenses, maintenance and security advisories. Use the existing pinned and checksum-verified tooling, least-privilege CI and dependency checks; do not bypass security checks or weaken protections to get green CI.
- Third-party GitHub Actions are pinned to full commit SHAs, and third-party build and test images to their registry index digests, keeping the version visible; Renovate maintains these pins. The deployment `compose.yaml` and the project's own published image stay tag-only.
- Release artifacts require verified build provenance as specified in RELEASE_QUALITY.md. Never expose signing credentials or grant remote permissions without explicit owner authorization.
- Report vulnerabilities privately using `.github/SECURITY.md`; never disclose exploitable details in public issues or PRs before coordinated disclosure. Follow the documented maintainer response and release process.

### Supply chain automation
Controls in place: pull request dependency review (moderate and higher fails); a CodeQL gate on each pull request that reads the default-setup analysis of the head commit and fails on new serious alerts; a weekly `mise run audit` (npm audit for three trees, govulncheck for source) and the same audit in release qualification; a weekly scan of the newest attested published image binary that fails on any Go advisory except the one accepted hold, GO-2026-5932; PostgreSQL client packages installed only after the signing-key fingerprint is checked (`scripts/install-postgresql-client.sh`); the BuildKit builder image pinned by digest; the source `compose.yaml` and image of an upgrade smoke checked with `gh attestation verify` before any Docker work; and `SHA256SUMS` attached to each release and included in its attestation. Details: [assurance-case](../docs/development/assurance-case.md).

Controls that do not apply, and why they are not enforced:
- Compose and the project's own image stay tag-only, by design (see above): operators pin `TENDO_VERSION`, and digest pinning would not match release tags.
- Playwright browser downloads are not checksum-verified by this repository; `playwright install` fetches them and the locked `@playwright/test` version controls their revision.
- Apt packages rely on the repository signatures of the PGDG and Debian archives; the job does not pin package versions or hashes.
- Base-image OS packages are not scanned: the audit scans the published image's Go binary with govulncheck, not its operating-system packages. The base is a distroless image with no C library or OpenSSL (see assurance-case).
- Immutable GitHub releases are disabled; enabling them needs repository owner action.

Scope of the Docker Hub mirror (`.github/actions/docker-hub-mirror`): it only makes the daemon try `mirror.gcr.io` first for Docker Hub pulls, and falls back to Docker Hub. It does not change what is pulled. Digest-pinned references stay pinned by digest: the Dockerfile base images, the CI job and service images (referenced as `mirror.gcr.io` with a digest) and the BuildKit builder. Tag-only references are pulled by tag and are not digest-checked: `compose.yaml`'s `postgres:19.0-bookworm` and the published `ghcr.io/bigtcze/tendo` tags. Digest pins for `compose.yaml` are excluded by design (see above).

The CodeQL gate on fork pull requests is unverified. A fork pull request gets a read-only token and no repository secrets, and its token may not be able to read the Actions run or code-scanning results. The gate fails closed in that case: a fork pull request whose token cannot read those results, or whose default-setup run never starts, fails the `security` job. Nothing here grants fork tokens more access. No workaround for fork contributors is documented, because none has been verified.

## Required review
- A security design review is required before any schema or OAuth change. It documents trust boundaries, refusal cases and the no-surprise migration from released v4.0.0.

## Links
- Household scoping in storage and API: ARCHITECTURE "Identity and data scoping", API_CONTRACT.md "Resource hierarchy".
- Session and CSRF HTTP rules: API_CONTRACT.md "Security".
- Negative test requirements: TEST_STRATEGY.md "Security and identity tests".
- Acceptance: DEFINITION_OF_DONE.md "Identity, household and security".
