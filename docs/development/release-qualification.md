# Release qualification

Release qualification is the release-only gate. The `Release` workflow ([`release.yml`](../../.github/workflows/release.yml)) calls [`release-qualification.yml`](../../.github/workflows/release-qualification.yml) on the exact tagged commit, and its `verify` job waits for that reusable workflow before anything is published. Pull-request CI is documented in [testing](testing.md#ci-job-map). This page covers only the layers that run for a release.

| Layer | Where it runs | Command or workflow | Notes |
|---|---|---|---|
| Upgrade from every published release | `upgrade sources` job and one `upgrade-smoke <version>` job per source | `python3 scripts/upgrade-sources.py check-published`; `TENDO_UPGRADE_FROM=<version> bash scripts/upgrade-smoke.sh` | See [Upgrade sources](#upgrade-sources). |
| Orca screen-reader harness | `screen-reader (Orca)` job | `TENDO_SR_AUDIT_DIR=<dir> bash scripts/e2e-smoke.sh`, with a PostgreSQL 19 service | See [Screen-reader harness](#screen-reader-harness). |
| Published artifacts and multi-architecture image | Release workflow, after qualification and publication | `scripts/release-assets.sh`; the `image` and `release` jobs; [post-publication checks](release.md#5-check-the-published-release) | Cannot run on an ordinary pull request. |
| Human assistive-technology review | Human evidence, not a workflow | [Screen-reader audit](screen-reader-audit.md) | Orca transcripts cover bounded observed paths only. They are not a substitute for human review or a complete accessibility claim. |

There is no automated mutation-testing suite. Ad hoc mutation experiments are not CI evidence and must not be described as one.

## Screen-reader harness

The Orca job runs in a Debian trixie container, `mirror.gcr.io/library/debian:trixie`, pinned by digest in `release-qualification.yml`. The mirror avoids Docker Hub rate limits on shared runners and carries the same digest as `debian:trixie`. The pin matches the Debian 13 host family the harness was developed on. Orca and AT-SPI behavior depends on the host, so the job records host, package and tool versions in its sanitized manifest.

The native runner and the session helper both wait for Orca to become ready. Orca being alive for a fixed interval is not readiness. `TENDO_SR_READY_TIMEOUT_SECONDS` sets that wait for both; it must be a positive integer and defaults to 30.

A passing run on a branch does not replace the run on the exact release commit. Release publication waits for the reusable job on the tag SHA.

Artifacts:

- On success, `transcript.json`, `transcript.md` and `manifest.json` are uploaded. They are sanitized and kept for 90 days.
- On failure, a separate artifact is uploaded and kept for 14 days. It holds a run and commit summary and the startup logs `xvfb.log`, `openbox.log`, `atspi.log` and `orca.log`, copied from an explicit allowlist. These are restricted diagnostics, not sanitized output.
- Orca debug output, audio capture, the D-Bus address and the rest of `runtime/` are never uploaded.

## Upgrade sources

Tendo supports a direct in-place upgrade to the release being qualified from every published release. A published release is a non-draft, non-prerelease GitHub release with a `compose.yaml` asset. Self-hosters can skip versions. [Update](../admin/update.md) lists the notes that apply for each starting version.

Not supported and not tested:

- An installation that never ran a published release. A pre-1.0 Git checkout first follows [Moving from a Git checkout](../admin/update.md#moving-from-a-git-checkout).
- A tag without a published release.
- An unpublished `main` build as a starting point.
- Going back to an older release on an upgraded database. Startup refuses it. See [Go back to an earlier version](../admin/update.md#go-back-to-an-earlier-version).

`scripts/upgrade-sources.tsv` is the only list of sources. Each row names a release, the newest migration it ships (the smoke asserts that the source's live migration ledger ends there) and its CI lane:

- `required`: exactly one row, the newest published release. Required PR CI runs it in the `deployment` matrix on every pull request and `main` push. A change that breaks upgrading from the current release fails before merge.
- `release`: every older published release. Release qualification runs these and the `required` row.

`scripts/upgrade-smoke.sh` refuses (exit 2) any `TENDO_UPGRADE_FROM` that is not listed. Nothing falls back to a default ledger.

Every source runs the complete smoke. It uses the published image and `compose.yaml` of that release and builds a populated household through the public API: an OIDC-linked member, invitations in every state and recurrence fixtures. It then upgrades on the same volume and checks table counts, the ledger, captured API bodies and ETags, recurrence anchors, membership, history, OIDC sign-in and a post-upgrade API exercise.

This checkout runs PostgreSQL 19. The smoke reads the PostgreSQL major from the source's `compose.yaml` and refuses any major other than 18 or 19. A source that runs PostgreSQL 18 follows the documented [PostgreSQL 18 to 19 upgrade](../admin/update.md#updating-from-postgresql-18-to-19): a `pg_dump` from the source, the fail-closed startup refusal on the untouched 18 data, the move of those files aside, a restore into an empty PostgreSQL 19 cluster and a rollback that restores the source's table row counts. A source that already runs PostgreSQL 19 upgrades its own volume in place. Source-specific expectations stay in the smoke, keyed on the source's ledger or version.

Checks that keep the list honest:

- `python3 scripts/upgrade-sources.py check` runs in the `backend` job of required CI and in the local gate, with `scripts/test_upgrade_sources.py`. It checks that the table is well formed and ordered, that exactly one row is `required` and is the newest listed release, that a ledger never goes backwards, that the checkout's migrations are not older than any source, and that the `upgrade-smoke` entries of `required.yml` are exactly the `required` sources.
- `python3 scripts/upgrade-sources.py check-published` runs in the `upgrade sources` job. It checks that every published release is listed, that every listed source is published and ships `compose.yaml`, and that the `required` row is the newest published release. A published release missing from the table fails qualification. It is never skipped.

### After publishing a release

In the next pull request:

1. Add the new release as the last row, with `ci=required` and its newest migration.
2. Change the previous `required` row to `release`.
3. Change the `upgrade-smoke` entry in `required.yml` to the new version.

`check` fails until all three agree. The next qualification run fails until the row exists.

Then extend the source-specific expectations in `scripts/upgrade-smoke.sh` for the new release. The smoke fails, rather than skips, until they match. The expectations cover the household `viewerRole`, the promoted co-admin and its invitation, `viewerMembershipVersion`, `deletable` and `adminCount`, the carried session's sign-in method, the instance administrator's grant source and the recovered schedule anchors. The script comments say which sources each one applies to.

### Accepted tradeoff

PR CI runs only the `required` source. Each source is a full in-place upgrade with its own Docker stack, and running all of them on every pull request would multiply the runner cost of every PR and `main` push. So a change that breaks only an older source is caught by release qualification, or by a manual dispatch, rather than on its pull request. A release cannot publish unless every listed source passes on its tagged commit.

The qualification job count grows by one per published release. Narrowing the policy later, for example to the newest patch of each minor line, is a reviewed change to this section and to the table. It must never be a silent removal.

### Release proof

The `Release` workflow calls release qualification on the pushed tag, so `github.sha` is the tagged commit. Every `upgrade-smoke <version>` job checks out that SHA, and `verify` waits for all of them before image publication.

Before tagging, dispatch `Release qualification` on `main` and confirm that it succeeded for exactly the commit you are about to tag, using the run's head SHA. A defect that affects only an older source then costs a fix, not a burned version number, because a failed tag is never reused.

Dispatching on a branch exercises the same jobs without publishing. Do this for a pull request that adds or changes a migration. A branch run does not replace the run on the tag. There is no scheduled run. The tag run is the blocking proof.

### Rerun a failure

Each source is a separate job with `fail-fast: false`, so one failing source does not hide another. To reproduce one locally, install the toolchain ([testing](testing.md#install-the-pinned-toolchain)), check out the commit under test and run `TENDO_UPGRADE_FROM=<version> bash scripts/upgrade-smoke.sh`.

- An infrastructure failure, such as an unavailable registry or GitHub download, can use **Re-run failed jobs** on the same run.
- A real upgrade defect is fixed through a pull request, then released under a new tag. Never remove the source to make the run pass.
