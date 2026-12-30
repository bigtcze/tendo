# ADR 0025: Household rename and permanent deletion

Status: accepted

Builds on [ADR 0016](0016-instance-administrator.md),
[ADR 0019](0019-household-membership-removal.md),
[ADR 0020](0020-instance-admin-household-accounts.md),
[ADR 0021](0021-instance-admin-household-creation.md) and
[ADR 0022](0022-global-account-deletion.md). Storage and the deletion function
are in migration 034.

## Context

A household can be created but not renamed or removed. A household admin, or an
installation administrator, needs to rename a household and to delete one that
is no longer used. Deletion is permanent: a household owns items, history,
people and things, invitations and reset links, so a deletion removes all of
them. Accounts are never deleted by it, because they belong to the installation
and may belong to other households.

The runtime database role must not be able to delete households by itself. Its
history tables reference households with `ON DELETE CASCADE`, so a plain
`DELETE` would silently destroy history for any caller that has the privilege.
Migration 033 removed that privilege, and migration 034 added the only path: the
`public.delete_household` function.

## Decision

### Routes and authority

| Route | Authority | Success |
| --- | --- | --- |
| `PATCH /api/v1/households/{householdId}` | household admin | `200` household, new `ETag` |
| `DELETE /api/v1/households/{householdId}` | household admin | `204` |
| `PATCH /api/v1/admin/households/{householdId}` | instance administrator | `200` admin household, new `ETag` |
| `DELETE /api/v1/admin/households/{householdId}` | instance administrator | `204` |

Both `PATCH` routes take an optional `name`, an optional `timezone`, or both,
and at least one of them. Each is applied in one transaction under the same lock
and version check, with one version bump. An omitted field keeps its stored
value; a body with neither field, or with `null`, is `400 invalid_request`.

The two families share one core, `household.LifecycleService`. Only the
`authority` argument differs (`household_admin` or `instance_admin`), so the
lock order, the version check, the name rules and the last-household rule exist
once. The admin routes sit inside the existing instance-administrator group, so
the grant is checked before any parameter, body or lookup.

Refusals follow the existing vocabulary:

- A non-member and an unknown or malformed household are the same
  `404 not_found`.
- A member calling the household route is `403 admin_required`. An
  instance-administrator refusal is `403 instance_admin_required`.
- `If-Match` is required. Missing is `428 precondition_required`; malformed,
  weak, listed or stale is `412 precondition_failed`. The parser is the
  existing `httpx.ParseIfMatch`.
- Deleting the last household is `409 last_household` and changes nothing.
- A rename violation is `422` with `field: name` and the same codes as
  household creation (`invalid_length`, `invalid_characters`). Name validation
  is `validateHouseholdName`, the rule set creation already uses.
- A time zone violation is `422` with `field: timezone` and
  `code: invalid_iana_timezone`. Zone validation is `validateTimezone`, the rule
  set household setup already uses. Validation runs before any write, so a
  refused request changes neither field.
- Infrastructure failure is opaque `503 unavailable`.

### Time zone change

A household admin, or an instance administrator, may change the household time
zone with the same `PATCH` routes and the same authority, lock and version rules
as a rename. The change touches only the `timezone` column of that household.

- Stored values are not rewritten. Due dates, completions, history and every
  other timestamp keep the values they were stored with.
- Derived values follow the new zone from the next read. Attention states and
  household-local dates are computed per request from the household's current
  zone, so the new zone applies as soon as the change commits.
- Reminders follow the new zone. A household's run is claimed for its local day
  only when that day is strictly later than the last claimed day
  (`reminder_household_runs`), so a change within one local day sends nothing
  again, and a move back to an earlier day claims nothing. A digest row is
  replaced only by a later day. Before each digest is sent, the scan compares
  the digest's day with the household's local day under the current zone; a
  digest that no longer matches is closed without a send and marked `failed`,
  so a late scan never mails a stale day. The service claims the new zone's day
  in `TestScanZoneChangeMovesTheClaimedLocalDay`, and the once-per-day claim rule
  is tested against PostgreSQL in `TestClaimRunAndInsertIsOncePerDay`.
- If the zone moves back to an earlier day before a later day's digest is sent,
  that digest no longer matches the local day, so it is closed as `failed`
  without a send, and no sent record is written for it. The later day's run stays
  claimed, so it is not claimed again. Nothing is mailed twice; the trade-off is
  that the later day's digest is not mailed.
- The admin screens do not read item lists, so they need no item refresh. Item
  queries are dropped when unmounted (`gcTime: 0`), so Home and All items read
  the new zone on their next mount.

### SECURITY DEFINER deletion

`public.delete_household` runs as the migrator with
`SET search_path = pg_catalog, pg_temp`. It is the only code path that can
remove a household row, so the cascade into history and audit tables happens
there and nowhere else. It takes the authority as an argument and checks it
under its own locks, so a caller cannot pass `instance_admin` without the grant.
The function raises SQLSTATEs (`TD404`, `TD403`, `TD412`, `TD409`) that the
adapter maps one to one onto household errors. Each refusal happens before any
write, so a refused call leaves nothing behind.

Every deletion appends one row to `household_deletions`: household id, actor,
authority and time. There is deliberately no foreign key to `households`, so
the record survives the household it describes. It copies no name, timezone or
content.

### Lock order

Deletion follows the ADR 0019 global order as implemented in
`public.delete_household` (migration 034). Each step takes the lock named, in
this order, and every check that depends on a lock runs under that lock:

1. `installation_state FOR UPDATE`, taken first by every deletion. It is the
   serialization point for deletions: two deletions, of the same or different
   households, queue here. The `setup_required` flag is read under this lock, so
   an instance administrator is refused while setup is required, as the Go gate
   refuses it ([ADR 0020](0020-instance-admin-household-accounts.md)).
