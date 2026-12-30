# API conventions

This page states the rules that apply across `/api/v1`. The contract is [`api/openapi.yaml`](../../api/openapi.yaml). It owns every operation, path, parameter, field, enum, response and per-operation error. Do not copy those here. When this page and the contract disagree, the contract is authoritative and this page needs a fix. The locked policy is [`.agents/API_CONTRACT.md`](../../.agents/API_CONTRACT.md).

## Basics

- Base path `/api/v1`. JSON field and query parameter names are `camelCase`. Timestamps are RFC 3339 UTC. Enum and const values are lowercase `snake_case`, except field and parameter names and values fixed by a protocol.
- Authentication uses the session cookie. Household resources live under `/api/v1/households/{householdId}/...`.
- Every response carries `X-Request-ID`. JSON and problem responses carry `Cache-Control: no-store`. The contract declares this on each response.
- Instance-administrator routes under `/api/v1/admin/` use the same session, but require the instance-administrator grant. MCP tokens are never accepted there.

## Requests and origin

- Every unsafe method (`POST`, `PUT`, `PATCH`, `DELETE`) requires the canonical `Origin` header, except the MCP routes named below. A missing or foreign origin returns `403`. Two conflicting `Origin` headers return `403`.
- The only unsafe routes with a different rule are the MCP routes. `POST /oauth/register`, `POST /oauth/token` and `POST /oauth/revoke` skip the `Origin` check. `POST /mcp` accepts an absent `Origin` but refuses a foreign one.
- The two MCP metadata `GET` routes and the health probes `/health/live` and `/health/ready` also skip the check.
- An authority that does not match the configured public origin returns `421`.
- Trusted forwarded metadata that is malformed returns `400`.
- `/api/v1` request bodies are strictly decoded. Unknown or duplicate keys, `null` where the field does not allow it, wrong value types and an empty patch return `400 invalid_request`. Wrong media types return `415`. Oversized bodies return `413`. The limit is 64 KiB for items, 8 KiB for first-run setup and 4 KiB for every other `/api/v1` body. The MCP routes have their own limits and error shapes; see [ADR 0023](../adr/0023-mcp-oauth-grant-store.md).

## Evaluation order

The first failing check wins. The general order is:

