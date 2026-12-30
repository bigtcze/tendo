# ADR 0017: Password reset requires authority over the whole account

Status: accepted

> **Amendment (ADR 0029).** Issue and redeem also require at least one of the
> target's memberships to be unmarked (`added_directly` false), that is, not
> added directly by a household administrator. Memberships created by an
> instance administrator are unmarked too. A target whose every membership was
> added directly by a household admin cannot be reset by anyone. Cancel from a household where the
> target's membership is marked needs full reset authority, otherwise it returns
> `409 password_reset_not_permitted`. Unmarked memberships keep the cancel
> behaviour below.

Amends [ADR 0014](0014-admin-password-reset.md). Builds on
[ADR 0015](0015-multi-household-membership.md) and
[ADR 0016](0016-instance-administrator.md).

## Context

ADR 0014 authorized a reset link by one household: the issuer had to be an
admin of the household in the URL and the target a member of it. Before
multi-household membership that household was the account's only one. Since
ADR 0015 an account can belong to several households, but a password, its
`credential_version` and its sessions remain account-wide. An admin of
household A could therefore replace the password of a person who is also a
member of household B, sign in as them, and read or change B's data, or bind
an OIDC identity to keep the access after the password is changed back. The
same path let a household admin take over an instance administrator. A role
in one household must not grant authority over data in another.

## Decision

- One predicate, evaluated in the database inside the reset transaction:
  the actor may reset the target only when the target has no membership in a
  household where the actor is not `admin`, and, when the target is in
  `instance_admins`, the actor is too. There is no instance-admin override for
  household membership; instance-wide account management is out of this rule.
- Issue: after the self check, the target lock and the membership lookup, and
  before the local-password fact, a failed predicate returns
  `409 password_reset_not_permitted`. No row is written and an outstanding link
  issued by someone who does hold authority is not revoked. The answer only
  tells an admin, who can already see the person as a member, that the person
  is outside their authority; it does not name the other household.
- Redeem: the existing re-authorization additionally re-evaluates the same
  predicate for the issuer against current facts. A target who joined another
  household or became an instance administrator after issue voids the link
  with the uniform `404 invalid_password_reset`, without consuming it. If the
  issuer later gains the missing authority the link works again until it
  expires, exactly like the existing issuer-role re-check.
- Redeem takes no extra lock on the user or membership rows. The token row is
  locked `FOR UPDATE` and the credential row is locked before the write;
  adding a user-row lock in a different order from issue would deadlock with a
  concurrent issue. The residual window is a membership or instance-admin
  grant committing between the predicate read and the redeem commit, which is
  the same read-committed window ADR 0014 accepted for the issuer-role check.
- Cancel (`DELETE`) revokes the target's outstanding link account-wide,
  whichever household or co-admin issued it: the link replaces the shared
  password, and revoking never grants access, so any admin of a household the
  target belongs to may cancel it. Cancel runs the same prefix as issue (admin
  of this household, not self, target account row locked
  `FOR NO KEY UPDATE`, membership) before revoking, so a cancel that overlaps
  a concurrent issue for the same account waits for it and also revokes the
  link it created; without the account-row lock it could answer `204` while
  the new link stayed usable. Cancelling a link that redemption would already
  refuse (for example one whose issuer lost authority) is harmless.
- Visibility: a household's account view reports a member's outstanding link
  when its issuer currently administers that household, whichever household
  it was issued through, so co-admins see and can cancel each other's links.
  A link from someone with no admin role in the household stays hidden: it is
  void at redemption anyway, and showing it would reveal another household's
  activity. Only `createdAt` and `expiresAt` are exposed, never the issuer or
  the issuing household.
- Issuance throttle: the per-target hourly budget is charged inside the issue
  transaction, after every authorization check above has passed, keyed by the
  target's canonical account ID from the locked row. Refused requests (another
  household's admin, self, no authority, no local password) and differently
  cased spellings of the ID therefore cannot spend a target's budget. The
  per-address limit still applies before the body is read.
- Concurrent mutual resets: two co-admins resetting each other through
  different households do not deadlock, because issue locks the target account
  row `FOR NO KEY UPDATE` (ADR 0018), which does not conflict with the
  foreign-key `KEY SHARE` the token insert takes on the issuer's row. No
  ordered locking of both account rows is needed.

## Consequences

- Behaviour change: an admin who could reset a person before this rule gets
  `409 password_reset_not_permitted` when that person also belongs to a
  household the admin does not administer, or is an instance administrator.
  The release notes must say who can reset such an account (an admin of every
  household the person belongs to; an instance administrator for an instance
  administrator) and that an outstanding link stops working if the person
  joins another household before using it.
- The web client shows a calm refusal naming the account, without the other
  household.
- Accepted residual risk: if a resetting admin later becomes an admin of every
  household the person belongs to, a link they issued earlier becomes usable
  again until it expires. The 24-hour lifetime bounds it.
- Instance-wide account management must keep this predicate, and must revoke or
  re-check outstanding links when it grants instance administrator or changes
  memberships.
- The throttle order, cross-household link visibility and cancel, and the
  mutual-reset deadlock are decided in the Decision section above.
