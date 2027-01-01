# Development and verification

This guide covers how to run Tendo's checks locally, what CI runs, and how to read failures. Versions live in their source files: [`mise.toml`](../../mise.toml) and [`mise.lock`](../../mise.lock) for native tools, `frontend/package.json` and `frontend/package-lock.json` for the frontend, and `api/package.json` and `api/Makefile` for the API. Dependency policy is in [dependencies](dependencies.md).

## Prerequisites

- [mise](https://mise.jdx.dev) at or above the `min_version` in `mise.toml`.
- A C compiler (`gcc`) for race-enabled Go tests, `make`, and Python 3.
- Native PostgreSQL client `psql` and a dedicated PostgreSQL 19 test service (see below).
- Docker Engine with the Compose plugin, only for the Compose smokes and the runtime checks in [runtime](runtime.md).
- System libraries for Playwright's browsers. `mise run verify` installs the browser builds, but not their operating-system dependencies.

## Install the pinned toolchain

From the repository root:

```sh
mise trust mise.toml
mise install --locked
mise exec -- bash -c 'go version; node --version; sqlc version'
```

Locked mode rejects missing lock entries and archives whose checksums do not match `mise.lock`. Run commands through `mise exec -- <command>`. The project sets `GOTOOLCHAIN=local` and `GOENV=off`, so Go does not download a different toolchain. Do not change global mise config or shell profiles to override project tools. If versions differ, check `mise config ls` and `mise ls --current`.

## Set up the dedicated PostgreSQL test service

Use a PostgreSQL 19 instance that is used only for tests. Never point the test harness at a production or shared application database. The instance needs a `postgres` maintenance database and one pre-provisioned role. Run this once as the administrator of that instance:

```sql
CREATE ROLE tendo NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
```

The harness checks that this role cannot log in, has no elevated attributes and inherits no other role. It never alters that role, and it creates a fresh login role for each run. Operator-specific service setup is outside this repository.

Export the admin URL in your shell without printing it. The example below uses TLS verification:

```sh
read -rsp 'Dedicated test-service PostgreSQL admin password: ' PG_TEST_ADMIN_PASSWORD; printf '\n'
PG_TEST_ADMIN_PASSWORD_ENC=$(PG_TEST_ADMIN_PASSWORD="$PG_TEST_ADMIN_PASSWORD" python3 -c 'import os, urllib.parse; print(urllib.parse.quote(os.environ["PG_TEST_ADMIN_PASSWORD"], safe=""))')
export TENDO_TEST_POSTGRES_ADMIN_URL="postgresql://postgres:${PG_TEST_ADMIN_PASSWORD_ENC}@127.0.0.1:5432/postgres?sslmode=verify-full&sslrootcert=/path/to/test-service-ca.pem"
unset PG_TEST_ADMIN_PASSWORD PG_TEST_ADMIN_PASSWORD_ENC
```

If you keep the URL in a private file, such as `~/.config/tendo-test/env`, you can source that file in your shell. Never print it or commit it. `sslmode=disable` is acceptable only for a local, disposable instance.

Every per-run connection that `scripts/postgres-test-service.py` provisions (integration, coverage, E2E and visual runs) carries `options=-c synchronous_commit=off`, so commits do not wait for WAL flush. Committed rows stay visible to every session; only crash durability of the disposable test databases is given up. The server setting is never changed.

Safety rules, enforced by the harness:

- The admin URL is a high-privilege connection. The test helpers remove it from child process environments. Servers that Playwright starts get no inherited variables except `PATH`, `HOME`, `TMPDIR` and `LANG` (`BASE_KEYS` in `frontend/playwright.config.ts`, for the app and the OIDC provider). The app also gets its own allowlist, `APP_KEYS`, and the OIDC provider gets only its explicit settings. The native runner's `process_env` (`scripts/e2e-native-runner.py`) builds the environment for its suite and opt-in runs, including the Playwright process. It passes only its own allowlist, the test clock and fixed public settings.
- Per-run roles, databases and upgrade fixtures get unique names. Cleanup deletes only resources the run owns, checked by OID and owner. A name collision fails the run; it never adopts or deletes an existing resource.
- The harness never drops cluster-wide roles or databases and never uses `DROP OWNED`.
- If a run is killed with SIGKILL, cleanup cannot run, and nothing later removes its leftovers. Uniquely named roles and databases (`tendo_m_*`, `tendo_r_*`, `tendo_db_*` and `tendo_upgrade_*`) may remain. Remove them by hand only after confirming that no run is using them. Never drop a cluster-wide role or database, and never use `DROP OWNED`.

## Targeted checks and complete pre-PR gate

### Targeted checks

For focused debugging, run one standard check in the pinned environment:

```sh
mise exec -- bash -c 'cd backend && go test ./path/to/package'
mise exec -- bash -c 'cd frontend && npm test -- path/to/test'
mise exec -- bash scripts/setup-integration.sh   # PostgreSQL integration suite; needs TENDO_TEST_POSTGRES_ADMIN_URL
mise exec -- bash scripts/check-sqlc.sh          # generated SQL code drift
mise exec -- bash scripts/e2e-smoke.sh          # full production-build browser suite; run npm ci in frontend first
```

Expected result: each command exits 0. A failing test or check prints its failure and exits non-zero. Fix it and rerun the same command.

### Format, lint and check

```sh
mise run format   # writes: gofmt, Prettier, Ruff format, shfmt (only non-baseline files)
mise run lint     # actionlint, golangci-lint, ty, frontend and API lint and typecheck
mise run check    # fast local gate: contracts, formatting and lint; no database, Docker or browsers
```

`check` and `lint` need no PostgreSQL, Docker or browsers. They do need the npm packages installed first: run `npm ci` in the repository root, `frontend/` and `api/` (`mise run verify` does this). `check` is a fast subset of `verify`. `verify` is not a superset of CI: see the [CI job map](#ci-job-map).

### Complete pre-PR gate

```sh
mise run verify
```

Expected result: the task prints `==> <stage>` for each stage and exits 0. Stages run in order and stop at the first failure. In order, they cover:

1. Locked engineering contracts: `sha256sum -c .agents/LOCKED_SHA256SUMS`.
2. Policy tests for the latest-release resolver, release notes, release source, the release SBOM (`scripts/test_release_sbom.py`, offline), the CodeQL gate (`scripts/test_codeql_pr_gate.py`, with a fake `gh`) and local E2E result retention (`scripts/test_e2e_native_retention.py`, offline).
3. Formatting check: Prettier (`frontend/` and `api/` TS, JS and CSS), Ruff format (`scripts/`) and shfmt (`scripts/`). Go formatting is stage 6.
4. Python type check: `ty check scripts`.
5. Workflow lint: `actionlint`, with ShellCheck on workflow `run:` scripts.
6. Go formatting (`gofmt -l` over every `.go` file under `backend/`).
7. Go lint: `golangci-lint run ./...` (`go vet`, `staticcheck`, `gosec` and structure checks).
8. Go unit tests with the race detector, excluding five PostgreSQL-dependent packages (identity, household, subject, item and reminder `postgres`).
9. PostgreSQL integration tests (`scripts/setup-integration.sh`).
10. sqlc generated-output drift (`scripts/check-sqlc.sh`).
11. `go build ./...`.
12. API checks: `npm ci`, `npm run check` in `api/`.
13. Frontend checks: `npm ci`, `npm run check` in `frontend/`.
14. Playwright browsers for the locked `@playwright/test` version.
15. Production E2E (`scripts/e2e-smoke.sh`).
16. Visual regression and README image checks (`TENDO_VISUAL_MODE=1 scripts/e2e-smoke.sh`).

`npm run check` in `frontend/` runs lint, typecheck, `i18n:check`, unit tests and the production build. `npm run check` in `api/` runs `make check`: Redocly OpenAPI lint, six Node test suites (health, contract, OIDC middleware, dependency overrides, structure and compatibility), the health and generation checks, then `scripts/check-api-generation.sh` for generated-code drift.

`mise run audit` is not part of `verify`. It runs `npm audit --audit-level=moderate` for the root, `api/` and `frontend/`, and `govulncheck` (version `GOVULNCHECK_VERSION` in `mise.toml`) over the backend source. The [audit workflow](../../.github/workflows/audit.yml) runs it weekly and also scans the published image. The scan of the Go binary fails on any Go advisory except the one accepted hold GO-2026-5932 ([dependencies](dependencies.md#go-2026-5932-in-golangorgxcryptoopenpgp)). The scan of the OS packages of both platforms, with Syft and Grype, fails on a Debian package vulnerability that has a fix and is medium or higher. Release qualification runs `mise run audit` before each release. New advisories appear without a repository change, so it is not a pull request gate.

`verify` is not a superset of CI. It does not run the deployment smokes, which run only in the CI `deployment` job. Run one locally when you change its area, with `bash scripts/<name>.sh`; the names are in the [CI job map](#ci-job-map). A local pass does not replace the required GitHub checks.

## Formatting baseline

Formatting is checked, not reformatted wholesale. Each tool's own ignore mechanism lists the existing files that do not match its style yet. New files and already-conforming files are checked automatically. Editors that honor the same settings leave listed files alone.

| Tool | Scope | Config | Baseline |
|---|---|---|---|
| Prettier 3 (root devDependency, pinned in `package.json`) | `frontend/**/*.{ts,tsx,js,mjs,css}`, `api/**/*.{mjs,js,ts}` | `.prettierrc.json` (`api/**/*.{mjs,js,ts}` uses no semicolons) | `.prettierignore`: a permanent section (`node_modules/`, `api/openapi.yaml`, `api/compat/`, `api/generated/`) and a shrinkable legacy section |
| Ruff format (`mise.toml`) | `scripts/*.py` | `ruff.toml` (`force-exclude`, `extend-exclude`) | `extend-exclude` in `ruff.toml` |
| shfmt (`mise.toml`) | `scripts/*.sh` | `.editorconfig` (`[*.sh]`) | `[scripts/…] ignore = true` sections in `.editorconfig` |
| gofmt (Go toolchain) | `backend/**/*.go` | none (gofmt has no config) | none; the whole backend already conforms |

Go and Makefile indentation are set in `.editorconfig`. Formatter flags are not passed on the command line, so `.editorconfig` and the config files stay the only sources of style. `mise run format` writes changes; `mise run check` and `mise run verify` only check them.

Rules for the baseline:

- Never add a file to a baseline for a new change. A new file must conform.
- To move a file out of a baseline, run the formatter on that one file in the same change (`npx --no-install prettier --write <file>`, `ruff format <file>`, `shfmt -w <file>`), remove its entry, and review the diff: formatting-only, no behavior change.
- Each baseline entry is reviewed in the change that removes it; no bulk reformat is accepted in a feature or fix pull request.
- Remove any entry whose file has been deleted or renamed.

## Type checks

- Python scripts: `ty check scripts` (pinned in `mise.toml`, `mise lock` checksums). It runs in `lint`, `check`, `verify` and the `required` backend job.
- Frontend: `tsc` in strict mode (`npm run typecheck` in `frontend/`).
- Go: the compiler and `golangci-lint`.

## Test coverage

The test strategy requires at least 90% statement coverage, measured separately for Go (unit and PostgreSQL integration together) and for the frontend. It is not a CI gate and has no branch-coverage requirement. Coverage does not measure test quality, and tests are not written only to reach the floor ([test strategy](../../.agents/TEST_STRATEGY.md)).

| Code | Command | What is measured |
|---|---|---|
| Go | `mise run coverage-go` (needs `TENDO_TEST_POSTGRES_ADMIN_URL`) | Every package of this module that `./cmd/tendo` links, from the unit and PostgreSQL integration suites together. Generated sqlc and oapi-codegen files and test-only packages are excluded. The script runs without the race detector. Set `TENDO_GO_COVERAGE_PROFILE=<path>` to keep the merged profile for `go tool cover -html`. |
| TypeScript | `mise run coverage-frontend` (after `mise exec -- npm --prefix frontend ci`) | Vitest with the V8 provider over `frontend/src/**/*.{ts,tsx}`, excluding tests and `src/test/`. An HTML report can be written with `npm run test:coverage -- --coverage.reporter=html` in `frontend/`. |

Historical measurement, taken before the 90% floor: on 2026-12-17 from release `v5.1.1` (`c0e5b147f742e08d59aa55959d844e8a2956098c`), using a dedicated PostgreSQL 19.0 container. Both diagnostics exited with code 0. Run the commands above for the current figures.

- Go: 88.9% across 30 production packages.
- TypeScript: 92.96% of statements (8,215 of 8,837); 89.25% of branches, 96.63% of functions and 96.86% of lines.

Playwright E2E and the deployment smokes are not instrumented, so these numbers do not include them.

## Maintainability checks

Structural review triggers from [`.agents/CODE_QUALITY.md`](../../.agents/CODE_QUALITY.md) are enforced with standard linters. There is no project-specific metrics tool.

| Code | Tool and configuration | Thresholds |
|---|---|---|
| Authored frontend `src/**/*.ts(x)` | ESLint core rules in [`frontend/eslint.config.js`](../../frontend/eslint.config.js) | `complexity` 15; `max-depth` 4; `max-lines-per-function` 80 (blank lines and comments skipped); `max-lines` 350 (blank lines skipped) |
| Authored Go | golangci-lint v2 in [`backend/.golangci.yml`](../../backend/.golangci.yml) (version pinned in `mise.toml`) | `gocyclo` 15; `gocognit` 30; `funlen` 78 body lines (80 including the signature and closing brace); revive `max-control-nesting` 4 and `file-length-limit` 500 non-blank lines (comments count) |

The Go linters are the `standard` set (`errcheck`, `govet` with all analyzers except `fieldalignment` and `shadow`, `ineffassign`, `staticcheck` and `unused`), plus `gocyclo`, `gocognit`, `funlen`, `revive` and `gosec`. `gofmt` runs as a separate step because golangci-lint skips generated files. Generated code (`Code generated ... DO NOT EDIT`, from sqlc and oapi-codegen) is not linted.

Read the metrics carefully:

- `gocyclo` counts closures inside a function toward that function. A function literal assigned directly to a package variable is measured on its own; a literal wrapped in a call, such as `http.HandlerFunc(func ...)`, is not.
- revive's `max-control-nesting` counts `if`/`else`, `for`, `switch` and `select` cases. It does not count `for ... range`. `gocognit` is a backstop for nesting, so range nesting deeper than four levels is a review responsibility.
- `funlen` measures declared functions only, not function literals.

In tests, an unchecked `Close` error is allowed for routine cleanup. Check it when the test's correctness depends on the close, such as flushing a written fixture.

Exceptions are explicit and reviewed. Go has no per-function exceptions; refactor code that exceeds a threshold. A new exception must be an exact `exclusions.rules` entry in `backend/.golangci.yml`, with a rationale and an owner. `warn-unused` reports entries that no longer match. In tests and the test-only OIDC provider (`internal/testoidc`, `test/oidc-provider`), only the gosec rules that are inherent to fixtures are accepted. Each accepted production gosec finding is an exact entry; the [assurance case](assurance-case.md#static-analysis) lists them. In the frontend, inline ESLint configuration is disabled (`noInlineConfig`). Exceptions are exact-file overrides in `frontend/eslint.config.js`, with a rationale and an owner. Locale catalogs are JSON and are not linted.

## CI job map

The [required workflow](../../.github/workflows/required.yml) has one branch-protection aggregate check, `required`. It needs eight jobs to succeed: `backend`, `api`, `frontend`, `postgres`, `e2e`, `visual`, `deployment` and `security`. `security` runs only on pull requests; on a push to `main` it is skipped, and `required` accepts that skip for it alone. Most jobs install their tools through [`.github/actions/toolchain`](../../.github/actions/toolchain) (`mise install --locked`), so CI and local tasks use the same verified archives. The `required` job itself installs nothing; it only checks the results of the others.

| Job | Runs |
|---|---|
| `backend` | Locked-contract checksums; latest-release resolver, release-notes, release-source, release SBOM, CodeQL gate and E2E result retention policy tests; actionlint; gofmt; Ruff format check and shfmt check on `scripts/`; `ty check scripts`; `golangci-lint run ./...`; unit race tests; `go build ./...` |
| `api` | `npm ci`, `npm run check` |
| `frontend` | `npm ci`, `npm run check`; then root `npm ci --ignore-scripts` and a Prettier check over `frontend/` and `api/` (`api/**/*.{mjs,js,ts}`) |
| `postgres` | PostgreSQL service, `tendo` role bootstrap, race-enabled integration suite, sqlc drift check |
| `e2e` | Five matrix legs, one per [native suite group](#native-suite-invocations); fail-fast off. Each leg has its own PostgreSQL service and runs the production-build browser suite for its group |
| `visual` | Visual regression suite and README image check; never writes snapshots or images |
| `deployment` | Eight matrix entries, fail-fast off: `setup-smoke.sh`, `compose-startup-smoke.sh`, `oidc-smoke.sh`, `mcp-smoke.sh`, `proxy-smoke.sh`, `household-backup-smoke.sh`, `upgrade-smoke.sh` and `quickstart-smoke.sh`. The upgrade smoke upgrades from the newest published release |
| `security` | Pull requests only. Dependency review (`actions/dependency-review-action`, fails at moderate or higher in runtime, development or unknown scope). CodeQL gate (`scripts/codeql_pr_gate.py`): waits for the default-setup CodeQL run on the head commit, then fails on a new open alert that is error-level or has high or critical security severity. It runs no second analysis. A missing, failed or timed-out run fails it |
| `required` | Runs `if: always()`, needs every other job, and fails unless all of them succeed (`security` may be skipped on push) |

The native suite does not replace the deployment smokes. Its browser checks use a runner-built app, not the Compose stack or proxies.

Scope of the deployment smokes, briefly. The setup and proxy smokes run disposable Compose projects. Their Compose readiness waits have explicit deadlines, and their cleanup removes only the uniquely named project, its volume and a private temporary directory:

- `setup-smoke.sh`: first-owner setup, session and API flows against the production runtime, health contract, outage recovery, container hardening (UID, read-only root), no published PostgreSQL port and bounded shutdown.
- `compose-startup-smoke.sh`: database startup, roles, restarts, concurrent starts, refusal and recovery for bad credentials, a dirty or newer schema, an elevated `tendo` role and an admin `DATABASE_URL`. It refuses an incomplete TLS key pair without printing values.
- `oidc-smoke.sh`: OIDC link, login, replay, denial and unknown-identity handling against a test-only provider. This proves protocol behavior, not compatibility with a particular live provider.
- `mcp-smoke.sh`: MCP discovery, registration, consent, tokens, tools, household isolation and the kill switch, driven by a scripted public client (`scripts/mcp_smoke_driver.py`), not a real AI client.
- `proxy-smoke.sh`: Caddy, Nginx and Traefik with the checked-in configs and a temporary local CA. It checks mismatched TLS SNI and Host, malformed forwarded chains, schema-valid health responses, readiness recovery when PostgreSQL stops, and that no query secret reaches proxy logs. An upstream-TLS phase verifies the app certificate and refuses an untrusted one. A direct HTTPS client with forged forwarded headers gets 421. Set `PROXY=caddy`, `PROXY=nginx` or `PROXY=traefik` to run one.
- `household-backup-smoke.sh`: backup and restore into a fresh installation, with refusals for an existing target and a truncated archive.
- `upgrade-smoke.sh`: upgrades data from the newest published stable release to this checkout. The source is resolved by [`scripts/latest-release.py`](../../scripts/latest-release.py). Locally, `TENDO_UPGRADE_FROM=<version>` selects another release, v5.0.0 or newer ([upgrade source](release-qualification.md#upgrade-source)).
- `quickstart-smoke.sh`: runs the install commands from the installation guide in an empty directory.

The proxy and OIDC smokes also need the loopback addresses `127.0.0.2` and `127.0.0.3`. Linux has them by default; macOS does not.

### CI browser install

The `e2e` and `visual` jobs install browsers through [`.github/actions/playwright-browsers`](../../.github/actions/playwright-browsers). It runs `npx --no-install playwright install --with-deps <browsers>`.

- **Own bound.** The install runs under `timeout` with the action's `timeout-seconds` input (default 180) and a 30-second kill grace. A stalled mirror or CDN fails the step with an `::error::` line that gives the bound and the elapsed time. A root `apt-get` started through `sudo` can outlive the timeout, but the step and job still end.
- **apt archive cache.** apt keeps `.deb` files in `/var/cache/tendo-playwright-apt`. The cache key includes the job, browser set, OS release, architecture, Playwright version and ISO week. A stalled cache download gives up after one minute and leaves a cold install.
- **Integrity.** apt reuses a cached `.deb` whose name and size match the index without hashing it. Before the install, each restored `.deb` is kept only if its name matches the package, version and architecture, and its SHA-256 matches the signed index. Any other archive is discarded and downloaded again. The step logs `kept` and `discarded` counts.
- **Job timeout.** The `e2e` and `visual` jobs use `timeout-minutes: 26`. The browser suite step has `timeout-minutes: 15` for each leg. Each `e2e` leg installs only its own browsers.

## Native suite invocations

`scripts/e2e-native-runner.py` runs the required browser suite as five groups. The groups are listed by `python3 scripts/e2e-native-runner.py --root . --list-groups`. Each group is one CI leg with its own PostgreSQL database, app and OIDC processes, ports, credentials, fixtures and artifact directory.

| Group | Invocations, in order | Browsers |
|---|---|---|
| `items` | `onboarding`, `e2e-items` | Chromium |
| `layout` | `onboarding`, `e2e-layout` | Chromium |
| `identity-accounts` | `onboarding`, `e2e-identity-accounts` | Chromium |
| `identity-admin` | `onboarding`, `e2e-identity-admin` | Chromium |
| `browsers` | `onboarding`, `cross-browser-firefox`, `cross-browser-webkit`, `clock` (before midnight), `clock` (after midnight) | Chromium, Firefox, WebKit |

Run one group locally with `TENDO_E2E_GROUP=<group> bash scripts/e2e-smoke.sh`. Without it, the script runs every group in sequence, each on its own database, and stops at the first failing group.

Rules for the suite:

- Each invocation starts its own app and OIDC processes, so the in-memory per-client-IP limits start empty. Those limits are 10 admitted sign-in attempts and 5 new-account invitation acceptances per minute.
- Every new-account invitation acceptance waits out throttle refusals. Use the helpers `submitNewAccountInvite`, `createInvitedAccount` or `acceptInvitationAsNewAccount` rather than writing a new path.
- Each invocation has its own 600-second watchdog.
- Put a new spec in the group project whose subject it covers. `--check-groups` (run before every required suite) fails unless every spec file is selected by exactly one group project and the `e2e` matrix in `required.yml` names exactly these groups.
- Playwright runs with one worker. Specs in one invocation run in sequence. Some specs use the shared installation administrator, and `journey.spec.ts` rotates that administrator's password. Do not add parallelism without checking shared state.
- Specs that need a clean household create their own data through the API and use a dedicated runner-seeded household or account. Do not depend on another spec's leftovers.
- `TENDO_E2E_READ_DELAY_MS=<ms>` slows ordinary household API reads in the main browser context to find synchronization bugs. The default per-test timeout rises from 30 to 90 seconds in this mode. Required CI does not set it.

Open coverage gaps, which are known and not yet tested:

- No browser walk pages a list of 1000 or more members in the member view. The member view's paging is covered by unit tests.
- No browser test completes one item from two browsers at the same time. Concurrent completion is covered against real PostgreSQL in `backend/internal/item/postgres` (`concurrency_test.go` and the completion tests), not in the browser.

## Automated accessibility checks

- The axe scan (`frontend/e2e/a11y.ts`) uses the WCAG 2.2 AA-oriented tag set. Automated rules cover only part of WCAG, so a passing scan does not show that a page is accessible.
- Keyboard focus, zoom and reduced-motion behavior are asserted separately, not by the axe scan. `household-accessibility.spec.ts` covers them across household screens.
- Native page zoom (`native-zoom.spec.ts`) runs in Chromium only. The emulated zoom in `household-accessibility.spec.ts` also uses Chromium's DevTools protocol.
- The checks make no WCAG conformance claim. For the Orca harness and its limits, see [screen-reader audit](screen-reader-audit.md).

## Visual regression suite

`TENDO_VISUAL_MODE=1 mise exec -- bash scripts/e2e-smoke.sh` builds the production binary and runs two checks, each on its own fresh PostgreSQL database: the Chromium-only `visual` project, then the README image check below.

The `visual` project starts an app with a fixed server clock of `2026-05-14T08:00:00Z` and pins browser time to the same instant. Locale is `en-US` and time zone is `Europe/Prague`. Date fields must use the page language's order. Captures render the self-hosted Inter font from the production bundle. The comparison uses `maxDiffPixels: 0`. MCP stays enabled in this run.

Visual captures follow these rules:

- No capture masks a region. A value that varies per run, such as the reset link, is pinned in the field itself.
- A dialog has no transform and starts on a whole device pixel.
- Date fields list day, month and year in the page language's order. An empty field shows that language's placeholder: `dd.mm.rrrr` in Czech and `mm/dd/yyyy` in English.
- Fonts are pinned. The app uses its self-hosted Inter, and system font names resolve to the Liberation fonts through `frontend/e2e/visual/fonts/fonts.conf`, which the runner sets as `FONTCONFIG_FILE`.

The large-data captures (`frontend/e2e/visual/largeData.ts`) have a fixed budget. A change that breaks it fails the run:

- 1,000 added active items;
- fewer than 3,000 DOM elements on each captured screen;
- at most 8 initial API requests per screen;
- Home and All items, each at 390 px and 1440 px wide.

CI never updates snapshots. Missing or changed baselines fail the `visual` job.

### Refresh visual baselines

If your change alters a captured screen, the same pull request must refresh the baselines and review them:

With `TENDO_TEST_POSTGRES_ADMIN_URL` exported (see [setup](#set-up-the-dedicated-postgresql-test-service)):

```sh
TENDO_VISUAL_MODE=1 TENDO_VISUAL_UPDATE=1 mise exec -- bash scripts/e2e-smoke.sh
git status --short frontend/e2e/visual/visual.spec.ts-snapshots/
```

Only mismatching or missing PNGs are rewritten. Review each changed PNG at full resolution against its previous version, list each changed path in the pull request, and explain it. Revert any change you did not intend. `TENDO_VISUAL_UPDATE=1` is rejected when `CI` is set.

## README images

The README shows two committed captures of the populated Home screen: [`docs/images/v5-overview.png`](../images/v5-overview.png) (full page, 1280 px wide) and [`docs/images/v5-overview-phone.png`](../images/v5-overview-phone.png) (390×844). The `readme-screenshot` project compares both with Playwright `toHaveScreenshot` in the same run as the visual suite. The comparison uses decoded pixels and dimensions with `maxDiffPixels: 0`, so PNG metadata alone never fails it. A missing image, a capture failure, or a README that stops referencing the checked images fails the run. Actual and diff images go only under `frontend/test-results/`. CI never writes or commits an image.

Any intentional change to the captured Home screen (layout, copy, components, fonts or fixture) changes these images. The same pull request must regenerate and review them:

With `TENDO_TEST_POSTGRES_ADMIN_URL` exported (see [setup](#set-up-the-dedicated-postgresql-test-service)):

```sh
TENDO_VISUAL_MODE=1 TENDO_VISUAL_UPDATE=1 mise exec -- bash scripts/e2e-smoke.sh
git status --short docs/images/
```

Review each changed PNG at full resolution, confirm it shows the intended change and nothing else, check that the README alt text still describes it, and commit the images with the UI change. A changed image that is not committed fails the `visual` job.

## UX, design and screen-reader capture modes

These are opt-in production-build runs. Each uses the dedicated PostgreSQL service. They are excluded from the default browser suite and from required CI. `TENDO_UX_AUDIT_DIR`, `TENDO_SR_AUDIT_DIR`, `TENDO_DESIGN_CAPTURE_DIR` and `TENDO_VISUAL_MODE` are mutually exclusive, and `TENDO_E2E_GROUP` cannot be combined with any of them.

- **UX and scale capture:** `TENDO_UX_AUDIT_DIR=/tmp/tendo/ux-audit mise exec -- bash scripts/e2e-smoke.sh`. It captures Home at several item counts (up to 1200), in English and Czech, at 320 to 1440 px. It writes screenshots and `metrics.json` with request counts and bytes, render timing, DOM size, rows, overflow, small text and small targets. Timings are measurements of scripted Playwright actions on loopback, not human task durations. Review the output for secrets and completeness before sharing it.
- **Design capture:** `TENDO_DESIGN_CAPTURE_DIR=/tmp/tendo/design-capture mise exec -- bash scripts/e2e-smoke.sh`. It captures the app's states (`frontend/e2e/design-capture.spec.ts`) at 320 to 1920 px, in English and Czech, in light and dark. It writes one PNG per capture and `metrics.json`. It asserts that exactly 976 entries exist, so a partial run fails, and that runner credentials are absent from `metrics.json`. It refuses a target directory that holds anything other than earlier PNGs and `metrics.json`.
- **Orca screen-reader check:** `TENDO_SR_AUDIT_DIR=/tmp/tendo-orca-audit mise exec -- bash scripts/e2e-smoke.sh`. It needs Linux host packages and one Orca session per host user. It is also a release-qualification gate. Read [screen-reader audit](screen-reader-audit.md) before running it.

Keep these outputs out of the repository. Do not commit captures, `metrics.json` or runner logs. Attach curated evidence to the issue or pull request instead.

## CI E2E failure artifacts

When an `e2e` leg fails, it uploads `e2e-failure-<group>-<run-id>-<run-attempt>` for 14 days. The `<group>` is one of `items`, `layout`, `identity-accounts`, `identity-admin` or `browsers`. The artifact has two parts:

- **Sanitized public text:** `process.redacted.log`, sanitized JSON reports and sanitized `error-context.md` files. Redaction is best effort. It is not a guarantee that every credential is removed.
- **Encrypted diagnostics:** `diagnostics.tar.gpg` and `diagnostics.manifest.json`. The archive holds the Playwright HTML reports, traces and screenshots, JSON reports, `attention-clock.json`, the redacted log and an inner `MANIFEST.json` that lists each file's path, size and SHA-256. The raw `process.log` is never included. The archive is encrypted to the committed public certificate [`ci/e2e-artifact-recipient.asc`](../../ci/e2e-artifact-recipient.asc), with primary fingerprint `249E445F0DB60EC10F16136EA1E1C31A529EE4CA` and encryption subkey fingerprint `D21649734E51A26906BF8861929F3886A26BDE16`. The runner checks the primary fingerprint of that certificate in a fresh temporary GnuPG home before it encrypts. The public manifest records only the format version, the recipient fingerprint, the ciphertext SHA-256 and size, and the run identifiers.

Staging has these limits: 10,000 files, 256 MiB per file, 512 MiB in total, and 550 MiB of ciphertext. Exceeding one stages `ENCRYPTED_DIAGNOSTICS_FAILED` with `SIZE_LIMIT`.

Staging fails closed. If encryption fails, only a fixed-reason failure marker is staged, and plaintext is never used as a fallback. The `e2e` job uses no `secrets.*` values, and the private key never enters CI. Because the repository is public, the workflow uploads traces and screenshots only in encrypted form.

The `visual` job uploads `visual-failure-<run-id>-<run-attempt>` in the same way, for 14 days.

### Download and decrypt

Download the artifact with `gh run download <run-id> -n e2e-failure-<group>-<run-id>-<run-attempt>`. Older `gh` releases reject it with a path-traversal error. In that case, fetch the zip directly with `gh api repos/bigtcze/tendo/actions/artifacts/<artifact-id>/zip > e2e-failure.zip`, taking the id from `gh api repos/bigtcze/tendo/actions/runs/<run-id>/artifacts`.

Decrypt only in a private directory, with the GnuPG home of the private-key holder:

```sh
umask 077
mkdir diagnostics-private
sha256sum diagnostics.tar.gpg   # must match diagnostics.manifest.json
gpg --decrypt diagnostics.tar.gpg | tar -x -C diagnostics-private
python3 -c 'import hashlib, json, pathlib, sys; root = pathlib.Path(sys.argv[1]); bad = [e["path"] for e in json.loads((root / "MANIFEST.json").read_text()) if hashlib.sha256((root / e["path"]).read_bytes()).hexdigest() != e["sha256"]]; print(bad or "all hashes match"); sys.exit(bool(bad))' diagnostics-private
```

Expected result: the checksum matches the manifest and the last line prints `all hashes match`. From `frontend/`, open a trace with `npx playwright show-trace <trace.zip>` and a report with `npx playwright show-report <html-report-dir>`. Never upload decrypted content to a public trace viewer or to an issue. Delete the private directory after use.

Key lifecycle: one active recipient. To rotate, replace the certificate and the fingerprint constant in a pull request, then prove decryption with an intentionally failing run. Keep old private keys until the artifacts encrypted to them expire. A lost private key makes existing ciphertext unrecoverable, so record the gap and rotate. After a compromise, rotate and delete the affected artifacts. Ciphertext that someone has already downloaded cannot be retracted.

## Debug a local failure

A local native run writes to `frontend/test-results/native-<group-or-opt-in>-<uuid>/`:

- `process.log`: the unredacted log of the run. It can contain secrets. Do not share it. CI never uploads it; only the sanitized copy is uploaded.
- `artifacts/`: Playwright traces, screenshots and error context for each failing test.
- `html-report-<invocation>/` and `report-<invocation>.json`: the Playwright HTML and JSON reports for each invocation.
- `attention-clock.json`: the state the midnight-boundary test carries between its before and after phases.

Open a trace or report from `frontend/` as shown above. To reproduce, re-run the group that failed: `TENDO_E2E_GROUP=<group> bash scripts/e2e-smoke.sh`.

A finished run writes a `.tendo-e2e-complete` marker into its directory once its processes have stopped. After each run, the runner deletes only `native-*` directories that have this marker and are more than 24 hours old. It keeps everything else: recent runs, runs still in progress, runs that were killed, directories from older runners without a marker, and `e2e-bin/`. Remove unmarked directories by hand, and only when no run is active. A cancelled run skips the cleanup.

Other failure points:

- A failed `mise run verify` stage prints its name after `==>`. Re-run that stage's command alone.
- A `--check-groups` failure means a spec file is not in exactly one group project, or a group name does not match `required.yml`.
- `no completed CodeQL default-setup run` in the `security` job means GitHub produced no analysis for the pull request head. Some heads have had none, for an unknown reason. Pushing a new commit should start a new analysis (not yet tried for this case).
- A `TENDO_TEST_POSTGRES_ADMIN_URL` error means the variable is unset or does not point to the dedicated test service. Check the URL shape in the setup section; do not print the value.

## Related guides

- [Runtime development](runtime.md): the Compose stack, health checks and the Go checks.
- [Frontend development](frontend.md): the frontend build, tests and localization.
- [Release qualification](release-qualification.md): the checks that run before a release.
- [Screen-reader audit](screen-reader-audit.md): the Orca harness and its limits.
