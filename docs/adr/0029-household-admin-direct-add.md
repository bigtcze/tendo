# ADR 0029: Household admins may add an existing account directly

Status: accepted

Builds on [ADR 0011](0011-household-admin-role.md),
[ADR 0014](0014-admin-password-reset.md),
[ADR 0015](0015-multi-household-membership.md),
[ADR 0017](0017-password-reset-account-authority.md) and
[ADR 0020](0020-instance-admin-household-accounts.md). Issue #943 asks for
household role administration; this ADR decides the part that adds people.

## Context

Until now a household admin could bring a person in only by sending an
invitation, which the person accepts (an instance administrator's assignment
is a separate route, ADR 0020). A
household admin who wanted to add a relative who already had an account had
to send an invitation and wait. Issue #943 asks that a household admin can
add an existing account directly, and that the instance administrator's
household routes keep their current meaning.

A direct add has a cost that an invitation does not. The added person did not
ask to join, so the membership gives an admin a power over an account whose
owner made no choice. ADR 0017 already makes a password reset depend on
authority over every household the target belongs to. A direct add would let
an admin of household A put a person into household A, which then counts as
authority over that person's account. That is the takeover ADR 0017 exists to
stop.

## Decision

- `POST /api/v1/households/{householdId}/accounts` with body `{"login": string}`
  adds the account with that login to the household as `member`. The route
  needs a session and the canonical Origin (CSRF). It is not on the MCP surface.
- Authority is the current household admin only. The check is `RequireAdmin`
  under the household lock, as for every household admin route. A non-member
  gets `404 not_found`, a plain member gets `403 admin_required`. An instance
  administrator without membership gets no extra authority here; the
  instance-admin route is unchanged.
- The role is always `member`. Promotion uses the existing role change, which
  already records its own audit row.
- Outcomes: a new membership is `201`. An account already `member` is an
  idempotent `200` with no version bump and no audit row. An account already
  `admin` is `409 already_member`.
- Check order: session, origin/CSRF, household admin check, registration
  refusal, account lookup, rate limit.
- Login lookup is one statement after the admin check: exact login, not
  deleted (`deleted_at IS NULL`), not onboarding-pending, row locked
  `FOR NO KEY UPDATE`. Legacy logins that do not match the current pattern are
  not refused. Unknown, deleted and onboarding-pending accounts all return the
  same `404 account_not_found`.
- Registration: while `TENDO_REGISTRATION_ENABLED=true`, every household admin
  gets `409 direct_assignment_unavailable`, after the admin check and before
  any account lookup. This is deliberately narrower than the issue text (see
  below). Invitations and the instance-admin route are not affected.
- The assignment core is shared with the instance-admin route. The shared
  function takes the authority and an "added directly" marker as parameters.
  Nothing else changes for the instance-admin route.
- Rate limit: per actor, with two windows: a burst of 5 per minute and 20 per
  hour. Both always run, so a denied burst still spends hourly budget. Failed
  attempts count, including an unknown login. The `429` depends only on the
  actor, so it reveals nothing about a login.
- Schema (migration 040): `household_memberships.added_directly boolean NOT
  NULL DEFAULT false` marks a membership a household admin added directly,
  without the target's consent. Instance-administrator assignments are not
  marked.
  Existing rows are `false`. Every production insert writes the column
  explicitly. The `household_member_assignments` CHECK admits
  `household_admin` as an authority, so direct adds leave an audit row.
- Password reset (ADR 0017 amendment, below): issue and redeem need at least
  one unmarked membership. Cancel from a household where the target's
  membership is marked needs full reset authority.
- Down migration 040 refuses once a marked membership or a `household_admin`
  assignment row exists. The earlier schema cannot represent either fact, and a
  silent rollback would drop the consent record. Restore a backup instead.

### Why the registration refusal is narrower than the issue

