# ADR 0026: Token digest agility

Status: accepted

Relates to [Issue #795](https://github.com/bigtcze/tendo/issues/795). Extends
[ADR 0001](0001-local-session-model.md), [ADR 0007](0007-invitation-admission.md),
[ADR 0017](0017-password-reset-account-authority.md) and [ADR 0024](0024-invitation-digest-retention.md).

## Context

Tendo stores a digest, not the token, for every application bearer secret:
sessions, invitations, password-reset links, OIDC sign-in state, MCP codes, tokens
and consent requests. Up to v5.1.1 those digests were fixed to SHA-256. A
weakness found in SHA-256 for this use, or a policy that requires another
approved hash, would otherwise need a code change and a release for every
installation.

Changing the algorithm is a breaking event for stored data: a row written under
one digest cannot be found under another. Accepting both at once would keep an
old digest valid after the operator has chosen to retire it, which defeats the
point of a switch.

## Decision

- **Operator-selected, two algorithms.** `TENDO_TOKEN_DIGEST` is `sha256` when
  unset or empty, or `sha3-256`. Any other value stops startup, and the value is
  not echoed. No other algorithm, truncated digest or per-request negotiation is
  offered.
- **One algorithm per installation.** The chosen digest applies to every
  application token. Each credential service receives it from the composition
  root, so the flows cannot disagree. A token minted under one algorithm is
  looked up only under that algorithm.
- **Fail closed, no dual acceptance.** While a switch is in effect it refuses
  old digests. It deletes no data and changes no schema. Old-algorithm rows that
  are not removed first stay until they expire, and they become usable again if
  the installation switches back before then. A password change, admin reset or
  app disconnect removes the affected rows; sign-out with an old cookie and RFC
  7009 revocation of an old MCP token do not. The operator steps are in
  [configuration](../admin/configuration.md#switch-the-token-digest-algorithm).
- **Symmetric.** Switching back to `sha256` refuses `sha3-256` digests in the
  same way, and revives the old rows that have not yet expired and were not
  removed.
- **Older releases ignore the setting.** A rollback always uses SHA-256, so it
  invalidates tokens issued under SHA3-256 and revives SHA-256 rows that have
  not yet expired and were not removed. This is documented as a consequence, not
  hidden.
- **Out of scope.** Protocol-defined algorithms are not configurable: PKCE S256,
  SCRAM-SHA-256 for the database role, Argon2id password hashing, and OIDC
  signature algorithms. Non-secret fingerprints, ETags, idempotency and cursor
  keys are not credentials and keep SHA-256.

## Consequences

- Operators can respond to a broken digest without a code change. Each person
  signs in again. Old-algorithm pending invitations and connected apps remain
  listed but do not work; issuing a new reset link revokes the outstanding one.
- Purging old-algorithm rows on a switch would need a persisted algorithm marker
  or an operator command. Neither is part of this change, so rows wait for
  expiry.
- The digest choice is part of the deployment's configuration. It is documented
  as a fail-closed setting and is covered by an end-to-end test against
  PostgreSQL that switches the same database in both directions.
