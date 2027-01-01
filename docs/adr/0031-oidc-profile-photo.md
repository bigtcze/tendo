# ADR 0031: SSO profile photo from the OIDC picture claim

Status: accepted. Part of issue [#939](https://github.com/bigtcze/tendo/issues/939). Not in any release yet.

Builds on [ADR 0008](0008-oidc-account-linking.md) (OIDC identity binding) and
[ADR 0020](0020-instance-admin-household-accounts.md) (the instance administrator directory).

## Context

An SSO user whose provider publishes a `picture` claim should see that photo as an avatar. The photo is a personal
fact about the account holder, and the provider's picture URL is an external resource that the installation does not
control. The design must keep the photo private to the people allowed to see the account, stop a provider URL from
becoming an SSRF primitive, and keep sign-in free of network I/O.

## Decision

- **Source: the ID token only.** The server reads `picture` from the verified ID token, the same source as the other
  profile claims. Reading claims from the userinfo endpoint is out of scope.
- **Store the URL, never the bytes.** `oidc_identities` gains `picture_url` and `picture_revision` (migration 042). The
  pair is NULL together. The runtime role gets a column-level `UPDATE` on those two columns only.
- **Refresh on every sign-in that yields an OIDC session.** Each successful OIDC sign-in or link sets or clears the
  stored photo. A usable claim gets a fresh opaque revision. An absent or invalid claim clears the photo. No claim
  value can fail a database write or a sign-in.
- **Pending continuations carry the photo.** A first-login continuation stores the picture state of the sign-in that
  created it, so the account created or linked from it gets the same photo. Discarding an account carries its stored
  photo forward the same way.
- **Validation.** A picture is stored only if it is an absolute http(s) URL with a host, no userinfo, no fragment, and
  at most 2048 bytes. Plain http is accepted only when the public origin is itself plain http.
- **Server-proxied delivery.** `GET /api/v1/users/{userId}/photo` fetches the provider URL on demand. The browser never
  loads the provider URL, so the Content-Security-Policy stays `img-src 'self'`. The response is the image bytes with
  a sniffed type limited to png, jpeg, gif and webp, `X-Content-Type-Options: nosniff` and
  `Cache-Control: private, max-age=86400`.
- **Cache-busting through `photoVersion`.** Session, member, account and administrator responses carry an optional
  `photoVersion` (absent when there is no photo, and absent when OIDC is disabled). The client appends it as `?v=`. A
  refreshed photo gets a new revision, so a stale cache entry is never shown.
- **Photo availability never fails a response.** A failed photo-version read omits the photo from that response and the
  response still succeeds. This applies to every consumer: the session, the pending continuation, the member list and
  membership role responses, the account list and detail, and the administrator account list. Household reads share one
  helper (`photoVersions`) so the rule cannot drift per caller.
- **Visibility.** The account itself, any account that shares a current household with the caller, and an instance
  administrator for a live account. Everything else, every missing photo, every failed fetch and every unusable image
  answers the same 404, so existence is not revealed. The household module owns the rule and reads only household
  tables through a narrow port. Identity supplies the stored photo through its own adapter.
- **Fetch hardening.** A five-second timeout, a 1 MiB cap, at most two redirects (a third is refused, as the OIDC client
  refuses it), no HTTPS-to-HTTP downgrade, no cookies or credentials, no environment proxy. No database transaction or
  connection is held during the fetch. Ordinary unavailable photos, including a provider non-200, are not recorded as
  faults; internal failures and timeouts are.
- **SSRF boundary.** The configured issuer origin may resolve to any address, since operators run identity providers
  on private networks. Every other destination, including each redirect hop, must be public unicast. The check runs on
  the resolved IP at dial time, so a DNS answer cannot substitute a private address. The stdlib `net/netip` package does
  the classification, with an explicit list of special-purpose ranges. No new dependencies.

## Consequences

- Sign-in does no photo I/O, so a slow or hostile provider cannot delay or fail a login.
- A photo is only as fresh as the user's last sign-in. Photos are not refreshed in the background.
- The server makes an outbound request per photo view, bounded by the five-second timeout. Browser caching limits the
  repeat fetches for one day per revision.
- Disabling OIDC makes every `photoVersion` absent and every photo request 404. Stored URLs remain in the table until the
  next sign-in clears them.
