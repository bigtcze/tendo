# Release qualification

Release qualification is the release-only gate. The `Release` workflow ([`release.yml`](../../.github/workflows/release.yml)) calls [`release-qualification.yml`](../../.github/workflows/release-qualification.yml) on the exact tagged commit, and its `verify` job waits for that reusable workflow before anything is published. Pull-request CI is documented in [testing](testing.md#ci-job-map). This page covers only the layers that run for a release.

| Layer | Where it runs | Command or workflow | Notes |
|---|---|---|---|
| Upgrade from the newest published release | `upgrade-smoke` job | `bash scripts/upgrade-smoke.sh` | See [Upgrade source](#upgrade-source). |
| Dependency and Go vulnerability audit | `audit` job | `mise run audit`, which runs npm audit for the root, `api/` and `frontend/` and govulncheck for the backend | Fails the release before any tag moves or any release is created. See [Advisory after qualification](release.md#recover-from-a-failed-signing-step). |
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

## Upgrade source

The `upgrade-smoke` job upgrades a populated installation from the newest published stable release to the commit being qualified. The source is the newest GitHub release that is not a draft or prerelease and whose tag is exactly `vX.Y.Z`, resolved by [`scripts/latest-release.py`](../../scripts/latest-release.py). The smoke prints the source it chose. If the release has no `compose.yaml` asset, or the lookup fails, the job fails. It never falls back to an older release.

No list of versions exists in the repository. A new release becomes the next source automatically, with no change to code, CI or tickets.

For a manual test of another source, set `TENDO_UPGRADE_FROM`. The smoke then uses that release and refuses any release older than v5.0.0:

```sh
TENDO_UPGRADE_FROM=v5.0.0 bash scripts/upgrade-smoke.sh
```

Every run is a complete smoke. It uses the published image and `compose.yaml` of the source and builds a populated household through the public API: an OIDC-linked member, invitations in every state and recurrence fixtures. It then upgrades on the same volume and checks table counts, the ledger, captured API bodies and ETags, recurrence anchors, membership, OIDC sign-in and a post-upgrade API exercise.

### What is tested and what is not

- **Regularly tested:** the newest stable release to the commit under test, with the full smoke, on every pull request and on every release.
- **Tested through migration tests:** historical application schemas. Migration tests restore representative fixtures of older schemas onto the current PostgreSQL and check that the application migrations preserve data and invariants.
- **Not tested:** an individual end-to-end run from each historical release. Each one would add a Docker stack and a populated upgrade to every run, with no new coverage of the migration path that the migration tests already cover.
- **Skipped releases stay supported.** An installation can move from any released version to the current one through the sequential migrations, without installing the intermediate releases.

Not supported and not tested:

- An installation that never ran a published release. A pre-1.0 Git checkout first follows [Moving from a Git checkout](../admin/update.md#moving-from-a-git-checkout).
- A tag without a published release.
- An unpublished `main` build as a starting point.
- Going back to an older release on an upgraded database. Startup refuses it. See [Go back to an earlier version](../admin/update.md#go-back-to-an-earlier-version).

### PostgreSQL major version

The checkout runs PostgreSQL 19. The smoke reads the PostgreSQL major from the source's `compose.yaml` and from the checkout's `compose.yaml`. When they match, the source volume is upgraded in place. This is the normal CI and release path, and it never pulls an older PostgreSQL server.

When they differ, the smoke runs the documented [PostgreSQL 18 to 19 upgrade](../admin/update.md#updating-from-postgresql-18-to-19): a `pg_dump` from the source, the fail-closed startup refusal on the untouched 18 data, the move of those files aside, a restore into an empty PostgreSQL 19 cluster and a rollback that restores the source's table row counts. Any other major difference is refused until its procedure is documented and added to the smoke.

A PostgreSQL major change is tested when the bundled major or its procedure changes. Run the path by hand with `TENDO_UPGRADE_FROM=v5.0.0 bash scripts/upgrade-smoke.sh`, which is a v5.0.0 source on PostgreSQL 18.

### Rerun a failure

To reproduce a failure locally, install the toolchain ([testing](testing.md#install-the-pinned-toolchain)), check out the commit under test and run `bash scripts/upgrade-smoke.sh`, or set `TENDO_UPGRADE_FROM` to the source that failed.

- An infrastructure failure, such as an unavailable registry or GitHub download, can use **Re-run failed jobs** on the same run.
- A real upgrade defect is fixed through a pull request, then released under a new tag. Never change the source to make the run pass.

### Release proof

The `Release` workflow calls release qualification on the pushed tag, so `github.sha` is the tagged commit. The `upgrade-smoke` job checks out that SHA, and `verify` waits for it before image publication.

Before tagging, dispatch `Release qualification` on `main` and confirm that it succeeded for exactly the commit you are about to tag, using the run's head SHA. A failed tag is never reused.

Dispatching on a branch exercises the same jobs without publishing. A branch run does not replace the run on the tag. There is no scheduled run.
