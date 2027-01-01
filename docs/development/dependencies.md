# Dependencies and toolchain

The version of each pinned component lives in its owning file. This page says where each pin lives, how to change it, which pins are immutable, how Renovate is set up, and which upgrades are held or overridden. Do not copy versions into this page. Read the owning file.

| Kind | Owning file |
|---|---|
| Developer and CI tools (Go, Node.js, sqlc, golangci-lint, actionlint, ShellCheck, oasdiff, Ruff, ty, shfmt, Syft for the release SBOM and the published-image scan, Grype for the published-image OS package scan, mise minimum) and the govulncheck pin used by `mise run audit` (checked by the Go checksum database, not `mise.lock`) | [`mise.toml`](../../mise.toml), with checksums in [`mise.lock`](../../mise.lock) |
| Root npm tooling (Prettier) | [`package.json`](../../package.json) and [`package-lock.json`](../../package-lock.json) |
| Formatter and type-checker configuration (Prettier, Ruff format, shfmt, `ty`, gofmt) | [`.editorconfig`](../../.editorconfig), [`.prettierrc.json`](../../.prettierrc.json), [`.prettierignore`](../../.prettierignore), [`ruff.toml`](../../ruff.toml) |
| CI mise binary (version and SHA-256) | [`.github/actions/toolchain/action.yml`](../../.github/actions/toolchain/action.yml) |
| Go modules and the `go` language minimum | [`backend/go.mod`](../../backend/go.mod) |
| Frontend packages | [`frontend/package.json`](../../frontend/package.json) and its lockfile |
| API tooling packages | [`api/package.json`](../../api/package.json) and its lockfile |
| oapi-codegen | [`api/Makefile`](../../api/Makefile) |
| Image base images and build images | [`Dockerfile`](../../Dockerfile), [`backend/test/oidc-provider/Dockerfile`](../../backend/test/oidc-provider/Dockerfile) |
| BuildKit builder image (release workflow) | [`.github/workflows/release.yml`](../../.github/workflows/release.yml), pinned by digest |
| PostgreSQL service images (CI) | [`.github/workflows/required.yml`](../../.github/workflows/required.yml) and [`release-qualification.yml`](../../.github/workflows/release-qualification.yml) |
| Proxy smoke images | [`scripts/proxy-smoke.sh`](../../scripts/proxy-smoke.sh) |
| GitHub Actions | `uses:` lines in [`.github/workflows`](../../.github/workflows) and [`.github/actions`](../../.github/actions) |
| Self-hosted PostgreSQL and app image | [`compose.yaml`](../../compose.yaml) |

Renovate is configured in [`renovate.json`](../../renovate.json).

## Upgrading a pin

