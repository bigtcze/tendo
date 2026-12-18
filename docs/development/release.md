# Release process

`main` is always releasable. A release is a `vX.Y.Z` tag on a commit of `main` that passed the `required` workflow. Self-hosters install from the release: the app image `ghcr.io/bigtcze/tendo` plus the `compose.yaml` and `example.env` attached to the GitHub release.

## How a change reaches `main`

1. Work on a focused branch; `main` is protected and accepts changes only through pull requests.
2. Run the complete local gate: `mise run verify` (see [testing](testing.md)).
3. Open a pull request. The `required` GitHub Actions workflow (`.github/workflows/required.yml`) must pass, and the branch must be current with `main`, before merge. It covers backend unit, race, and real-PostgreSQL integration tests; sqlc and API generation drift; OpenAPI validation; frontend checks; and production-image smokes for runtime, setup, database startup, OIDC, all three reverse proxies, backup and restore, the documented quick start, and the Playwright browser journeys.
4. After merge, the same workflow runs on `main`. A red `main` is fixed before other work.

The deployment smokes build the app from the checkout with `deploy/compose.build.yaml` layered over `compose.yaml`. Use the same override to run a local build: `docker compose -f compose.yaml -f deploy/compose.build.yaml up -d --build --wait`.

## Cut a release

Release scheduling, approval and permission to publish are external to the repository. The following is the technical qualification and publication procedure for an authorized release. Never publish an empty or documentation-only release; releases must have meaningful user-facing, dependency, security or compatibility changes. Independently review notes and candidate evidence; review outstanding PRs and document any genuine unresolved prerequisite before publication.

1. Choose the version with [semantic versioning](https://semver.org/). A change that needs manual action from self-hosters, or breaks `/api/v1` clients, is a new major version.
2. Prepare the release notes and have them reviewed before tagging. They are not committed to the repository: they become the message of the annotated tag. Write them for the people who run Tendo: what changed for them, anything they must do when updating, and known limitations. Do not paste the commit list. Under a **Security** heading, list every publicly known vulnerability that the release fixes in Tendo's own code or in what the image ships (Go toolchain, modules, npm packages built into the frontend, the runtime base image), by its CVE or Go vulnerability ID, with one line on who is affected. Find them with `govulncheck -mode=binary` on the previous release's binary and a container scanner on its image, and compare with the new build. Development-only tools are not listed.
3. Once `main` is green, dispatch `Release qualification` on `main` and wait until it succeeds for that exact commit ([release proof](release-qualification.md#release-proof)). Then tag that commit with the reviewed notes as an annotated tag and push it. Use `--cleanup=verbatim` so Git keeps Markdown headings (its default strips lines that start with `#`):

   ```sh
   git switch main
   git pull --ff-only
   git tag -a vX.Y.Z --cleanup=verbatim -F <reviewed-notes-file>
   git push origin vX.Y.Z
   ```

   By convention the message starts with the release title, for example `# vX.Y.Z`, followed by the notes; the title is kept as written. A lightweight tag, or a message with no notes beyond headings, a version title, links or placeholders, is refused.

4. The `Release` workflow (`.github/workflows/release.yml`) then:
   - runs [release qualification](release-qualification.md) on the tagged commit, including the in-place upgrade from every published release;
   - refuses the tag unless its commit is on `main`, passed the `required` check, and is an annotated stable tag whose message carries meaningful release notes (`scripts/release-notes.py`), before anything is built or published;
   - builds the image for `linux/amd64` and `linux/arm64` and pushes it as `vX.Y.Z`, `vX.Y`, `vX`, and `latest`;
   - signs the image's multi-platform digest with SLSA build provenance (`actions/attest`, keyless Sigstore through the workflow's OIDC token) and pushes the signature to the registry next to the image;
   - stages `compose.yaml` and `example.env` (`.env.example` under a name GitHub keeps) with `scripts/release-assets.sh` and builds the signed source archive `tendo-vX.Y.Z-source.tar.gz` from the tag with `scripts/release-source.sh`, which refuses unless the tag is the commit being released and the archive embeds that commit;
   - signs the image, both files and the source archive the same way;
   - verifies every signature with `gh attestation verify`, pinned to this repository, `.github/workflows/release.yml`, the tag, and GitHub-hosted runners; the source archive is also pinned to the tagged commit (`--source-digest`). It then checks that a copy of the archive with one appended byte fails verification, and fails before publishing if any check fails or that copy verifies;
   - creates the GitHub release with the tag's notes, published verbatim, and attaches the three signed files. GitHub's automatic "Source code" archives are not signed and are not the release source.

5. Check the result: `docker pull ghcr.io/bigtcze/tendo:vX.Y.Z` works without signing in, the release page lists the three files, and the commands in [Check that a release is genuine](../admin/update.md#check-that-a-release-is-genuine) succeed for the image and the downloaded files.
6. In the next pull request, make the new release the upgrade source that required CI tests ([After publishing a release](release-qualification.md#after-publishing-a-release)). Release qualification refuses to run while a published release is missing from `scripts/upgrade-sources.tsv`.

The first push creates the `tendo` package on GitHub Container Registry as private. Once, in the package settings, change its visibility to public and link it to this repository.

Tags are never moved or reused. A fix is a new patch release.

### Signing

Signing needs no key or secret: only the `image` and `release` jobs get `id-token: write` and `attestations: write`, and GitHub's OIDC token for that job is exchanged for a short-lived Sigstore certificate. Because the repository is public, signatures go to the public Sigstore transparency log. A signature proves which workflow run built the artifact from which tag; it does not prove that the code is free of defects. An artifact edited or rebuilt after the run, or one built by another workflow, a fork or a self-hosted runner, fails verification. If signing or `gh attestation verify` fails in the workflow, the release is not created, but the `image` job has already moved `vX`, `vX.Y` and `latest` to the new image. When the failure is an infrastructure error (Sigstore, the GitHub attestation API or the registry unavailable), use **Re-run failed jobs** on the same workflow run: it signs and verifies with the same workflow, tag and identity, and `gh release create` refuses a tag that already has a release. Re-running a failed `image` job rebuilds and re-pushes the image under a new digest; only that digest is signed. A real mismatch, such as a wrong identity or digest or a changed file, is fixed in a new pull request and a new patch version. Never upload assets or run `gh release create` by hand, and never move or reuse a tag.

## Compatibility rules for every change

- Database migrations are forward-only and must upgrade an existing database without data loss. Each new migration ships with an upgrade test from the previous schema version.
- The app refuses to start on a database that is older, newer, or partially migrated (see [troubleshooting](../admin/troubleshooting.md#the-database-is-not-ready)).
- Configuration changes update `.env.example`, `compose.yaml`, and the [configuration reference](../admin/configuration.md) in the same pull request. New settings default to safe behavior when unset.
- `compose.yaml` is a release asset that self-hosters run unchanged. It must not reference files from the repository; the database role bootstrap and embedded migrations live inside the app image for that reason.
- Public API changes follow `api/openapi.yaml` and the [API conventions](api.md).
- Behavior changes update the user or admin guide that describes them.