Issue #943 does not ask for a registration refusal. It asks that a household
admin can directly assign existing accounts, and it does not mention the
registration flag. The refusal below is a deliberate deviation this change
introduces, for the maintainer to accept or reject. It is narrower than any
reading that would refuse the instance administrator as well: this ADR
refuses only the household-admin route while registration is open, and only
while the flag is `true`.

The security reason: with open registration, an account can exist without
anyone's expectation. Any such account could be added by an admin who has no
connection to it. Refusing the route closes that path while open sign-up is on.
Refusing it for the instance-admin route as well would add nothing, because
that route already needs the instance-admin grant and is not reachable from a
household admin. Narrowing it keeps the instance-admin route unchanged.

## Threat model

Attacker: a household admin who wants to bring someone into a household or
to take over that person's account.

- Takeover through password reset: the added membership is marked, and reset
  issue and redeem need an unmarked membership (one not added directly by a
  household admin). A target whose only membership was added directly cannot be
  reset by anyone. A target who later leaves their
  consented household after a link was issued cannot redeem it. These are
  tested at issue and at redeem.
- Cancelling another person's reset: cancelling from a household where the
  target's membership is marked needs full reset authority over the target.
  Cancelling from a household where the membership is unmarked keeps the
  household-admin behaviour of ADR 0017.
- Probing for accounts: unknown, deleted and onboarding-pending logins give one
  identical `404`, and every attempt spends budget.
- Mass addition: the two windows bound how many accounts one admin can add.
- Privilege: the route can grant only `member`. It cannot grant instance-admin
  authority, and promotion goes through the existing audited role change.
- Authority across households: an admin of A who is a plain member of B can
  add in A and gets `403` in B.

## Accepted residual risks

- Login existence disclosure: a `404` for an unknown login and a `201` for a
  known one let an admin learn whether a login exists. The admin can already
  see members, but not logins of strangers. The budget limits how fast this can
  be probed.
- Adding someone who did not ask: the person receives a membership, its
  digests and reminders, and sees the household in their account, without
  having accepted. The marked membership limits what can be done with it, but
  not that it exists. The owner's mitigation is to remove the membership, which
  the person can do themselves only after it exists.
- Accounts self-registered while registration was open: such accounts were
  created when no one expected an administrator to add them. The narrower
  refusal only blocks the add while registration is open, so these accounts
  become addable once the operator sets `TENDO_REGISTRATION_ENABLED=false`.
  The operator can review them under Accounts in the Admin center.
- A reset link voided by a direct add into another household: a reset link is
  redeemable only while its issuer administers every household the target
  belongs to (ADR 0017, `PasswordResetPermitted` at redeem). A household admin
  of B who issued a link for a person in B, and who is not an admin of A, loses
  that link when an admin of A directly adds the person to A. This blocks
  recovery through that link. It never enables a takeover, because the redeem
  check fails closed and the direct add cannot widen what the B admin may do.
  The B admin can still cancel that link from B, because the B membership is
  unmarked and the cancel rule is unchanged there. Exits: an instance
  administrator removes the marked A membership, the person leaves A, or the CLI
  reset (`tendo users set-password`) is used.
- A promoted direct member becoming the sole admin: the household may then be
  unable to remove them or to delete the account while the last-admin rule
  holds. The existing last-admin safeguards stay in force; no new exit is
  added.
- An OIDC account without a household: after it is added, it has a household,
  so the account can no longer be discarded as "no household" by the existing
  cleanup rule.
- The household admin sees the added account's sign-in method (password, OIDC,
  or both), as they already do for members.
- The added person receives this household's digests and reminders (ADR 0027),
  as any member does.
- Remove plus invite turns the direct add into a consented membership. An
  invitation accepted after removal is an unmarked membership, so the reset
  protection then no longer applies. This follows from the invitation being the
  consent; it is the intended way to undo the restriction.

## Consequences

- Schema change: migration 040 adds the consent mark and widens one CHECK. Its
  Down refuses once used.
- Shared code: the instance-admin assignment and the household-admin direct add
  use one core. Its tests cover both callers.
- Documentation: the admin and user guides describe the direct add, the
  registration restriction and the password-reset rule.