1. Origin and authority (`403`, `421`, and `400` for malformed forwarded metadata).
2. Session authentication (`401`). A stale single cookie is cleared.
3. `If-Match` and `Idempotency-Key` syntax, where the route takes them.
4. Body media type, size and strict decoding.
5. Household membership and target existence. A non-member gets `404` (see [Errors](#errors)).
6. Replay lookup, for idempotent creates.
7. Field and reference validation (`422`).
8. Stored state: conflicts (`409`) and a stale version (`412`). Their order depends on the operation, as described below.

Instance-administrator routes check the grant right after the session, before steps 3 to 8.

Consequences that clients may depend on:

- A forbidden origin is rejected before session lookup.
- An authenticated member with a malformed body or key sees the syntax error before household-admin authorization.
- Subject and item PATCH report `422`, and for subjects `409`, before a stale version. Completion create and undo, account role changes, member removal and household deletion check the version first, so a stale version returns `412` before any state conflict. Reassigning a member's person reports `409 member_person_changed` first, then a stale version (`412`), then an ineligible target (`422`). The service never runs the version-guarded `UPDATE` after a failed semantic check.
- A non-member who omits `If-Match` on PATCH gets `428`. A non-member who sends a well-formed `If-Match` gets the uniform `404`. A lookup outage returns `503`.
- Completion undo validates the `undone` body before membership and item lookup. `undone: false` returns `422` before resource existence checks. Already-undone receipts replay unchanged after syntax validation, and the version comparison is skipped for them.
- Password-reset issuance counts an attempt before a malformed body is rejected. Password change spends its per-client attempt before authentication, so an unauthenticated caller uses that bucket. Forbidden-origin requests are rejected before any limiter.

## Errors

Errors use `application/problem+json` with `type`, `title` and `status`, except the OAuth and MCP protocol errors, whose shapes are in [ADR 0023](../adr/0023-mcp-oauth-grant-store.md). Errors from a route's own checks also carry a stable `code`. These carry no `code`: origin, authority and forwarded-metadata failures, unknown paths, unsupported methods, the `404` of a disabled MCP route and the `503` of `/health/ready`. The one exception is the `405` of an enabled `/mcp`, which carries `method_not_allowed`. Clients must branch on `code` and on `field` or `parameter` when they are present, and on `status` otherwise. They must not parse `detail`.

These codes are shared across routes. The contract documents the responses of each operation.

| Status | Code | Meaning |
|---|---|---|
| 400 | `invalid_request` | Malformed or ill-typed body. |
| 400 | `invalid_query` | A query parameter is malformed, repeated where one value is allowed, or names a stale cursor. `parameter` names the field. |
| 400 | `idempotency_key_required`, `invalid_idempotency_key` | The `Idempotency-Key` header is missing, or is empty, invalid or repeated. |
| 401 | `unauthenticated` | No valid session. |
| 403 | `admin_required`, `owner_required`, `local_session_required`, `instance_admin_required` | The caller is authenticated but lacks the required authority. `owner_required` is a legacy code on invitation routes. |
| 404 | `not_found` | A malformed ID, an unknown resource, a resource of another household, or a caller who is not a member. The responses are identical on purpose. |
| 404 | `invalid_invitation`, `invalid_password_reset` | A malformed, unknown, expired, revoked or used token. These are deliberately indistinguishable. |
| 404 | `account_not_found` | A direct add names a login that is unknown, deleted or still in onboarding. |
| 409 | `direct_assignment_unavailable` | A direct add while anyone can create an account. |
| 409 | `last_admin`, `last_household`, `last_instance_admin`, `already_member` | A change would leave no admin, delete the last household, remove the last instance administrator, or duplicate a membership. |
| 409 | `member_person_locked`, `member_person_exists`, `member_person_changed` | Conflicts with a member's canonical person. See [Subjects](#subjects-items-and-completions). |
| 409 | `cannot_reset_self`, `password_reset_not_permitted`, `no_local_password` | A password-reset target is not allowed. |
| 409 | `already_signed_in`, `account_not_discardable`, `cannot_delete_self` | The state does not allow the action. |
| 409 | `item_archived`, `item_done` | A completion targets an archived or done item, or an undo targets an archived item. |
| 409 | `completion_not_latest`, `completion_superseded` | An undo targets a receipt that is not the latest active one, or whose schedule state a later edit changed. |
| 412 | `precondition_failed` | `If-Match` is malformed, weak, a list or stale. |
| 428 | `precondition_required` | `If-Match` is missing on a route that requires it. |
| 413 | `content_too_large` | The body is over the route's limit. |
| 415 | `unsupported_media_type` | The body is not `application/json`. |
| 422 | `invalid_length`, `invalid_characters`, `invalid_type`, `invalid_reference`, `invalid_value`, `requires_person`, `not_eligible` | A field or reference fails validation. `field` names the property. |
| 422 | `invalid_interval`, `date_overflow` | A recurrence interval is out of range, or date arithmetic overflows. `field` is `recurrence`. |
| 422 | `idempotency_key_reused` | The same key was used with a different intent. The response has no `field`. |
| 422 | `incorrect` | The current password does not match. `field` is `currentPassword`. The caller stays signed in. |
| 429 | `rate_limited` | A limiter applies. The response has `Retry-After`, except for a household admin's direct add of an account. |
| 503 | `unavailable` | A persistence or lookup failure. No internals are exposed. |

The legacy codes `household_conflict` and `identity_not_linked` are never emitted.

Validation of subject names is 1 to 100 characters after trimming. It rejects control, format (zero-width, bidirectional) and line or paragraph separator characters. Item titles are 1 to 200 characters after trimming. Notes are 1 to 4000 characters. Notes allow newline, carriage return and tab, and reject the other forbidden characters.

## Concurrency

- Single-resource `GET` responses and the create and update responses for items and subjects return a strong `ETag` such as `"3"`. The value is the stored version, and the version is not in the body. The account read's `ETag` is the membership version. It covers role changes only and not the `passwordReset` field in the same response, so a client must not use it to decide whether a reset link is still outstanding. The contract states which operations carry an `ETag`.
- Writes to a versioned resource require exactly one strong `If-Match`. That covers `PATCH`, `PUT` and `DELETE` on such resources, and the completion `POST`. Five writes take no `If-Match`, although the `GET` on the same path returns an `ETag`: first-run setup, `PATCH` and `DELETE` on `/api/v1/session`, the `PUT` that reassigns a member's person, and the instance-administrator `PUT` that assigns an account to a household. The person `PUT` carries both subject versions in its body, and a stale one returns `412`. A missing header returns `428`. A malformed, weak, wildcard (`*`), list or stale value returns `412`. The accepted form matches `^"[1-9][0-9]*"$`.
- List responses carry no per-item `ETag` and no resource version. A caller cannot use a list as a concurrency token. The household list includes `viewerMembershipVersion`, the caller's own membership version, which a member sends as `If-Match` when leaving.
- An item, subject or household-name update increments the version even when the submitted values equal the stored ones. An unchanged account role or MCP policy or setting is a no-op: the version stays and no audit row is written.
- Completion `POST` returns a receipt without an `ETag`. Fetch the item for its current `ETag`.
- Session `ETag` identifies the session record, not the response body. A default-household change on another device does not change it, so clients must not use it to decide whether to resend a default-household selection.
- Admin writes run in one transaction. They lock the household row `FOR NO KEY UPDATE` and then re-read the caller's membership and role. `FOR NO KEY UPDATE` avoids a deadlock with the `KEY SHARE` locks that foreign keys take on the household. Two admins who demote each other concurrently leave exactly one admin. A demoted admin's in-flight admin write fails with `admin_required`.

## Idempotency

- Creates that take `Idempotency-Key` (invitations, instance-admin household creation, subjects, items and completions) require exactly one key. It is case-sensitive, 1 to 128 visible ASCII bytes (`0x21` to `0x7E`), and is not normalized.
- A subject, item or invitation key is scoped to the resource kind, the household, the authenticated actor and the key value. A household-creation key is scoped to the actor across the installation. A completion key is scoped to the item, so another user who sends the same key for that item gets `422 idempotency_key_reused`. No user can replay another user's key.
- Authorization runs on every retry: household membership or, for household creation, the instance-administrator grant. Replay lookup runs after it and before domain validation. A key stays bound to its original intent, so a retry that sends the same intent returns the original result even if later edits have changed the resource.
- The intent is the decoded creation input, with canonical UUIDs and canonical recurrence. Explicit `null` and an omitted field are different intents only where the route documents it. Subject intents include the linked person ID only when it is non-null, so the earlier fingerprint still replays.
- A matching retry returns the current representation and the original `Location`, with the `ETag` where the create response has one. It does not bump the version. An invitation retry returns `200` without the token; the other creates return `201` again.
- A different intent with the same key returns `422 idempotency_key_reused`.
- Invalid or rejected requests do not reserve a key.
- For completion create, the replay lookup runs under the item lock, before the `completedOn` check, the version check, the archived and done checks and the recurrence overflow check. The fingerprint binds the actor and whether and which `completedOn` was submitted. It excludes `If-Match` and the resolved today, so a retry after local midnight replays the same receipt.
- Completion idempotency also covers undo. After an undo, retrying the original key and body returns the same receipt with its undo metadata. It does not re-complete the item.

## Pagination

Collections return `{"items": [...], "nextCursor": string | null}`. `nextCursor` is always present and is `null` on the last page. `limit` is 1 to 100, with a default of 50, unless the operation's contract says otherwise. Invalid values return `400 invalid_query`. Unknown query parameters are ignored.

- **Cursor pagination is live keyset traversal, not a snapshot.** Each page continues from the last returned sort key and ID. Rows that do not change keep their order and are not duplicated. A row whose sort key or matching state changes between pages can move across the page boundary. Clients must not treat a multi-page walk as one consistent view.
- Cursors are opaque, versioned and unsigned. Do not build or parse them.
- Use a cursor only with the household, filters, sort and search text of the request that returned it. The server does not detect every mismatch:
  - Item lists that use a structured filter, `sort=attention_on`, `attentionDate` or `q`, and subject lists filtered by `id`, bind the cursor to the household and the query. A mismatch returns `400 invalid_query`, normally naming `cursor`.
  - Completion cursors are bound to `order`.
  - Other cursors hold only a position, so a changed filter is not refused. An invitation cursor may be reused with either `includeExpired` value.
  - Changing `limit` is always allowed.
- A cursor from a request with an attention filter or an `attentionDate` guard expires at household-local midnight. Cursors that sort only by attention do not expire that way.
- Each list's sort order, filters and cursor binding are in the contract.

## Authentication, sessions and CSRF

- Sign-in re-reads the password hash and `credential_version` with `FOR SHARE` in the transaction that inserts the session. A login that races a password reset either commits first and is then deleted by the reset, or fails as a wrong password.
- CSRF protection is the canonical `Origin` check in [Requests and origin](#requests-and-origin).
- Session cookies are `HttpOnly`. A stale single cookie is cleared on authentication failure.
- A session records its `signInMethod` (`password`, `oidc` or `legacy`) when it is created. It is never inferred from the account's sign-in methods. `legacy` means the sign-in method is unknown. A `legacy` session is treated like an OIDC session: it cannot use flows that need a password sign-in.
- A password change, reset or administrator action that changes credentials deletes the affected sessions. A member removal does not revoke sessions.

## Rate limits

Limits answer `429 rate_limited` with `Retry-After`; the direct add is the exception and sends none. The per-client and per-account buckets are separate, and a forbidden or unauthenticated request does not use the account bucket.

- Password-reset issuance and cancellation share a limit of 10 requests per client address per minute. Separately, at most 5 links can be issued per target account per hour. That per-account limit does not apply to cancellation.
- Password-reset redemption: 5 attempts per client address per minute.
- Direct add of an existing account: 5 account lookups per household admin per minute and 20 per hour.
- Self-service password change: 10 attempts per client address per minute, spent before authentication. Then 5 per account per minute and 20 per account per hour.

## Tokens and secrets

- Invitation and password-reset tokens are returned once, and the server stores only a digest. The default digest is SHA-256. Operators can select SHA3-256 with `TENDO_TOKEN_DIGEST`; see [configuration](../admin/configuration.md). Tokens are never logged or stored in cleartext.
- At most one usable password-reset link exists per account, enforced by a partial unique index.
- Tokens are never included in list responses.

## Accounts, invitations and resets

These rules hold across the invitation, account and reset routes. The routes, their bodies and their responses are in the contract.

- Household roles are `admin` and `member`. The `owner` role no longer exists. A household role is never derived from OIDC claims or email. `defaultHouseholdId` grants no access.
- Instance-administrator grants confer no household role. Their routes are in the contract. Rationale is in [ADR 0016](../adr/0016-instance-administrator.md).
- Only a current household admin manages invitations.
- Revoking an invitation does not remove members. Invitation acceptance grants the `member` role. Joining switches the account's default household to the accepted household, even if the account already belongs to others.
- An account that is not a member of the household can never be listed, reset or removed there. Responses never reveal whether a target account exists in another household.
- Removing a member is a single transaction. It revokes that member's pending invitations in the household, unlinks the member's person without archiving it, releases item responsibility (including archived and done items), revokes reset links in the household, deletes the membership, moves or clears the default household and writes an audit row. The account is kept, and its sessions are not revoked. Rationale is in [ADR 0019](../adr/0019-household-membership-removal.md).
- Password-reset issuance rules. Only a member with a local password can be reset, and only by an admin of every household the target belongs to. Only an instance administrator can reset another instance administrator. Rationale is in [ADR 0014](../adr/0014-admin-password-reset.md) and [ADR 0017](../adr/0017-password-reset-account-authority.md).
- Role-change, removal, assignment and household-deletion audit rows record the authority that was used in `actor_authority`: `household_admin`, `household_member` (leaving a household yourself) or `instance_admin`. Rationale is in [ADR 0020](../adr/0020-instance-admin-household-accounts.md).
- Password-reset redemption hashes the new password before it opens the transaction. It then locks the token row `FOR UPDATE`, and the credential row `FOR UPDATE` before the write. It increments `credential_version` and deletes every session of the target. The authority check runs again inside the transaction, so a link becomes void if the issuer loses authority.
- Local passwords are 15 to 128 characters. The rule is shared by the API and the operator CLI.
- Self-service password change requires a password session. An OIDC or `legacy` session gets `403 local_session_required` before the body is read. The new password is checked before the current one. A successful change increments `credential_version`, revokes outstanding admin reset links and deletes every session of the account, including the caller's. It then returns one new `password` session in a new cookie. If the caller loses a race with another change, the response is `422 incorrect` while the caller's session still exists, and `401` once it is gone. Rationale is in [ADR 0018](../adr/0018-local-password-change-and-cli-reset.md).
- Account deletion anonymizes the row in place, so history keeps its identifiers. A deleted account cannot sign in, be listed, assigned or invited, and its login becomes reusable. Rationale is in [ADR 0022](../adr/0022-global-account-deletion.md).

## Instance-administrator routes

- The grant check happens after the session check. A caller without the grant learns nothing from validation errors about whether a household or account exists.
- Behind the grant, unknown or malformed households and accounts, and accounts that are not members, return `404 not_found` as described in [Errors](#errors).
- Every response on these routes carries `Cache-Control: no-store`. No response carries items, subjects, `viewerRole`, password-reset facts or secrets.
- Household creation with a first admin is a single transaction, so a household never exists without an admin. Its key replay runs before field validation. A well-formed but unknown administrator account is `503 unavailable`, never `404`. Rationale is in [ADR 0021](../adr/0021-instance-admin-household-creation.md) and [ADR 0020](../adr/0020-instance-admin-household-accounts.md).
- `viewerRole` and `viewerMembershipVersion` on a household are navigation hints. They grant nothing, and every account route re-checks authority. A client refreshes them after a `403 admin_required` and before a self-leave.

## Households and sessions

- Households are listed for the caller's own memberships only. There is no global listing for admins through the member route. An unknown stored role fails the whole page closed with `503 unavailable`.
- `PATCH` on a household or admin household takes `name`, `timezone`, or both; at least one is required, and each is validated before any write. An invalid value is refused with `422` and changes nothing. Rename, time zone change and deletion require a strong `If-Match`. Deleting the last remaining household is refused. The `deletable` and `adminCount` fields are advisory hints for the admin's UI. Role changes and removals still refuse to leave a household without an admin. Rationale is in [ADR 0025](../adr/0025-household-rename-and-deletion.md).
- Selecting the default household is a navigation hint, not an authorization grant. Protected operations re-check membership. A malformed, unknown or non-member household ID returns the same `422 invalid_reference`. Selecting the current value succeeds. Concurrent selections are last-write-wins. Rationale is in [ADR 0015](../adr/0015-multi-household-membership.md).

## OIDC sign-in

- `GET /api/v1/auth/oidc` reports whether the provider is enabled. `GET /api/v1/auth/oidc/identity` is deprecated.
- Starting a flow sets a short-lived, `HttpOnly` flow cookie. The callback consumes the flow once.
- Once a request passes the origin and authority checks, the callback answers `303` with an empty body. A request that fails them gets `400`, `403` or `421` as a problem response. The callback redirects to a fixed application route. Failures expose only stable `oidcError` codes in the redirect fragment.
- First-login routing (signed in, identity conflict, or a continuation at `/login#oidc=continue`) follows [ADR 0012](../adr/0012-oidc-jit-and-verified-email.md). A continuation uses an `HttpOnly` pending cookie.
- Continuation routes that write require the canonical `Origin`. They share one limit of 10 requests per client address per minute, separate from the password sign-in limit. A caller who already has a valid session gets `409 already_signed_in`, except when cancelling the continuation. Discarding a just-created account requires a session.
- The manual account-linking start (`purpose: link`) is deprecated. Its callback still returns to `/account#oidc=connected`, so existing clients keep working.

## Subjects, items and completions

- `linkedUserId` links a subject to a member. Each membership has exactly one linked person subject, created in the same transaction as the membership. A link is descriptive only and grants no access.
- A member's person cannot be unlinked, relinked, retyped away from `person` or archived through PATCH. Reassigning a person to a member is an explicit operation with its own versioned preconditions.
- Item responsibility is a current assignment. Completion and undo do not snapshot or restore it. A composite foreign key to `household_memberships` uses `ON DELETE NO ACTION`, so the database refuses to delete a membership that still has assigned items. Member removal must clear them first, with normal version bumps.
- Item attention is derived per request from `attentionOn` and household-local today. It is never stored. A changed `attentionOn` is a user edit. Recurrence changes do not reschedule it, except through historical initialization at creation.
- A historical completion date is valid only at creation, with an enabled recurrence and no `attentionOn`, and it cannot be in the future. Today is allowed. The creation key covers the historical intent too.
- The item version is the `ETag`. A recurring item advances from its recurrence policy on completion and resets its workflow state to open. A one-off item becomes `done` and keeps its receipt in history. Archived and done items cannot be completed (`409 item_archived` or `item_done`). Unarchiving or enabling recurrence does not reopen a done item.
- Recurrence intervals are integers from 1 to 999. A non-integer JSON number is `400 invalid_request`. An integer beyond 64 bits is clamped for validation and returns `422 invalid_interval`. Date arithmetic overflow returns `date_overflow`.
- Completion undo checks, after the item lock, in this order: stored version, archived state, latest active receipt (`completion_not_latest`), then schedule state (`completion_superseded`). An already-undone receipt replays first. Undo restores the attention anchor and the prior workflow state, clears `done` for a one-off item and increments the item version. It leaves recurrence policy, title, notes and subject unchanged. It never deletes a receipt. The receipt is marked with `undoneAt` and `undoneByUserId`, and undone receipts stay in history. Undoing successive latest receipts restores the earlier cycles in reverse order. Archived and done items stay readable.
- Item search matches a literal substring of the title or notes. Case folding uses PostgreSQL's Unicode `casefold()`, which needs PostgreSQL 18 or newer. NFC normalization and `unaccent` make Czech diacritics match unaccented text in NFC and NFD input. `%`, `_`, `\` and commas are literal. An empty normalized query matches nothing.
- The summary (`items/summary`) counts the complete filtered collection. Each item is in exactly one partition, by precedence: archived, done, paused, in progress, waiting, needs attention, upcoming. `total` is the sum of the counters. Summary responses have no `ETag`.
- `mineOrUnassigned=true` on the item list and summary keeps only items assigned to the signed-in member or to nobody. The member comes from the session, never from a client-supplied id, so a client cannot widen it to another member's items. It is ANDed with every other filter, including `responsibleUserId`, so `responsibleUserId` naming another member returns nothing while `mineOrUnassigned=true` is set. It is applied before summary counts and pagination. Absent or `false` applies no such filter. Cursors bind to it only when it is `true`, so cursors from unfiltered requests are unchanged. The web app's Home (Overview) sends it; All items does not.

## Regenerating and checking the contract

- `make -C api generate` regenerates the TypeScript types in `api/generated/` and the Go models. The Go models are written to `backend/internal/platform/httpx/apimodel/apimodel.gen.go` by the settings in `api/oapi-codegen.yaml`. It uses the native Go and locked Node toolchains, and does not require Docker.
- `npm run check` in `api/` lints the contract, runs the checker tests and fails if the generated files differ from a fresh generation. The structure test enforces the shared rules of [`API_CONTRACT.md`](../../.agents/API_CONTRACT.md) across all operations: a unique camelCase `operationId`, declared tags and security, `application/problem+json` for `/api/v1` errors, `{items, nextCursor}` collections, a required strong `If-Match` where the contract requires it, and lowercase `snake_case` enum values. Each exception is named with its reason, and it fails once it is no longer needed.
- The compatibility test compares the contract with each published contract in `api/compat/`, which are vendored byte for byte and pinned by git blob ID. It runs `oasdiff breaking`, and fails on any error or warning finding under the severity levels in `api/oasdiff-severity.txt`. Additive response fields and response enum values are accepted. Removals and security changes fail. Those levels are stricter than oasdiff's defaults in a few places. The test also adds narrow checks that oasdiff does not cover, such as response-header constraints and removed `items`. After a release, its contract is vendored the same way and added to the baselines.
- `scripts/setup-smoke.sh` records real responses and validates them against the contract. A captured fixture is `{path, method, status, headers, body}`, where `path` is the OpenAPI path template. A `Set-Cookie` for the MCP consent binding also records the concrete request `url`, because the cookie path must name the same request.
- Migration 015 builds the attention-order index in a transaction. It can briefly block writes to `items`. Migration 016 installs `unaccent` and `pg_trgm` in `public`, adds a derived search column and builds a trigram index. Installing the extensions needs a migrator with trusted-extension privileges. The backfill writes every item row and holds the migration lock.