1. **Developer tools in `mise.toml`** (Go, Node.js, sqlc, golangci-lint, actionlint, ShellCheck, oasdiff, Ruff, ty, shfmt, Syft, Grype):
   1. Change the version in `mise.toml`.
   2. Run `mise lock --platform linux-x64,linux-arm64,macos-x64,macos-arm64` in the checkout. Locked mode and CI refuse a stale lock.
   3. Commit `mise.toml` and `mise.lock` together.
   4. Check each new checksum against upstream: the Go and Node.js release listings, the `SHASUMS256.txt` of Node.js, and the release asset digests of the other tools. For GitHub releases, `gh api repos/<owner>/<repo>/releases/tags/<tag> --jq '.assets[] | [.name, .digest]'` lists them.
   5. A Go or Node.js change also updates the Dockerfile images in the same branch. See [immutable pins](#immutable-pins).
2. **mise in CI**: update `version` and `sha256` in [`.github/actions/toolchain/action.yml`](../../.github/actions/toolchain/action.yml), using the `mise-v<version>-linux-x64` entry of the release's `SHASUMS256.txt`. Raise `min_version` in `mise.toml` only when the configuration needs a newer mise.
3. **Playwright**: update `@playwright/test` with npm. Then run `npx --no-install playwright install chromium`. It installs the browser revision that the locked package expects.
4. **Run the local gate** through the wrapper: `mise run verify`. It is not a superset of CI; the CI deployment smokes still run on the pull request. Tools install side by side in a private directory, so a candidate version never replaces what other branches or tools use.
5. **For a major version**, read the upstream release notes and migration guide first. Record the behavior changes that affect Tendo in the pull request description.

## Immutable pins

Third-party build, test and CI dependencies are pinned to immutable content. Their version stays visible in a comment or tag so Renovate can update them.

- **GitHub Actions**: `uses:` in workflows and composite actions, excluding local `./.github/...` references, points to a full commit SHA with the release tag in a trailing comment: `owner/repo@<40-hex SHA> # <tag>`. To resolve a tag, run `gh api repos/<owner>/<repo>/git/ref/tags/<tag>`. For an annotated tag, dereference it with `gh api repos/<owner>/<repo>/git/tags/<sha> --jq .object.sha`.
- **Docker images** in Dockerfiles, workflow service images and the proxy smoke: `image:tag@sha256:<index digest>`. The digest is the manifest-list or OCI index digest of the tag, so it covers every platform the build uses. Print it with `docker buildx imagetools inspect <image:tag> --format '{{.Manifest.Digest}}'`. Confirm that the media type is an OCI index or manifest list with `linux/amd64` and `linux/arm64`.
- **Deliberately tag-only**: [`compose.yaml`](../../compose.yaml) is a published release asset. Digest-pinning it would change how self-hosted installations upgrade. `scripts/upgrade-smoke.sh` reads its `postgres:<major>` line. The project's own `ghcr.io/bigtcze/tendo` image is pinned by digest only when an operator chooses to. See [update](../admin/update.md).

Renovate keeps these pins current. `helpers:pinGitHubActionDigests` updates action SHAs with their tag comments, and `pinDigests` updates image digests with their tags. See [`renovate.json`](../../renovate.json).

## Renovate maintenance

[`renovate.json`](../../renovate.json) uses Mend-hosted Renovate with `config:recommended` and the Dependency Dashboard. It opens at most five regular pull requests and branches at a time, with no hourly creation limit. Ordinary releases wait three days. Sources without a release timestamp stay eligible rather than being silently disabled. GitHub vulnerability-alert fixes skip the normal queue and the age delay. They carry the `security` label and need review.

Dependabot alerts are enabled for this repository. Dependabot's separate update bot is not used. Alert delivery also needs the Renovate app's permission to read alerts. `npm audit` does not depend on Renovate or Dependabot: the [audit workflow](../../.github/workflows/audit.yml) runs `mise run audit` weekly, and it is not a pull request gate.

### Merge policy

Renovate automerge is disabled for every dependency. Every dependency pull request needs independent review and green required CI. Review depth scales with the change and its risk.

Renovate only proposes and updates pull requests. Protection on `required` is strict and applies to administrators too. It needs an up-to-date branch and resolved conversations. `rebaseWhen` is `behind-base-branch`, so proposals stay current with `main`. The concurrency limits control how many new pull requests open. They do not limit rebases.

The `required` check covers lockfile-verified toolchain installation in every job, generated-output drift, pull-request dependency review and the CodeQL gate, integration and E2E tests, and deployment and backup checks. The npm and govulncheck audits are not in `required`; they run weekly and in release qualification (see [npm audit findings](#npm-audit-findings)). A version-only toolchain proposal is not complete while any of them fails. Never merge a proposal to test Renovate.

### Detection and synchronization

| Dependency | How it is found | What completes the update |
|---|---|---|
| npm packages | Native npm manager, for package manifests and lockfiles | Install, `mise run audit` (not a pull request check) and the API or frontend checks. React, Tailwind and ESLint updates are grouped, and each group migrates together. |
| Go modules | Native gomod manager | Module graph and sums, release notes, race, integration and build checks. A dependency may need a deliberate change to the `go` minimum. |
| Go runtime, Node.js, sqlc, golangci-lint, actionlint, ShellCheck, oasdiff, Ruff, ty, shfmt | Native mise manager, from `mise.toml` | A developer refreshes `mise.lock` and runs `mise run verify`. Go's `1.x` releases are semver-minor but never automerged. The `go` directive is a deliberate minimum and is not bumped automatically. Node.js follows the LTS line only. A finding from a new golangci-lint or actionlint version is fixed, not excluded. An oasdiff finding is an API contract decision, not something to exclude. |
| PostgreSQL | Native Compose and workflow service image managers | Server, client and configuration pins move together. A major version needs a data-preserving migration and a backup and restore check. |
| Docker images | Native Dockerfile, workflow and docker-compose managers, and the proxy-smoke regex | One image family per pull request. Nginx stable releases only (even minor lines). Dockerfile, workflow and proxy-smoke images keep their tag and get the index digest updated with it. Switching the Debian image family is a developer migration, not a version bump. |
| oapi-codegen | The regex in `api/Makefile` against upstream GitHub releases | Regenerate the Go output, migrate the behavior and validate the contract. |
| openapi-typescript and Playwright | Native npm manager | The package and the lockfile must agree, and generator drift and E2E checks must pass. |
| mise (CI binary) | Native GitHub Actions manager, through the `version` and `sha256` inputs | Renovate proposes the version and checksum together. A developer checks the release notes and the `min_version` compatibility. |
| GitHub Actions | Native workflow manager, `helpers:pinGitHubActionDigests`, and the composite actions | Each action updates its own workflow references, not unrelated actions. Local `./.github/...` references are not versioned. `ubuntu-latest` is a deliberate floating runner label, not a version pin. |

The test-provider Dockerfile under [`backend/test/`](../../backend/test) is covered, because [`renovate.json`](../../renovate.json) sets `ignoreTests` to `false`. Compose overrides without images are still supported package-file locations.

Some files are not updated automatically. Documentation versions, shell installer comparisons, PostgreSQL client-major assertions and generated headers need a manual change. Different datasources publish at different times, so grouping does not promise a complete synchronized upgrade.

Renovate cannot be assumed to run `postUpgradeTasks`, and none are configured. Renovate does not run `mise lock`, so a `mise.toml` proposal can arrive without a refreshed `mise.lock`. Required CI then fails at `mise install --locked` until a developer refreshes the lock. That fail-closed result is intended. Finish such a proposal with the [dependency pull request procedure](#dependency-pull-request-procedure).

### Validate a configuration change

Use the official validator through the pinned runtime. It runs from a temporary npm tool cache and adds no project dependency:

```sh
mise exec -- npm exec --yes --package=renovate -- renovate-config-validator --strict renovate.json
```

For extraction or lookup diagnostics, use the Renovate CLI with `--platform=local --dry-run=extract` or `--dry-run=lookup` in the checkout. GitHub datasources need a `GITHUB_COM_TOKEN` supplied privately. A local `RENOVATE_TOKEN` does not authenticate those lookups. Never print or commit a token or a raw authenticated log. A local dry run does not prove the hosted app has run. Check its Dashboard and its first real pull request after onboarding.

### Renovate pull requests

- **Patch or minor, with green required CI**: review the diff and the release notes at a depth that fits the risk. Record the verdict, then merge normally.
- **Renovate stops updating a branch once it has non-Renovate commits.** If a migration needs code changes, push the fixes to the Renovate branch only when that pull request is the single focused change. Otherwise close it and open a focused migration pull request that supersedes it, and reference it.
- Do not use rebase or recreate checkboxes or labels to hide a failure. A fresh run must pass on its own.
- Do not add schedulers, bots or Renovate configuration changes without a separate, justified pull request.

## Dependency pull request procedure

This procedure applies to every dependency pull request, whether a person, Renovate or a bot opened it. Scheduling and prioritization are decided outside the repository. Red `main` and security defects are fixed before unrelated dependency updates.

1. Read the branch's `mise.toml`, run `mise trust mise.toml` and `mise install --locked`, then run commands through `mise exec -- <command>` or the native tasks. Do not shadow the project's pins with local or global overrides. Never install candidate versions globally or edit shell profiles.
2. Read the upstream release notes for every bumped version. For a major version, also read the migration guide.
3. Keep `mise.toml`, `mise.lock` and the matching image and workflow pins in step, as described in [upgrading a pin](#upgrading-a-pin). Check new lock or mise checksums against the upstream published digests. A local download alone is not enough.
4. Diagnose each failing required check to its root cause. Read the failing job log, reproduce it locally through mise, then fix the code, tests or generated output. Never weaken a test, pin backwards silently or retry until it turns green.
5. Run the local gate: `mise run verify`. CI also runs the deployment smokes; see [CI job map](testing.md#ci-job-map).
6. Merge only through normal protection. Afterwards, check that `main` CI is green.

## Security overrides

Each override is a package-manager setting that forces a transitive dependency to a fixed version. Each one has a removal condition. Check the overrides against the manifests and the lockfiles, not against this page's history.

### minimatch in the API tooling

[`api/package.json`](../../api/package.json) overrides `minimatch` for `@redocly/openapi-core` 1.x only. The override exists because:

- The API tooling resolves `@redocly/openapi-core` 1.x through `openapi-typescript`, and that package still pins an older `minimatch` line that carries an advisory ([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)).
- Its only `minimatch` call is in the header-matching loop of `readFileFromUrl`. Since `minimatch` 11 is not callable as a module, that loop would throw if the tool configured HTTP headers. The tool configures none: it reads no Redocly config file and the contract has no remote references.
- [`api/dependency-overrides.test.mjs`](../../api/dependency-overrides.test.mjs) enforces those conditions. It fails if a Redocly config appears, a remote `$ref` or an `externalValue` appears, or the resolved `minimatch` is older than 11.

`@redocly/cli` 2.x bundles its own core and is not affected by this override. [`api/package-lock.json`](../../api/package-lock.json) gives `@redocly/cli` no dependencies, and the override applies only to `@redocly/openapi-core` 1.x.

**Removal condition:** remove the override once a released `@redocly/openapi-core` 1.x depends on `minimatch` 11.0.23 or newer, the fixed version for [GHSA-69rp-mmxg-f33g](https://github.com/isaacs/minimatch/security/advisories/GHSA-69rp-mmxg-f33g). Then confirm that `mise run audit` is still clean.

The override is build-time only. The shipped bundle and server do not use it.

### minimatch and @isaacs/nonrecursive-glob-match in the frontend

The frontend does not carry an override. The dependents' ranges still admit affected versions, so the lockfile is what holds the fixed ones. [`frontend/package-lock.json`](../../frontend/package-lock.json) must resolve `minimatch` 11.0.23 or newer and `@isaacs/nonrecursive-glob-match` 1.1.11 or newer, the fixed versions for [GHSA-69rp-mmxg-f33g](https://github.com/isaacs/minimatch/security/advisories/GHSA-69rp-mmxg-f33g). The `@isaacs/nonrecursive-glob-match` fix also covers [GHSA-5r2g-5pfx-4x5m](https://github.com/isaacs/nonrecursive-glob-match/security/advisories/GHSA-5r2g-5pfx-4x5m), which is fixed in 1.1.4. The lockfile must also resolve `glob` 15.0.12 or newer, because `glob` bundles its own copies of `@isaacs/nonrecursive-glob-match` and `brace-expansion`, and earlier versions carry an affected copy of one or both. The affected `brace-expansion` copy is covered by [GHSA-6jwq-xf8q-xcwh](https://github.com/juliangruber/brace-expansion/security/advisories/GHSA-6jwq-xf8q-xcwh). All of these are dev-only. None is shipped.

Some of these advisories are missing from the GitHub advisory database, so `npm audit` cannot report them. It also does not audit copies bundled inside a package.

### npm audit findings

`mise run audit` runs `npm audit --audit-level=moderate` for the root, `api/` and `frontend/`, and `govulncheck` for the backend. The [audit workflow](../../.github/workflows/audit.yml) runs it weekly, and release qualification runs it before each release. The workflow also scans the newest published image, with govulncheck for its Go binary and with Syft and Grype for its OS packages on both `linux/amd64` and `linux/arm64`. The OS scan fails on a Debian package vulnerability that has a fix and is medium or higher. It fails closed when a scanner errors or the Debian packages are not identified. The audit workflow is not a pull request gate: a new advisory should not block unrelated changes.

## Held upgrades

A held upgrade stays on its current version until its removal condition is met. Check the holds against the manifests and the lockfiles when you review this section.

### TypeScript

Do not move `typescript` past the version that `typescript-eslint` accepts. The current version is in [`frontend/package.json`](../../frontend/package.json).

- **Blocking package:** `typescript-eslint`. Its `typescript` peer range is recorded under `node_modules/typescript-eslint` in [`frontend/package-lock.json`](../../frontend/package-lock.json). The range is `<6.1.0`, so it excludes 6.1.0 and every later version.
- **Removal condition:** a `typescript-eslint` release whose `typescript` peer range admits the version you want. Then update `typescript-eslint`, and move `typescript` to the version it admits.
- **Alternative, not taken:** TypeScript's documented side-by-side setup, with one compiler for tooling and a second native compiler for type checking. It adds a second compiler to the toolchain.

### GO-2026-5932 in `golang.org/x/crypto/openpgp`

- **Reason:** `govulncheck` lists this advisory, which marks the whole `openpgp` package as unmaintained, for the required `golang.org/x/crypto` version. Tendo does not import or call the package, and `govulncheck` reports no reachable vulnerability in the Go modules.
- **Rule:** do not import `golang.org/x/crypto/openpgp`. An import would make the advisory apply to Tendo.
- **Removal condition:** `backend/go.mod` requires `golang.org/x/crypto` v0.59.0 or newer. v0.59.0 and v0.62.0 do not contain the package, and `govulncheck` does not list the advisory for them (checked 2026-12-23). The update arrives as a normal Renovate pull request.
- **Published image:** the audit workflow scans the newest published image binary and fails on any Go advisory other than this one ([`audit.yml`](../../.github/workflows/audit.yml)). Remove the allow-list entry for GO-2026-5932 only after a release built with `golang.org/x/crypto` v0.59.0 or newer is published. Until then the scan reads the older image, which still reports the advisory.

## Constraints that still apply

- **Vitest and its coverage plugin** must match exactly. `@vitest/coverage-v8` is a peer of `vitest`. Renovate's monorepo grouping updates them together.
- **`@testing-library/jest-dom`** declares an optional `vitest` peer. The frontend imports only `@testing-library/jest-dom/vitest`, from `frontend/src/test/setup.ts`. Its `vitest` peer range must still admit the pinned `vitest`.
- **`i18next` runs bundled-only.** No HTTP backend, language detector or `saveMissing` is configured. Adding one changes what ships and needs a separate review.
- **`@tanstack/react-query`** is used with the library defaults overridden in [`frontend/src/lib/queryClient.tsx`](../../frontend/src/lib/queryClient.tsx). Tendo uses no devtools, no persister and no generic data framework. Upgrading it must keep those overrides and that scope.
- **`react-router` runs in declarative mode.** Data and framework routers are not used. Adopting them is a design change, not a dependency bump.

## Runtime notes that still apply

These notes concern constraints that a developer or operator still has to meet. They are not upgrade history.

- **Package `engines`** are compatibility ranges for consumers, not runtime pins. The runtime versions are in [`mise.toml`](../../mise.toml) and the Dockerfiles.
- **Node.js on native Linux**: official Linux Node.js binaries link against `libatomic`. The official `node` Docker images, GitHub-hosted runners and the mise-installed binary provide it. Native Linux developer machines without it must install the distribution package, `libatomic1` on Debian and Ubuntu.
- **oapi-codegen runtime**: the generated `apimodel` package calls `github.com/oapi-codegen/runtime`. The generator requires that module at 1.9.1 or newer. The pinned version is in [`backend/go.mod`](../../backend/go.mod).
- **oapi-codegen configuration**: Tendo generates models only, with the generator's default schema-merging behavior. [`api/oapi-codegen.yaml`](../../api/oapi-codegen.yaml) keeps it that way. The contract may use only local `#/components` references, so remote `$ref`s and overlays are not used. Required nullable response properties must stay single, always-serialized pointers; `api/check-generation.mjs` enforces this. After an upgrade, `npm run check` in `api/` fails if the generated output differs from a fresh generation.