2. The household row, `FOR NO KEY UPDATE` (ADR 0019 step 2). A missing row is
   `TD404`. `NO KEY UPDATE` is deliberate: a `FOR UPDATE` here would block the
   `KEY SHARE` that an invitation acceptance takes when it inserts the
   membership, and acceptance holds the invitation before it reaches the
   household, so the two would deadlock.
3. The authority: for a household admin, the caller's membership role; for an
   instance administrator, the live `instance_admins` grant.
4. The version check against the expected `If-Match` version (`TD412`).
5. The last-household count (`TD409`).
6. The household's invitations, `FOR UPDATE`, in ascending id order (ADR 0019
   step 3). An acceptance in flight locks its invitation before its account and
   before its `KEY SHARE` on the household, so the deletion waits for it here
   rather than after the household lock it cannot get.
7. The member accounts, `FOR NO KEY UPDATE`, in ascending id order (ADR 0019
   step 4). The member set is read after step 6, so a member who has just
   accepted is included.
8. The `household_deletions` record, then the default-household reassignment,
   then the cascading `DELETE`. The `DELETE` upgrades the household lock from
   step 2 to a full row lock. The acceptance cycle is excluded by steps 6 and 7,
   which take the invitation and the account before the `DELETE`. Item, subject
   and completion inserts take `KEY SHARE` on the household through their
   foreign key and wait on no lock the deletion holds, so they do not form a
   cycle. The acceptance cycle is covered by a PostgreSQL test; the item and
   subject case is argued from the lock modes and is not separately tested.

An update (name, time zone or both) runs in `household_lifecycle.go`. It checks authority through the shared
`RequireAdmin` protocol, which takes the household row `FOR NO KEY UPDATE`
through the caller's membership, then locks the household with
`LockHouseholdForUpdate`, also `FOR NO KEY UPDATE`. An update changes no
column that a foreign key references, so this is the mode ADR 0019 step 2 calls
for. An update stops after step 2 and does not touch invitations, accounts or the
cascade.

Both paths read every invariant under these locks and never at
`REPEATABLE READ`, as ADR 0019 requires.

Retry: the deletion does not retry on `40P01`. Its only waits are on locks
ordered before any lock it holds, so a deadlock with it needs a transaction that
holds an invitation, an account or a household lock the deletion has not yet
taken and then waits on the deletion's rows. The acceptance race is the case
that did, and it is removed by the order above. A deadlock still surfaces as
`503 unavailable`; the client retries the whole request, and the version check
makes a repeated deletion safe.

### Last-household invariant under concurrency

At least one household must remain. Two concurrent deletions must not both
succeed. The count in step 5 is a plain `count(*)` and is not itself locked.
The guarantee comes from step 1: every deletion takes the single
`installation_state` row first, so deletions serialize, and the second one
counts after the first one's `DELETE` has committed. The second sees one
household fewer and refuses with `409 last_household`, changing nothing.
The deletable check and the count in the service are advisory only.

### Retention

The deletion is permanent. What remains afterwards:

- the `household_deletions` record described above;
- each account, which is never deleted by a household deletion.

Nothing else from the household survives. In particular, items, history,
people and things, invitations, reset links and household audit records are
removed.

### Default household reassignment

A user's default household (`user_accounts.default_household_id`) can point at
the household being deleted. The deletion moves each affected member's default
to their lowest-id remaining household, or to none when they have no other
household. The default is a navigation hint, so the reassignment never grants
access, and a member is never left pointing at a household they no longer
belong to.

### Idempotency-Key after deletion

The household was created with an `Idempotency-Key` on the creation route, which
is recorded in `household_creations`. That table references `households` with
`ON DELETE CASCADE`, so the deletion removes the replay record too. After a
deletion, replaying the same key does not return the deleted household; it
creates a new one. Clients must not treat the key as permanent proof that a
household exists.

### Advisory `deletable`

`deletable` is a navigation hint for household admins, not an authority. It is
present only when the viewer is an admin, on the household `GET` and `PATCH`,
and on the admin-route `GET` and `PATCH`. It is absent for members and absent
from list and create responses. It is `true` when more than one household
exists, computed with one count.

The count can be stale by the time the user confirms. The deletion re-checks
under its own locks and can still refuse with `409 last_household`, so
`deletable` never authorizes anything. If the count fails on a `GET`, the route
returns `503 unavailable` rather than omitting the field, because omitting it
would hide a capability the server still enforces.

## Consequences

- One core serves both route families, so the household and admin routes cannot
  drift apart.
- Deletion is irreversible. The API and the user documentation say so, and the
  confirmation flow must name the household before it is deleted.
- The runtime role keeps its `DELETE` refusal (migration 033). Backup and
  restore documentation states that a raw `DELETE` on `households` is refused
  for the runtime role and that deletion happens only through the audited
  function.
- The PATCH routes read after the commit, so a failure there is `503` even
  though the update happened. There are two such reads, and each one answers
  `503 unavailable`:
  - On the household `PATCH`, the viewer row (`ViewerRole`,
    `ViewerMembershipVersion`) is read after the commit, and for an admin the
    `deletable` count is read after it too. Either failing answers `503`, even
    though the new name or time zone is stored.
  - On the admin `PATCH`, only the `deletable` count is read after the commit.
    A failure answers `503` even though the new name or time zone is stored.
  The client must not assume the update failed. It re-reads the household,
  which shows the stored name, zone and version, before deciding whether to
  change it again. A retry with the old `If-Match` is refused with `412`,
  because the version has moved; it is not a second change.
