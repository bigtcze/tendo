# Dependency and toolchain inventory

Snapshot date: 2026-12-22 (third-party GitHub Actions and build/test image pins converted to immutable commit SHAs and index digests for #804; i18next, react-i18next, i18next-cli and @tanstack/react-query rows added 2026-12-16; Go module rows re-synchronized 2026-12-10, Go toolchain row checked 2026-12-09; Node package rows, runtime pins and Go module rows re-checked against the manifests 2026-12-12; PostgreSQL row updated to 19.0 on 2026-12-13; mise row updated to CI binary 2026.12.12 2026-12-22; go-oidc row updated to v3.22.0 2026-12-16; pgx row updated to v5.13.0 2026-12-16; Traefik proxy smoke row updated to v3.8.2 2026-12-16; oauth2 row updated to v0.38.0 2026-12-16; @testing-library/jest-dom 8 migration notes added 2026-12-16; mise-action row updated to v5.6.2 2026-12-19; @redocly/cli row updated to 2.97.0 2026-12-22; typescript-eslint row updated to 8.76.0 2026-12-17; brace-expansion lockfile moved to 5.1.6 for #833 2026-12-22; see below). Developer and CI tool pins live in [`mise.toml`](../../mise.toml) with download checksums in [`mise.lock`](../../mise.lock); image, workflow and generator pins live where they are used. Renovate discovers each of them natively (see below).

## Runtimes, images, and native tools

| Component | Pinned | Newest checked | Status |
| --- | --- | --- | --- |
| Go toolchain (CI, Docker build, OIDC test provider) | 1.27.5 | 1.27.5 | Current |
| `go` directive (`backend/go.mod`) | 1.26.0 | — | Minimum language version; builds use the pinned toolchain |
| Node.js (CI, Docker web build) | 26.13.0 | 26.13.0 (LTS "Lithium") | Current; see Node.js 26 migration notes below; package engines still allow `^22.22.2` for local work |
| PostgreSQL (Compose, CI services) | 19.0 | 19.0 | Current |
| sqlc | 1.31.1 | 1.31.1 | Current; release archive SHA-256 verified against the GitHub release asset digest |
| golangci-lint | 2.15.0 | 2.15.0 | Current; GPL-3.0 developer/CI tool, not linked into Tendo; release archive SHA-256 verified against the release's `checksums.txt` |
| actionlint, ShellCheck | 1.7.12, 0.12.0 | 1.7.12, 0.12.0 | Current; workflow lint, MIT and GPL-3.0 developer/CI tools, not linked into Tendo; release archive SHA-256 verified against the GitHub release asset digests |
| oasdiff | 1.43.0 | 1.45.0 (published 2026-12-14; 1.44.0 and 1.45.0 are inside Renovate's three-day release age) | Apache-2.0 developer/CI tool for API compatibility, not linked into Tendo; `github:` backend, archive SHA-256 verified against the release's `checksums.txt` and asset digests |
| mise (CI via `jdx/mise-action` v5.6.2; local minimum via `min_version`) | CI binary 2026.12.12; local minimum `min_version` 2026.11.0 | 2026.12.15 (published upstream 2026-12-21, not yet adopted; 2026.12.13 (2026-12-19), 2026.12.14 (2026-12-19) and 2026.12.15 are newer than the adopted pin) | CI binary SHA-256 pinned in `.github/actions/toolchain`, verified against the release's `SHASUMS256.txt`; MIT |
| oapi-codegen | v2.9.0 | v2.9.0 | Current; see migration notes below |
| Distroless runtime images | `static-debian13` (`nonroot`) for the app and the test OIDC provider | same | Current; binaries are static (`CGO_ENABLED=0`), so the images carry no C library or OpenSSL (the app moved from `base-debian13` on 2026-12-01); pinned by digest |
| Build and test images | Node 26.13.0-bookworm-slim and Go 1.27.5-bookworm (Dockerfiles), Go 1.27.5 (OIDC test provider), PostgreSQL 19.0-bookworm (CI services via `mirror.gcr.io`) | same | Current; each is pinned to its tag and the index digest of that tag (see [Immutable pins](#immutable-pins)) |
| Proxy smoke images | Caddy 2.11.9, Nginx 1.30.9 (stable), Traefik v3.8.2, curl 8.23.0 | Caddy 2.11.9, Nginx 1.30.9, Traefik v3.8.2, curl 8.23.0 | Within supported lines; each is pinned to its tag and the index digest of that tag (see [Immutable pins](#immutable-pins)); newer patches arrive through Renovate |
| GitHub Actions | checkout v7.0.1, cache v6.1.0, jdx/mise-action v5.6.2, upload-artifact v7.0.2, attest v4.2.2 (release signing; MIT), docker/* (setup-buildx v4.4.1, login v4.8.0, metadata v6.2.0, build-push v7.4.0) | same | Current; every `uses:` is pinned to the full commit SHA of its exact release tag, with the tag in a trailing comment (see [Immutable pins](#immutable-pins)); actions run on Node 24 (runner ≥ 2.327.1) |

## Go modules (`backend/go.mod`)

| Module | Version | Type |
| --- | --- | --- |
| `github.com/coreos/go-oidc/v3` | v3.22.0 | direct |
| `github.com/go-chi/chi/v5` | v5.5.0 | direct |
| `github.com/jackc/pgx/v5` | v5.13.0 | direct |
| `github.com/modelcontextprotocol/go-sdk` | v1.8.0 | direct; official MCP SDK serving `POST /mcp` (stateless Streamable HTTP, ADR 0023). Apache-2.0, with older contributions MIT during the project's relicensing |
| `github.com/oapi-codegen/runtime` | v1.10.0 | direct; JSON helpers that the generated `apimodel` package calls (oapi-codegen v2.9.0 requires v1.9.1 or newer); Apache-2.0 |
| `golang.org/x/crypto` | v0.58.0 | direct |
| `golang.org/x/oauth2` | v0.38.0 | direct |
| `golang.org/x/term` | v0.49.0 | direct; reads the new password without echo in `tendo users set-password` |
| `github.com/go-jose/go-jose/v4` | v4.1.9 | direct; parses JWKS keys to refuse undersized RSA OIDC signing keys (already required by `go-oidc`); Apache-2.0 |
| `github.com/apapsch/go-jsonmerge/v2` | v2.0.0 | indirect; required by `oapi-codegen/runtime`; MIT |
| `github.com/google/jsonschema-go` | v0.4.4 | direct; MCP SDK tool schemas, imported by the MCP tool packages; MIT |
| `github.com/google/uuid` | v1.6.0 | indirect; required by `oapi-codegen/runtime`; BSD-3-Clause |
| `github.com/jackc/pgpassfile` | v1.0.0 | indirect |
| `github.com/jackc/pgservicefile` | v0.0.0-20240606120523-5a60cdf6a761 | indirect |
| `github.com/jackc/puddle/v2` | v2.2.4 | indirect |
| `github.com/segmentio/asm` | v1.1.3 | indirect; MCP SDK JSON decoding; MIT |
| `github.com/segmentio/encoding` | v0.5.4 | indirect; MCP SDK JSON decoding; MIT |
| `github.com/yosida95/uritemplate/v3` | v3.0.2 | indirect; MCP SDK resource templates (unused by Tendo); BSD-3-Clause |
| `golang.org/x/sync` | v0.25.0 | indirect |
| `golang.org/x/sys` | v0.51.0 | indirect |
| `golang.org/x/text` | v0.45.0 | direct |
| `golang.org/x/time` | v0.15.0 | indirect; MCP SDK; BSD-3-Clause |

The table mirrors `backend/go.mod` (rows re-synchronized on 2026-12-12 when the two `pgx` indirect modules were added; on 2026-12-10 the oapi-codegen runtime and its modules were added; on 2026-11-20 the MCP SDK and its modules were added). Newer releases of these modules arrive through Renovate dependency PRs, not through feature work; the go-sdk pin brings in `segmentio/asm` v1.1.3 by minimum version selection. The SDK reads no `MCPGODEBUG` setting that Tendo supports; `MCPGODEBUG=allowsessionsinstateless=1` is unsupported (ADR 0023, A4a).

`govulncheck` (x/vuln v1.9.0, Go 1.27.5): no reachable vulnerabilities. It reports GO-2026-5932 in `golang.org/x/crypto/openpgp`, which Tendo does not import or call; it is fixed only in an untagged pseudo-version of x/crypto, which Tendo does not adopt.

## Node packages

Pins may trail upstream releases; newer versions arrive through Renovate dependency PRs, and `typescript` is held (see below). `npm audit --audit-level=moderate` passes for both: `api/` reports zero vulnerabilities, and `frontend/` reports only the two low nested-minimatch findings in the `i18next-cli` row. Advisories absent from the GitHub global advisory database are invisible to it (see [Security overrides](#security-overrides)).

| Package | Pinned | Notes |
| --- | --- | --- |
| `api`: `@redocly/cli` | 2.97.0 | Requires Node.js ≥ 22.13.0 (Node 20 support dropped upstream); Tendo uses only `redocly lint` |
| `api`: `openapi-typescript` | 7.13.0 | Generated TypeScript is type-identical to 7.6.1; only JSDoc/comments changed |
| `api`: `ajv` / `ajv-formats` / `yaml` | 8.20.0 / 3.0.1 / 2.9.1 | |
| `frontend`: `@playwright/test` | 1.65.2 | Browser revision installed via `npx --no-install playwright install chromium` |
| `frontend`: `vite` / `vitest` | 8.4.4 / 5.1.2 | |
| `frontend`: `@vitest/coverage-v8` | 5.1.2 | MIT; test-only, must match the `vitest` version exactly (peer dependency; Renovate's `config:recommended` monorepo grouping updates them in one PR); measures statement coverage on demand via `mise run coverage-frontend` |
| `frontend`: `react` / `react-dom` | 19.3.1 | |
| `frontend`: `i18next` | 27.2.13 | MIT; bundled catalogs only (no HTTP backend, no language detector, no Locize or `saveMissing`); used through `src/i18n` |
| `frontend`: `react-i18next` | 18.0.3 | MIT; `useTranslation`, `I18nextProvider` and `initReactI18next` only |
| `frontend`: `i18next-cli` | 1.98.0 | MIT; test-only dev tool behind `npm run i18n:check`, not shipped in the bundle. Two low-severity `npm audit` findings (GHSA-3924-r96c-gp9w, minimatch 11.0.6–11.0.9) sit in a nested `node_modules/i18next-cli/node_modules/minimatch`; both are dev-only and below the `--audit-level=moderate` gate. npm's offered fix is a downgrade to 1.91.0, which was not taken; revisit when a fixed release ships |
| `frontend`: `@tanstack/react-query` | 5.108.7 | MIT; exact pin. `QueryClient`, `QueryClientProvider`, `useQuery`, `useInfiniteQuery`, `useQueryClient`, `keepPreviousData`, `fetchQuery`, `cancelQueries`, `setQueryData`, `getQueryState`, `resetQueries`, `invalidateQueries`, `hashKey`, `isCancelledError`, `CancelledError` and `skipToken` only, with the library defaults overridden in `src/lib/queryClient.tsx`; no devtools, no persister, no generic data framework. Declarative queries for the signed-in household read, the top-bar household list and "Show more" lists, members, facets and the installation household record; imperative multi-step screen flows through `src/app/useScopedReads.ts`; see [frontend development](frontend.md#server-state) |
| `frontend`: `react-router` | 8.5.4 | MIT; declarative mode only (`BrowserRouter`, `Link`, `matchRoutes`, `useLocation`, `useNavigate`, `useNavigationType`), no data or framework routers |
| `frontend`: `@fontsource-variable/inter` | 5.3.1 | Self-hosted Inter Variable (SIL OFL 1.1); bundled `woff2` under `/assets/` and `/fonts/INTER-OFL-LICENSE.txt`, no CDN; pinned here and in [ADR 0003](../adr/0003-ui-foundation.md) |
| `frontend`: `typescript` | 6.0.3 | Held; see below |
| `frontend`: `typescript-eslint` | 8.76.0 | |
| `frontend`: `@axe-core/playwright` (+ `axe-core`) | 4.14.1 | MPL-2.0; test-only, runs WCAG scans in production E2E, not shipped in the bundle |

## Upgrading a pin

1. Go, Node.js, sqlc, golangci-lint, actionlint, ShellCheck, oasdiff: change the version in `mise.toml`, run `mise lock --platform linux-x64,linux-arm64,macos-x64,macos-arm64` in the checkout (locked mode and CI refuse a stale lock), and commit `mise.toml` and `mise.lock` together. Check the new checksums against upstream (Go `https://go.dev/dl/?mode=json&include=all`, Node.js `SHASUMS256.txt`, sqlc, actionlint, ShellCheck and oasdiff release asset digests (oasdiff's `checksums.txt` too) via `gh api repos/<owner>/<repo>/releases/tags/<tag> --jq '.assets[] | [.name, .digest]'`). Go and Node.js version changes also update the Dockerfile images in the same branch: refresh the image digest to the index digest of the new tag (see [Immutable pins](#immutable-pins)) in the same change, so the tag and digest never disagree.
2. mise in CI: update `version` and `sha256` (the `mise-v<version>-linux-x64` entry of the release's `SHASUMS256.txt`) in `.github/actions/toolchain/action.yml`. Raise `min_version` in `mise.toml` only when the configuration needs a newer mise.
3. Playwright: update `@playwright/test` with npm; `npx --no-install playwright install chromium` installs the browser revision that the locked package expects.
4. Run the complete gate through the wrapper. Tools install side by side under the wrapper's private directory, so a candidate version never replaces what other branches or tools use.
5. For a major version, read the upstream release notes and migration guide first and record behavior changes under a migration-notes heading in this file.

## Immutable pins

Third-party build, test and CI dependencies are pinned to immutable content while keeping their version visible for Renovate:

- **GitHub Actions** (`uses:` in workflows and composite actions, excluding local `./.github/...` references): `owner/repo@<40-hex commit SHA> # <tag>`. Resolve a tag with `gh api repos/<owner>/<repo>/git/ref/tags/<tag>`; for an annotated tag, dereference `gh api repos/<owner>/<repo>/git/tags/<sha> --jq .object.sha` to the commit.
- **Docker images** (Dockerfiles, workflow service images, proxy smoke): `image:tag@sha256:<index digest>`. The digest is the registry's manifest-list or OCI index digest for that tag, so it covers every platform the build uses. Print it with `docker buildx imagetools inspect <image:tag> --format '{{.Manifest.Digest}}'` and confirm `mediaType` is an OCI index or manifest list with `linux/amd64` and `linux/arm64`. `mirror.gcr.io/library/postgres` carries the same digest as `postgres` on Docker Hub.
- **Deliberately tag-only**: `compose.yaml` (`postgres:19.0-bookworm`) is a published release asset, and digest-pinning it would change self-hosted upgrade and deploy behavior; `scripts/upgrade-smoke.sh` reads its `postgres:<major>` line. The project's own `ghcr.io/bigtcze/tendo` image is pinned by digest only when an operator chooses to (see [update](../admin/update.md)), not by the source tree.
- **Renovate** maintains the pins: `helpers:pinGitHubActionDigests` for actions, `pinDigests` for Docker images from the Dockerfile, workflow and proxy-smoke managers. The Docker digest rule does not apply to `docker-compose`, so `compose.yaml` stays tag-only, and the oapi-codegen GitHub-releases pin is not a digest.

## Renovate maintenance

[`renovate.json`](../../renovate.json) uses Mend-hosted Renovate with `config:recommended`, the Dependency Dashboard, at most three regular PRs/branches and one new regular PR per hour. Ordinary releases wait three days; sources without a release timestamp remain eligible rather than being silently disabled. GitHub vulnerability-alert fixes skip the normal queue and age delay, carry `security`, and require review. Dependabot alerts are enabled for this repository; Dependabot's separate update bot is not enabled. Alert delivery also requires the Renovate app's permission to read alerts; `npm audit` remains a mandatory independent gate.

### Detection and synchronization

| Dependency | Detection | Completion boundary |
| --- | --- | --- |
| npm packages | Native npm manager, both package manifests and lockfiles | Install/audit, API or frontend checks. React/types, Tailwind/compiler integration and ESLint/core configuration have narrow groups. Required indirect Go modules are enabled too. |
| Go modules | Native gomod manager | Module graph/sums, release notes, race/integration/build checks; dependencies may require a deliberate language-minimum migration. |
| Go runtime | Native mise manager (`mise.toml`) and Dockerfiles | Grouped proposal; developer refreshes `mise.lock`, synchronizes image pins and runs `mise run verify`. Go's `1.x` language releases are semver-minor but never automerge. The `go` directive in `backend/go.mod` is a deliberate minimum, not an automatically bumped runtime. |
| Node.js | Native mise manager (`mise.toml`) and Dockerfile | Node versioning admits LTS, not Current, retaining image suffixes; developer refreshes `mise.lock`. Package engines are compatibility ranges, not authoritative runtime pins. |
| sqlc | Native mise manager (`mise.toml`, aqua backend) | Developer refreshes `mise.lock`, regenerates code and passes the drift check. |
| golangci-lint | Native mise manager (`mise.toml`, aqua backend) | Developer refreshes `mise.lock`, reads the release notes for new or changed `standard` checks and fixes findings rather than excluding them. |
| actionlint, ShellCheck | Native mise manager (`mise.toml`, aqua backend) | Developer refreshes `mise.lock` and fixes new findings in workflow files rather than ignoring them. |
| oasdiff | Native mise manager (`mise.toml`, `github:` backend) | Developer refreshes `mise.lock`, reads the release notes for changed check IDs or levels, and re-runs `npm run check`; a finding is a contract decision, not something to exclude. |
| mise | Native GitHub Actions manager (`jdx/mise-action` `version`/`sha256` inputs) | Renovate proposes the version and checksum together; developer checks release notes and `min_version` compatibility. |
| oapi-codegen | `api/Makefile` regex against official GitHub releases | Regenerate Go output, migrate behavior and validate contracts. |
| openapi-typescript / Playwright | Native npm manager | Package and lockfile agree; generator drift or Playwright E2E checks must pass. |
| PostgreSQL | Native Compose and workflow service images (CI pulls `mirror.gcr.io/library/postgres` pinned by digest, grouped with `postgres`); `compose.yaml` stays tag-only | Synchronize server/client/configuration pins and integration fixtures. Majors require an explicit data-preserving migration and backup/restore validation. |
| Docker images | Native Dockerfile and workflow managers and the proxy-script regex (`tag@digest`, digest pinned); native docker-compose manager for `compose.yaml` (tag only) | One image family per PR. Nginx is restricted to even-minor stable releases. Dockerfile, workflow and proxy-smoke images keep their tag and get the index digest updated with it; switching Debian image families is a developer migration, not version discovery. `compose.yaml` and the project's own `ghcr.io/bigtcze/tendo` image are deliberately not digest-pinned (see [Immutable pins](#immutable-pins)). |
| GitHub Actions | Native workflow manager, including the composite `.github/actions/toolchain` and `.github/actions/playwright-browsers`; `helpers:pinGitHubActionDigests` | Each action groups its own workflow references, not unrelated actions. Every `uses:` is a full commit SHA with the release tag as a comment, and Renovate updates both. Local `./.github/...` references are not versioned. GitHub runner `ubuntu-latest` is intentionally floating, not a version pin. |

The test-provider Dockerfile under `backend/test/` is explicitly included by overriding the recommended test-directory exclusions. Compose overrides without images still remain supported package-file locations. Documentation versions, shell installer comparisons, PostgreSQL client-major assertions and generated headers are not rewritten automatically. Different datasources may publish at different times, so grouping does **not** promise a complete synchronized upgrade.

Hosted Renovate cannot safely be assumed to execute arbitrary `postUpgradeTasks`; none are configured. Renovate treats `mise lock` as an unsafe execution, so a `mise.toml` proposal may arrive without a refreshed `mise.lock`; required CI then fails at `mise install --locked` until the developer refreshes the lock, which is the intended fail-closed boundary. Incomplete proposals are finished following the [Dependency PR procedure](#dependency-pr-procedure) below, which requires open-PR triage, candidate-branch toolchain provisioning, migration/release-note review, the complete native local gate, protected merge and green main CI.

### Merge policy

Renovate automerge is disabled for all dependencies. Every dependency PR requires independent review and green required CI; review depth scales with the actual change and risk. Existing grouping, schedules and package-specific version constraints are preserved.

Renovate only proposes and updates PRs. Strict `required` protection, enforced for administrators, still requires an up-to-date branch and resolved conversations. `rebaseWhen` remains `behind-base-branch` to keep proposals current with `main`. `prHourlyLimit` and `prConcurrentLimit` limit new PR creation and the number of ordinary open PRs, but do not rate-limit rebases. The `required` aggregate includes lockfile-verified toolchain installation in every job, generated-output drift, audits, native integration/E2E and deployment/backup checks. A version-only toolchain proposal is not complete while any of these fail; never merge it merely to test Renovate.

### Validate a configuration change

Use the official validator through the pinned runtime (temporary npm tool cache only; no project dependency or new manager):

```sh
mise exec -- npm exec --yes --package=renovate -- renovate-config-validator --strict renovate.json
```

For extraction/lookup diagnostics, use the official Renovate CLI with `--platform=local --dry-run=extract` or `--dry-run=lookup` in the checkout. Provide `GITHUB_COM_TOKEN` privately for GitHub datasources; local-platform `RENOVATE_TOKEN` alone does not authenticate those lookups. Never print or commit tokens or raw authenticated logs. A local dry run does not prove the hosted app has run; inspect its Dashboard and first actual PR after onboarding.

## Dependency PR procedure

Procedure for every dependency PR (human, Renovate or self-opened). Scheduling and prioritization are external. Red main and security defects must not be hidden by unrelated dependency updates.

1. Review the branch's Mise configuration, run `mise trust mise.toml` and `mise install --locked`, then use `mise exec -- <command>` or native tasks. Do not shadow project pins with local/global overrides. Never install candidate versions globally, edit shell profiles, or change unrelated runtime services.
2. Read the upstream release notes for every bumped version; for a major, read the migration guide and record behavior changes under a migration-notes heading in this file.
3. Keep `mise.toml`, `mise.lock` and the matching image/workflow pins in sync ("Upgrading a pin" above). Verify new lock or mise checksums against the upstream published digests, never a local download alone.
4. Diagnose each failing required check to root cause: read the failing job log, reproduce locally through Mise, then fix code/tests/generated output. Never weaken tests, pin backwards silently, or retry to green.
5. Run the complete gate: `mise run verify`.
6. Merge only through normal protection; afterwards verify green `main` CI.

### Renovate PRs

- Patch/minor with green required CI: independently review the diff and release notes at a depth appropriate to risk, record the verdict, then merge normally.
- Renovate stops updating a branch once it has non-Renovate commits. If a migration needs code changes, push fixes to the Renovate branch only when that PR is the single focused change; otherwise close it and open a focused migration PR that supersedes it, and reference it.
- Do not use rebase/recreate checkboxes or labels to hide failures; a fresh run must pass on its own.
- Do not create schedulers, bots or Renovate config changes without a separate justified PR.

## Security overrides

- **minimatch 11.0.19** (override pin; [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), published 2026-10-30, moderate: `**/..` glob-part amplification at `optimizationLevel >= 2`, fixed only in 11.0.1+; no 10.x/5.x backport). 11.0.12 also fixes [GHSA-49wm-jrhm-7jr8](https://github.com/isaacs/minimatch/security/advisories/GHSA-49wm-jrhm-7jr8) (published 2026-12-08, low: shared matcher cache key collision when `braceExpandMax`/`maxGlobstarRecursion` is null, NaN or ±Infinity; affects 11.0.3–11.0.11), which Tendo's ESLint/openapi-core usage does not reach because neither sets those options. 11.0.13 (#774) only stops merging a brace alternative that has an unclosed `[` into an extglob row, so a later alternative's `]` can no longer close it (correctness fix, no advisory); dependencies and engines are unchanged. 11.0.14–11.0.18 (#832) fix [GHSA-x3pc-7mcg-p4r2](https://github.com/isaacs/minimatch/security/advisories/GHSA-x3pc-7mcg-p4r2) (published 2026-12-17, moderate: the shared matcher cache weight ignored rows added by `optimizationLevel: 2`, so cached `**/..` patterns could exhaust the heap; affects 11.0.8–11.0.13), raise the `@isaacs/nonrecursive-glob-match` range from ^1.1.0 to ^1.1.3 (11.0.14), ^1.1.4 (11.0.15), ^1.1.7 (11.0.16) and ^1.1.8 (11.0.17+); api's lockfile resolves 1.1.9, past [GHSA-5r2g-5pfx-4x5m](https://github.com/isaacs/nonrecursive-glob-match/security/advisories/GHSA-5r2g-5pfx-4x5m) (fixed in 1.1.4, which adds the per-call work budget). From 11.0.16 the package entry is a bundled `dist/*/index.min.js` (11.0.14 and 11.0.15 still load unbundled `index.js`) that inlines brace-expansion 5.0.12, balanced-match 4.0.4 and its own copy of `@isaacs/nonrecursive-glob-match`, not the lockfile 1.1.9; that copy carries the 1.1.4 work budget and the `braceEscape` regex of published 1.1.7–1.1.9, whose sources are identical, so its exact version cannot be pinned beyond that. 11.0.19 (#850) is a correctness-only fix (no advisory): at `optimizationLevel: 2`, `*` no longer absorbs `.`/`..` rows with `dot`, a Windows `//./` device path keeps its `.`, and `..` in a tested path removes a literal `**` directory; at any level, a portion that is only `?()` or `*()` is literal, and brace rows are left unmerged when the merged portion would exceed the maximum pattern length (previously a throw), while `escape()`/`unescape()` honor `allowWindowsEscape: false`; its dependency ranges are unchanged, and the third-party code inlined in the CommonJS bundle is byte-identical to 11.0.18. Engines are unchanged. Only the `api` manifest carries an npm `overrides` entry, scoped to `@redocly/openapi-core` 1.x, until that archived line stops pinning minimatch ^5 (openapi-typescript 7.13.0 still requires it). Tendo never passes untrusted glob patterns. The override is build-time only, so the shipped bundle and server are unaffected.
  - brace-expansion (#833): `api` and `frontend` lockfiles resolve 5.1.6 (a normal in-range update; 5.0.13 is the first fixed release, no override). The copy the `api` override loads is the one inlined in the minimatch 11.0.16+ `index.min.js` bundle, which carries brace-expansion 5.0.12, predating the 5.0.13 fix for [GHSA-6jwq-xf8q-xcwh](https://github.com/juliangruber/brace-expansion/security/advisories/GHSA-6jwq-xf8q-xcwh) (CPU denial of service on crafted brace patterns). That bundled copy is unchanged as of minimatch 11.0.21 (latest); keep this caveat until an upstream minimatch bundles brace-expansion >= 5.0.13, then remove it. The copy is reached only through glob patterns, and openapi-core's sole minimatch call is unreachable without configured headers (see the `api` sub-bullet). Frontend's unbundled minimatch 11.0.12 and nested 11.0.9 now load the lockfile `@isaacs/nonrecursive-glob-match` 1.1.9, at or above the 1.1.4 fix for [GHSA-5r2g-5pfx-4x5m](https://github.com/isaacs/nonrecursive-glob-match/security/advisories/GHSA-5r2g-5pfx-4x5m) (medium, patched 1.1.4, affected <1.1.4), via a normal in-range update from `^1.1.0`; it is a dev-only ESLint and i18next-cli dependency, updated under [#834](https://github.com/bigtcze/tendo/issues/834). Both advisories are missing from the GitHub global advisory database, so `npm audit` cannot report them; it would also miss the bundled brace-expansion copy even once listed, because it audits only lockfile packages.
  - `frontend`: override removed (#738). `eslint` ^11.0.5, `@eslint/config-array` ^11.0.5 and `@typescript-eslint/typescript-estree` ^11.0.1 now require minimatch ≥ 11.0.1, and `frontend/package-lock.json` resolves a single deduped 11.0.12. ESLint's JSON output (files, rule IDs, lines) is byte-identical before and after the removal.
  - `api`: override scoped to `@redocly/openapi-core` 1.x. Its only minimatch use is `require('minimatch')(url, pattern)` in the header-matching loop of `readFileFromUrl`. minimatch 11 is not callable as a module, so that loop would throw once any `resolve.http.headers` are configured. The openapi-typescript 7.13.0 CLI calls `loadConfig`, which also turns Redocly login tokens into headers, only when `findConfig` finds `redocly.yaml` or `.redocly.yaml` in its working directory (`api/`, no parent search). Otherwise it calls `createConfig`, which configures no headers. `@redocly/cli` 2.x bundles its own openapi-core 2.x and is unaffected. `api/dependency-overrides.test.mjs` fails if a Redocly config, a remote `$ref` or an `externalValue` appears, or if openapi-core resolves a minimatch older than 11. Generated `api/generated/*` output is byte-identical.
  - Remove the `api` override once upstream releases of `@redocly/openapi-core` 1.x (via openapi-typescript) depend on minimatch ≥ 11.0.1, then confirm `npm audit` is still clean.
  - 11.0.3 → 11.0.4 (PR #378): the published package differs only in `engines.node` (drops Node 18; Tendo pins Node 26); code is byte-identical.

## Held upgrades

- **TypeScript 7.0.2**: `typescript-eslint` 8.76.0 declares a `typescript <6.1.0` peer range. TypeScript's documented side-by-side setup (TS 6 for tooling, TS 7 native compiler for type checking) is possible but adds a second compiler; revisit when `typescript-eslint` supports TS 7.

## @testing-library/jest-dom 8 migration notes (7.0.1 → 8.0.0)

- **Breaking, vitest peer**: vitest < 5 support is dropped; the optional vitest peer range is now `>=5 <6` (was `>= 0.32`). Tendo pins `vitest` and `@vitest/coverage-v8` at 5.1.2, so the range is met. The frontend imports only `@testing-library/jest-dom/vitest`, in `frontend/src/test/setup.ts`.
- **Types**: `types/vitest.d.ts` now declares `Assertion<R, T> extends TestingLibraryMatchers<T, R>`, so matchers return vitest's `void | Promise<void>` instead of `any`. Tendo's `tsc -b --noEmit`, eslint (zero warnings) and Vitest suite pass unchanged.
- **No runtime change**: between the 7.0.1 and 8.0.0 npm tarballs only `package.json`, `README.md`, type tests and `types/vitest.d.ts` differ. The lockfile integrity matches the registry, and the release carries npm SLSA provenance from `github.com/testing-library/jest-dom`.
- Source: [v8.0.0 release](https://github.com/testing-library/jest-dom/releases/tag/v8.0.0) (testing-library/jest-dom#742).

## Node.js 26 LTS migration notes (24.22.2 → 26.13.0)

- **LTS only**: 26.13.0 (2026-10-28) is the first Node 26 LTS release ("Lithium", supported through April 2029) and changes only release metadata from 26.12.1, which was Current. Renovate PR #286 first proposed 26.12.0/26.12.1 and left the former toolchain manifest's Node pin on 24.22.2; all pins now move together to 26.13.0.
- **Bundled tools**: npm 11.19.1 → 11.20.0 (same major, no breaking changes listed); V8 13.6 → 14.6; OpenSSL 3.5.9 unchanged; Undici 8; Temporal enabled by default.
- **Removed or deprecated APIs** (Node 25/26): `http.ServerResponse.prototype.writeHeader()` (use `writeHead()`), legacy `_stream_*` modules, `--experimental-transform-types`, `fs.F_OK`/`R_OK`/`W_OK`/`X_OK` aliases and `SlowBuffer` removed; `module.register()` runtime-deprecated; Corepack no longer bundled. Repository scripts use none of these and Tendo does not use Corepack.
- **libatomic**: since Node 25 official Linux binaries link against `libatomic`. The official `node:*-bookworm-slim` image, GitHub-hosted runners and the mise-installed binary all run it; the Docker web build and every deployment smoke pass. Native Linux developer machines without it must install the distribution package (Debian/Ubuntu `libatomic1`).
- Sources: [v26.0.0](https://nodejs.org/en/blog/release/v26.0.0), [v25.0.0](https://nodejs.org/en/blog/release/v25.0.0), [v26.13.0](https://nodejs.org/en/blog/release/v26.13.0).

## oapi-codegen v2.9.0 notes

- Upstream: [v2.9.0 release notes](https://github.com/oapi-codegen/oapi-codegen/releases/tag/v2.9.0). Go 1.26 is required to build the generator and the generated code. The `go` directive in `backend/go.mod` is already 1.26.0.
- Generated code requires `github.com/oapi-codegen/runtime` v1.9.1 or newer; the module is pinned at v1.10.0 in `backend/go.mod`. The generated `apimodel` package calls `runtime.JSONMarshal` and `runtime.JSONUnmarshal`.
- Nullable fields no longer get `omitempty` (upstream #2505). `Item.lastCompletedOn` was already always set by the adapter, so its wire format is unchanged. The `McpPolicyEventList` last page now serializes `"nextCursor": null` instead of omitting it; the contract allows "Absent or null". The nullable request models also drop `omitempty`, but requests are decoded by `httpx.ReadObject`, so this has no effect.
- Remote `$ref`s are refused by default, and overlay targets use RFC 9535 JSONPath. Neither applies: `api/openapi.yaml` uses only local `#/components` references and there are no overlays.
- The default `compatibility.schema-merging-behavior` stays `v2`; `api/oapi-codegen.yaml` does not set it.
- Runtime v1.10.0 sends spaces in query parameters as `%20`. Tendo does not set `runtime.DefaultQueryEncoder` or `runtime.SetJSONCodec`, and its generated code is models only, so this changes nothing in Tendo.

## oapi-codegen v2.8.2 notes

- Security release ([GHSA-2vcr-56fq-97rw](https://github.com/oapi-codegen/oapi-codegen/security/advisories/GHSA-2vcr-56fq-97rw), [GHSA-x3wv-qq4q-hj6r](https://github.com/oapi-codegen/oapi-codegen/security/advisories/GHSA-x3wv-qq4q-hj6r)): implicit `oneOf`/`anyOf` discriminator mapping keys and the contents of whole-document external `$ref`s are now validated before reaching generated Go.
- `api/openapi.yaml` uses only local `#/components` references and no implicit discriminator mappings from untrusted specifications. Regenerated output differs from v2.8.1 only in the `Code generated … version` header.

## oapi-codegen v2.8.1 notes

- Security release: strict servers bind the validated request body, `allow-remote-refs-from` (default `"*"`) gates remote `$ref`s, and specification strings reaching generated Go are quoted or validated.
- Tendo generates models only (`strict-server: false`), and `api/openapi.yaml` uses only local `#/components` references, so none of these paths apply. Regenerated output differs from v2.8.0 only in the `Code generated … version` header; `scripts/check-api-generation.sh` pins that header.

## oapi-codegen v2.8.0 migration notes

- **Nullability**: v2.8.0 maps OpenAPI 3.1 `type: [T, 'null']` and `oneOf: [..., {type: 'null'}]` to `*T` natively. `x-go-type` now names the base Go type, so pointer hints (`x-go-type: '*string'`) stack into `**T`. Response schemas therefore carry no pointer `x-go-type` hints; `api/check-generation.mjs` fails if a required nullable response property is not a single, always-serialized pointer. Request schemas keep their `x-go-type: '*T'` hints so the generated optional request models stay `**T` (omitted / null / value), exactly as with v2.7.2; requests are decoded by `httpx.ReadObject`, not these models. The readOnly `Item.lastCompletedOn` keeps its v2.7.2 `**string` shape, always set by the adapter.
- **Enum constants**: colliding enum values are now prefixed with the type name (for example `SubjectValidationProblemCodeInvalidLength`), and `const` values generate enums (`OIDCValidationProblemStatus`). Wire values are unchanged; no adapter referenced the renamed constants.
- **Security scopes**: `SessionCookieScopes`/`SetupTokenScopes` and their context-key types are no longer emitted. They were never used for enforcement. `backend/cmd/tendo/security_contract_test.go` instead walks the production route composition and checks every operation against its declared `security` requirement. The `enable-auth-scopes-on-context` compatibility flag is intentionally not used.
