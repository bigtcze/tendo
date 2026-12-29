# Release process

`main` is always releasable. A release is an annotated `vX.Y.Z` tag on a commit of `main` that passed the `required` workflow. Self-hosters install from the release: the image `ghcr.io/bigtcze/tendo` and the files attached to the GitHub release.

## How a change reaches `main`

1. Work on a focused branch. `main` is protected and accepts changes only through pull requests.
2. Run the local gate, `mise run verify`. It is not a superset of CI. See [testing](testing.md).
3. Open a pull request. The `required` check in [`required.yml`](../../.github/workflows/required.yml) must pass before merge. The jobs behind it are listed in [testing](testing.md#ci-job-map).
4. After merge, the same workflow runs on `main`. Fix a red `main` before other work.

The deployment smokes build the app from the checkout. They layer [`deploy/compose.build.yaml`](../../deploy/compose.build.yaml) over `compose.yaml`. Use the same override for a local build:

```sh
docker compose -f compose.yaml -f deploy/compose.build.yaml up -d --build --wait
```

## Cut a release

Release scheduling, approval and permission to publish are decided outside this repository. The steps below are the technical procedure for an authorized release. Do not start them without that authorization.

Do not publish an empty or documentation-only release. A release needs user-facing, dependency, security or compatibility changes. Review the outstanding pull requests, and document any real unresolved prerequisite before you publish.

### 1. Choose the version

Use [semantic versioning](https://semver.org/). A change that needs manual action from self-hosters, or that breaks `/api/v1` clients, is a new major version. A breaking change also needs an explicitly authorized compatibility decision before it is released; see [`RELEASE_QUALITY.md`](../../.agents/RELEASE_QUALITY.md).

- **Expected result:** the version is `vX.Y.Z`, higher than every existing version tag.
- **If it fails:** a version that is not higher than an existing tag is refused by the `Release` workflow (step 4). Choose the next version. Never reuse or move a tag.

### 2. Write the release notes

The notes are not committed to the repository. They become the message of the annotated tag, so they must be reviewed before tagging.

Write them for the people who run Tendo: what changed for them, what they must do when updating, and known limitations. Do not paste the commit list.

Under a **Security** heading, list every publicly known vulnerability the release fixes in Tendo's own code or in what the image ships. That covers the Go toolchain, Go modules, npm packages built into the frontend and the runtime base image. Give each one its CVE or Go vulnerability ID and one line on who is affected. Development-only tools are not listed.

To find them, run `govulncheck -mode=binary` on the previous release's binary and a container scanner on its image, then compare with the new build.

- **Expected result:** a reviewed notes file with a `# vX.Y.Z` title, the explanation text and a Security section when applicable.
- **If it fails:** the `verify` job in step 4 runs the notes check in `scripts/release-notes.py` and refuses the tag. If the tag was not pushed, fix the notes and repeat step 3. If it was pushed, use the next version number.

### 3. Qualify the commit and tag it

Once `main` is green, dispatch the `Release qualification` workflow on `main`. The run tests the commit that `main` points to at dispatch time. See [release proof](release-qualification.md#release-proof).

```sh
gh workflow run release-qualification.yml --ref main --repo bigtcze/tendo
```

Find the run you dispatched and read its head SHA. Use `--limit 5` if several runs are listed, and pick the one for the commit you will tag:

```sh
gh run list --repo bigtcze/tendo --workflow release-qualification.yml --branch main --event workflow_dispatch --limit 5 --json databaseId,headSha,conclusion
gh run watch <run-id> --repo bigtcze/tendo --exit-status
```

Wait for the run to succeed. Then tag that exact SHA, not whatever `main` points to after a later pull:

```sh
qualified=<headSha from the successful run>
git fetch origin main
git tag -a vX.Y.Z "$qualified" --cleanup=verbatim -F <reviewed-notes-file>
git push origin vX.Y.Z
```

Use `--cleanup=verbatim` so Git keeps the Markdown headings. Git's default strips lines that start with `#`.

- **Expected result:** the tag points at the qualified commit, and its message starts with the title `# vX.Y.Z`, followed by the notes.
- **If it fails:** a lightweight tag, or a message with no notes beyond headings, a version title, links or placeholders, is refused in step 4. If you have not pushed the tag, delete it locally, fix the notes and repeat this step. If the tag was pushed, the refusal stands: use the next version number.

### 4. Let the `Release` workflow verify and build

Pushing the tag starts [`release.yml`](../../.github/workflows/release.yml). It runs these jobs in order. The `verify` job refuses the tag before anything is built or published. A failure in an earlier job stops the later ones.

1. **Qualification.** Runs [release qualification](release-qualification.md) on the tagged commit, including the in-place upgrade from the newest published release.
   - **Expected result:** the reusable workflow succeeds.
2. **Verify.** Checks that the tag is an ancestor of `origin/main`, that the `required` check on that commit succeeded, that the tag is annotated and carries meaningful notes, that no release with that name exists and that the tag is the highest `vX.Y.Z` tag.
   - **Expected result:** all checks pass. A tag that fails any of them stops the release here.
   - **If it fails:** check the reason in the job log. For a missing `required` result, fix `main` first. Never work around the check.
3. **Image.** Builds the image for `linux/amd64` and `linux/arm64`, pushes it as `vX.Y.Z`, `vX.Y`, `vX` and `latest`, and attests the digest of the multi-platform image. The signature is pushed to the registry next to the image. Image times come from the commit, so the same commit rebuilds to the same image content; see [Reproducible image](#reproducible-image).
   - Then it writes one SPDX 2.3 SBOM per platform with `scripts/release-sbom.py`, and attests each to its platform's manifest digest. The attestations are stored in GitHub's attestation API and in the registry next to the image, like the image signature. The SBOMs are not release files. Scope and limits are in [Software bill of materials](#software-bill-of-materials).
   - **Expected result:** the four tags point at the same index digest, the image has a signature in the registry, and each platform manifest has one SBOM attestation.
   - **If it fails:** see [Recover from a failed signing step](#recover-from-a-failed-signing-step).
4. **Release.** Stages the release files, builds the source archive, attests each file, verifies every signature (including both platform SBOM attestations) and creates the GitHub release.
   - **Expected result:** the release has these five attached files:
     - `compose.yaml`
     - `example.env`, the copy of `.env.example` (GitHub rewrites asset names that start with a dot)
     - `tendo-vX.Y.Z-source.tar.gz`, the signed source archive of the tag
     - `SHA256SUMS`, the `sha256sum` checksums of `compose.yaml`, `example.env` and the source archive, attested with the others
     - `release-provenance.intoto.jsonl`, the SLSA provenance bundle that verifies the other four
   - The release notes are the tag's message, published verbatim.
   - GitHub's automatic "Source code" archives are not in the attestation subject list and are not the release source.
   - **If it fails:** see [Recover from a failed signing step](#recover-from-a-failed-signing-step). Before you re-run a failed `release` job, check whether a release exists, as described there. The image job has already run.

### 5. Check the published release

Run these checks after the `release` job succeeds. They use the published artifacts, which pull requests cannot test.

1. **Anonymous pull.** Run `docker logout ghcr.io` and then `docker pull ghcr.io/bigtcze/tendo:vX.Y.Z`.
   - **Expected result:** the pull works without signing in, and the four tags in step 3 point at the same index digest.
   - **If it fails:** the package is not public yet. See [One-time package setup](#one-time-package-setup).
2. **Release page.** Run `gh release view vX.Y.Z --repo bigtcze/tendo --json assets --jq '.assets[].name'`.
   - **Expected result:** the five files in step 4 are listed.
   - **If it fails:** the `release` job is incomplete or failed. See [Recover from a failed signing step](#recover-from-a-failed-signing-step).
3. **Genuine check.** Run the commands in [Check that a release is genuine](../admin/update.md#check-that-a-release-is-genuine) for the image, `compose.yaml` and the source archive.
   - **Expected result:** each command prints `Verification succeeded!`.
   - **If it fails:** do not publish a fix over the release. See [Recover from a failed signing step](#recover-from-a-failed-signing-step).
4. **Clean install from the published files.** In an empty directory, download the `compose.yaml` and `example.env` of `vX.Y.Z` from the release page, as the [install](../admin/install.md) guide does. Its `latest` URLs would test whatever is newest, so use the `vX.Y.Z` download URLs and set `TENDO_VERSION=vX.Y.Z` in `.env`. Then run `docker compose up -d --wait` and `curl --fail --show-error http://localhost:8080/health/ready`. Stop the stack with `docker compose down`.
   - **Expected result:** the app becomes healthy and `curl` prints `{"status":"ok"}`.
   - **If it fails:** the release has a defect. Use the next version number to fix it. Do not change the published files.
5. **Upgrade from the previous release.** Run the in-place upgrade in [update](../admin/update.md#update) from the previous published release to `vX.Y.Z`, with a backup first, as [back up](../admin/backup-restore.md#back-up) describes.
   - **Expected result:** the app is healthy on `vX.Y.Z`, and password sign-in, OIDC sign-in and the household data work as before.
   - **If it fails:** go back with [Go back to an earlier version](../admin/update.md#go-back-to-an-earlier-version), restore the backup if the data changed, and report the failure. Use the next version number for the fix.
6. **Backup and restore.** On the `vX.Y.Z` installation, make a backup and restore it as [back up and restore](../admin/backup-restore.md) describes.
   - **Expected result:** the app is healthy after the restore, and the household data matches the backup.
   - **If it fails:** the release has a defect. Report it and use the next version number for the fix.

Release qualification already runs the upgrade from the newest published release before the tag, so the upgrade check above confirms the published files, not the code path alone.

### One-time package setup

The first push creates the `tendo` package on GitHub Container Registry as private. Once, in the package settings, change its visibility to public and link it to this repository.

### Tags

Tags are never moved or reused. A fix is a new patch release.

## Reproducible image

Two builds of one commit produce the same image content: the same binaries, compressed layers, configs and platform manifests for `linux/amd64` and `linux/arm64`. The workflow gets this from these settings:

- **Commit time.** `SOURCE_DATE_EPOCH` is the commit's committer time. It sets the config and history `created` times and the index `created` annotation. `rewrite-timestamp=true` on the exporter caps each layer file's mtime at that time: older files keep their mtime, newer files are set to it.
- **Explicit labels and annotations.** `metadata-action` fills title, description, licenses, url and `created` from the repository and the clock. The workflow sets those keys explicitly under both `labels` and `annotations`, so the published manifests do not depend on repository settings.
- **One push.** `outputs: type=registry,rewrite-timestamp=true` pushes the image; `push: true` is redundant.

Pinned inputs that the content depends on: the BuildKit image in `release.yml`, the base images by digest in the `Dockerfile`, `backend/go.sum`, and `frontend/package-lock.json`. Changing any of them can change the image.

### Verify the image content

Run this from the repository root. It needs `docker` with buildx, `git`, GNU `date`, `tar` and `jq`. It reads the BuildKit image from the `release.yml` of the commit it builds:

```sh
(
  set -euo pipefail
  commit=$(git rev-parse HEAD)   # or the tag's commit
  epoch=$(git show -s --format=%ct "$commit")
  created=$(date -u -d "@$epoch" +%Y-%m-%dT%H:%M:%S.000Z)
  version=$(git describe --tags --always "$commit")
  wf=$(git show "$commit:.github/workflows/release.yml")
  wf=${wf//'${{ steps.epoch.outputs.created }}'/$created}
  img=$(printf '%s\n' "$wf" | sed -n 's/^ *driver-opts: image=\([^[:space:]]*\)[[:space:]]*$/\1/p')
  [[ $img == moby/buildkit:v*@sha256:* ]] || { echo "BuildKit image not found in release.yml" >&2; exit 1; }
  # Every line of the labels and annotations block scalars in release.yml. A block ends at the first less-indented line.
  block() { printf '%s\n' "$wf" | awk -v k="$1" '
    $0 ~ "^[[:space:]]*" k ":[[:space:]]*[|][[:space:]]*$" { match($0, /^[[:space:]]*/); ind = RLENGTH; m = 1; next }
    m && /^[[:space:]]*$/ { next }
    m { match($0, /^[[:space:]]*/); if (RLENGTH <= ind) { m = 0; next }; sub(/^[[:space:]]+/, ""); print }'; }
  labels=$(block labels); annotations=$(block annotations)
  [ -n "$labels" ] && [ -n "$annotations" ] && [[ $labels$annotations != *'${{'* ]] || { echo "release.yml: labels or annotations empty, or an unresolved expression" >&2; exit 1; }
  lab=(); ann=()
  while IFS= read -r kv; do lab+=(--label "$kv"); done <<< "$labels"
  while IFS= read -r kv; do ann+=(--annotation "index,manifest:$kv"); done <<< "$annotations"
  # metadata-action fills these from the git context; release.yml does not set them, so the block does.
  for kv in org.opencontainers.image.source=https://github.com/bigtcze/tendo "org.opencontainers.image.revision=$commit" "org.opencontainers.image.version=$version"; do
    lab+=(--label "$kv"); ann+=(--annotation "index,manifest:$kv")
  done
  work=$(mktemp -d)
  builders=()
  trap 'for b in "${builders[@]}"; do docker buildx rm -f "$b" >/dev/null 2>&1 || true; done; rm -rf "$work"' EXIT
  blob() { echo "$1/blobs/sha256/${2#sha256:}"; }
  for r in a b; do
    mkdir "$work/src-$r"; git archive "$commit" | tar -x -C "$work/src-$r"
    b="repro-$$-$r"; builders+=("$b")
    docker buildx create --name "$b" --driver docker-container --driver-opt image=$img --bootstrap >/dev/null
    docker buildx build --builder "$b" --no-cache --platform linux/amd64,linux/arm64 \
      --provenance=false --sbom=false --build-arg SOURCE_DATE_EPOCH="$epoch" \
      "${lab[@]}" "${ann[@]}" \
      --output "type=oci,dest=$work/$r.tar,rewrite-timestamp=true" "$work/src-$r"
    mkdir "$work/$r" && tar -xf "$work/$r.tar" -C "$work/$r"
    top=$(jq -r '.manifests[0].digest' "$work/$r/index.json")
    [[ $top == sha256:* ]] || { echo "build $r: no index digest" >&2; exit 1; }
    echo "index $top" >> "$work/digests-$r"
    jq -r '.manifests[] | select(.platform) | .digest' "$(blob "$work/$r" "$top")" | while read -r m; do
      arch=$(jq -r --arg d "$m" '.manifests[] | select(.digest == $d) | .platform.architecture' "$(blob "$work/$r" "$top")")
      cfg=$(jq -r '.config.digest' "$(blob "$work/$r" "$m")")
      echo "$arch manifest $m" >> "$work/digests-$r"
      echo "$arch config $cfg" >> "$work/digests-$r"
      jq -r --arg a "$arch" '.layers[].digest | "\($a) layer \(.)"' "$(blob "$work/$r" "$m")" >> "$work/digests-$r"
    done
    [ "$(grep -c ' manifest ' "$work/digests-$r")" -eq 2 ] || { echo "build $r: expected two platform manifests" >&2; exit 1; }
  done
  diff "$work/digests-a" "$work/digests-b"
  echo "index, platform manifests, configs and layers match"
)
```

Each line of `digests-a` and `digests-b` is `arch manifest|config|layer digest`, or `index digest`. The block runs in a subshell. On a build failure, a missing platform or any differing line it exits non-zero, prints no match line and removes its builders and temporary directory. A matching compressed layer means the `/tendo` binary in it is identical.

The block compares two local runs only. Its digests equal the published ones only if the build matches the release job, including `version`, which is `git describe --tags` (the tag name on a tagged commit). This has not been checked against a published release.

### What still differs between runs

Each run's default provenance adds attestation manifests to the index. Their statements record that run's `startedOn`, `finishedOn` and `invocationId`. So the index digest differs between runs, and the tags and the signature point at that index. The platform manifests, configs and layers do not differ. The signatures are per run and are not image content. To check a published image, use `gh attestation verify` as in [Check that a release is genuine](../admin/update.md#check-that-a-release-is-genuine).

## Software bill of materials

Each release writes an SPDX 2.3 SBOM for `linux/amd64` and `linux/arm64`, and attests it to that platform's manifest digest. The workflow runs `scripts/release-sbom.py` in the `image` job, and the `release` job verifies both attestations before it creates the release. Self-hosters check them as in [Check the software bill of materials](../admin/update.md#check-the-software-bill-of-materials).

- **Expected result:** the script prints the platform digest of each platform, and the `release` job's verify step prints a verification for each of the two SBOM attestations.
- **Scope:** Go standard library and modules, and the base image OS packages, from a Syft scan of the platform manifest by digest. Frontend packages: the packages that Vite's `build.license` report names for the bundle, plus the `frontend/package.json` dependencies (CSS and font packages are not in the report). Each is matched by name and version to `frontend/package-lock.json`. The report is written by the Dockerfile's `web` stage, the same build that the image embeds. The `bundle-licenses` stage exports it, and the `image` job reads the export. The runner does not build the frontend.
- **Not included:** build-only tools (Vite, TypeScript, the test and lint tooling), and the Go toolchain's `zoneinfo.zip`, which is data, not a package.
- **Known limit:** the report names only JavaScript packages in the bundle. A CSS or font package that is not a direct dependency is not listed. The report does not name small runtime helpers that the build tool injects into the bundle, such as Vite's module-preload polyfill, because they belong to no lockfile package.
- **Fail closed:** the script refuses to write a document when the scan has no Go stdlib, no Go module, no OS package, when the bundle report is empty, when a bundled package or a frontend `dependencies` entry is missing from the lockfile at its version, when the index does not hash to its digest, or when the scan does not record the platform digest on its image root. In that case the `image` job fails before any SBOM is attested. The image signature was already created at that point.
- **If it fails:** the `image` job has already pushed the tags. Follow [Recover from a failed signing step](#recover-from-a-failed-signing-step). Do not attach an SBOM by hand.

## Signing

Signing needs no key or secret. Only the `image` and `release` jobs get `id-token: write` and `attestations: write`. GitHub's OIDC token for the job is exchanged for a short-lived Sigstore certificate. For a public repository, GitHub records attestations in the public Sigstore transparency log. That is an external GitHub and Sigstore property, not something this repository checks.

A signature proves which workflow run built an artifact from which tag. It does not prove that the code is free of defects.

Verification pins each signature to this repository, to `.github/workflows/release.yml`, to the tag and to GitHub-hosted runners. The source archive is also pinned to the tagged commit. An artifact that was edited or rebuilt after the run fails verification. So does an artifact built by another workflow, a fork or a self-hosted runner.

### Recover from a failed signing step

The `image` job moves `vX`, `vX.Y` and `latest` before the `release` job signs anything. If a later step fails, the release is not created, but those tags already point at the new image.

- **Infrastructure failure** (Sigstore, the GitHub attestation API or the registry unavailable): first run `gh release view vX.Y.Z --repo bigtcze/tendo`. If it prints the release, do not re-run the `release` job. If it reports that the release is not found (exit status 1), use **Re-run failed jobs** on the same workflow run. A re-run does not repeat a `verify` job that passed. It signs and verifies with the same workflow, tag and identity. A re-run of a failed `image` job rebuilds and re-pushes the image under a new digest, and only that digest is signed.
- **Real mismatch** (a wrong identity, a wrong digest or a changed file): fix it in a new pull request and release a new patch version.
- Never upload assets or run `gh release create` by hand. Never move or reuse a tag.
- **Advisory published after qualification:** the `audit` job in `release-qualification.yml` runs before `verify`, `image` and `release`. An advisory that appears after the tag is pushed fails the `audit` job, so the pipeline stops before the `image` job moves any tag and before the `release` job creates a release. Check first: `gh release view vX.Y.Z --repo bigtcze/tendo`. If it prints a release, do not re-run anything. Otherwise, fix the advisory in a new pull request and release a new patch version, as in the real-mismatch case. Do not re-run a failed `audit` job for an advisory, because it fails again. Never move or reuse the tag.

## Compatibility rules for every change

- Database migrations are forward-only and must upgrade an existing database without data loss. Each new migration ships with an upgrade test from the previous schema version.
- The app refuses to start on a database that is older, newer or partially migrated. See [troubleshooting](../admin/troubleshooting.md#the-database-is-not-ready).
- A configuration change updates `.env.example`, `compose.yaml` and the [configuration reference](../admin/configuration.md) in the same pull request. New settings default to safe behavior when unset.
- `compose.yaml` is a release asset that self-hosters run unchanged. It must not reference files from the repository. The database role bootstrap and the embedded migrations live inside the app image for that reason.
- Public API changes follow [`api/openapi.yaml`](../../api/openapi.yaml) and the [API conventions](api.md).
- A behavior change updates the user or admin guide that describes it.
