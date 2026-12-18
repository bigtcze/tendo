# OpenSSF criteria inventory

This is Tendo's own assessment against the [OpenSSF Best Practices](https://www.bestpractices.dev/en/criteria) passing and silver criteria and [OpenSSF Security Baseline](https://baseline.openssf.org/) level 1. It records where the project stands and the evidence behind each answer. It is not a certification. At the time of this assessment, Tendo was not registered on bestpractices.dev and held no Best Practices badge. Nothing here claims compliance.

- **Assessed:** 2026-12-01, `main` at `d714c5d6`. The criteria texts come from the upstream Best Practices `criteria/criteria.yml` as fetched on 2026-12-01 (SHA-256 `ca39078e…90b1b9`) and the Baseline release of 2026-08-28.
- **How:** reading the repository and its CI, reading repository settings and alerts through the GitHub API, and running scanners on the released `v4.0.0` image and binaries (`govulncheck` 1.10.0, Trivy 0.69.3, gitleaks 8.30.0).
- **Requirement levels:** MUST, SHOULD and SUGGESTED as upstream defines them. N/A means the criterion does not apply, and the reason is given.

## Scorecard

[OpenSSF Scorecard results for Tendo](https://scorecard.dev/viewer/?uri=github.com/bigtcze/tendo) are automated checks of the public repository, not a Best Practices badge or a Security Baseline assessment. The [Scorecard workflow](../../.github/workflows/scorecard.yml) publishes with GitHub OIDC on pushes to `main`, weekly, and when branch protection changes. It uses no personal access token, so Scorecard may not see classic branch-protection settings. The scan does not replace required CI or change branch protection.

To confirm a run published, check its job summary and look up the score, scan date and commit in the [public results API](https://api.scorecard.dev/projects/github.com/bigtcze/tendo). A successful scan alone does not establish publication.

**Pinned-Dependencies:** every third-party GitHub Action is pinned to a full commit SHA, and every external build, test and CI image to its index digest, with the version kept in the tag or a comment for Renovate ([immutable pins](dependencies.md#immutable-pins)). The score changes only after Scorecard rescans `main`; this repository does not record a score here. `compose.yaml` and the project's own image are tag-only by design.

**`downloadThenRun` finding on `scripts/setup-smoke.sh`:** this is a false positive. The smoke test runs `curl -fsS … "$origin/api/v1/auth/setup"` and pipes that response, a JSON body from the Tendo instance under test, into a fixed `python3 -c` assertion. Nothing downloaded is executed, and the piped data is never run as code. The script is not rewritten for the finding.

## Reading the inventory

Status values:

| Status | Meaning |
|---|---|
| Met | Met today, with evidence in the repository or its settings. |
| Partly met | Some of the requirement holds; the gap is stated. |
| Not met | Not met; the reason is stated. "Fixed on `main`" means the repository holds the fix, but no release carries it yet, so the criterion stays unmet until the next release. |
| Unverifiable | Depends on facts the project cannot show from the repository, such as account settings. |
| Owner attestation | A statement about a person's knowledge or intent that only the maintainer can make. |
| N/A | Does not apply, with the reason. |

## Summary

Most criteria are met. The table lists every criterion that is not fully met, whether the gap needs the maintainer, an outside service, the next release, or a product change:

| Gap | Criteria | Kind |
|---|---|---|
| Project not registered on bestpractices.dev; no badge | `achieve_passing` (MUST, not met) | External, maintainer only |
| Two-factor authentication on the account that owns the repository cannot be read through the API | Baseline OSPS-AC-01.01 | Unverifiable |
| No published release signs its source yet; release tags are not signed | `signed_releases` (MUST, not met; fixed on `main`), `version_tags_signed` (SUGGESTED, not met) | Next release; tag signing is the maintainer's choice |
| `v4.0.0` image carries operating-system package CVEs older than 60 days | `vulnerabilities_fixed_60_days` (MUST, not met; fixed on `main`) | Next release |
| Earlier release notes did not name fixed CVEs | `release_notes_vulns` (MUST, not met for v2.0.0) | Process fixed for the next release |
| No DCO or CLA | `dco` (SHOULD) | Not adopted |
| Database passwords and the setup code cannot come from separate secret files, and changing a database password after first start is not documented | `crypto_credential_agility` (MUST, partly met; separate files and the rotation procedure fixed on `main`) | Next release |
| RSA identity-provider signing keys below 2048 bits are refused on `main`; released versions up to `v5.0.0` accept RSA keys from 1024 bits | `crypto_keylength` (MUST, partly met; fixed on `main`) | Next release |
| Plain HTTP by default on loopback; PostgreSQL on the private Compose network without TLS; the proxy-to-app hop is plain HTTP unless the operator enables `deploy/compose.tls.yaml` | `crypto_used_network` (SHOULD, partly met) | Design choice for local installations; the opt-in HTTPS hop is documented in [configuration](../admin/configuration.md#serve-https-between-the-proxy-and-tendo-optional) |
| Knowledge of secure design and common errors, and whether any vulnerability report arrived by email | `know_secure_design`, `know_common_errors` (MUST, owner attestation), `vulnerability_report_response` (MUST, N/A pending owner attestation) | Maintainer statement |
| Token digests fixed to SHA-256 on released versions up to `v5.1.1`; the operator-selectable `TENDO_TOKEN_DIGEST` (`sha256` or `sha3-256`) is fixed on `main` | `crypto_algorithm_agility` (SHOULD, partly met; fixed on `main`) | Next release |
| A personal-account repository has one collaborator permission level | Baseline OSPS-AC-02.01 (partly met) | GitHub account type |

[Maintainer-only steps](#maintainer-only-steps) lists what the maintainer would do to close the external gaps. None of them is required by the project.

## Best Practices: passing

### Basics

| Criterion | Level | Status | Evidence |
|---|---|---|---|
| `description_good` | MUST | Met | [README](../../README.md) opening and "What Tendo does" |
| `interact` | MUST | Met | [README](../../README.md#documentation): install, issues, security policy, contributing |
| `contribution` | MUST | Met | [CONTRIBUTING](../../CONTRIBUTING.md) |
| `contribution_requirements` | SHOULD | Met | [Requirements for an acceptable contribution](../../CONTRIBUTING.md#requirements-for-an-acceptable-contribution) |
| `floss_license` | MUST | Met | [Apache License 2.0](../../LICENSE) |
| `floss_license_osi` | SUGGESTED | Met | Apache-2.0 is OSI-approved |
| `license_location` | MUST | Met | [`LICENSE`](../../LICENSE) in the repository root |
| `documentation_basics` | MUST | Met | [docs/user](../user/), [docs/admin](../admin/) |
| `documentation_interface` | MUST | Met | [`api/openapi.yaml`](../../api/openapi.yaml), [API conventions](api.md), [configuration reference](../admin/configuration.md) (settings, MCP tools), CLI commands in [troubleshooting](../admin/troubleshooting.md) |
| `sites_https` | MUST | Met | Repository, releases and `ghcr.io` are served only over HTTPS |
| `discussion` | MUST | Met | Public, searchable [GitHub issues](https://github.com/bigtcze/tendo/issues) and pull requests |
| `english` | SHOULD | Met | All documentation is in English; reports are accepted in English |
| `maintained` | MUST | Met | Continuous commits and five releases from v1.0.0 to v4.0.0 (2026-10-16 to 2026-11-11) |

### Change control

| Criterion | Level | Status | Evidence |
|---|---|---|---|
| `repo_public` | MUST | Met | <https://github.com/bigtcze/tendo> |
| `repo_track` | MUST | Met | Git history with author and date |
| `repo_interim` | MUST | Met | Every merged pull request is on `main` between releases |
| `repo_distributed` | SUGGESTED | Met | Git |
| `version_unique` | MUST | Met | `vX.Y.Z` tags; the [release workflow](../../.github/workflows/release.yml) refuses an existing release or a lower version |
| `version_semver` | SUGGESTED | Met | [Release process](release.md#cut-a-release) |
| `version_tags` | SUGGESTED | Met | Annotated tags v1.0.0 to v4.0.0 |
| `release_notes` | MUST | Met | Each release's notes are the message of its annotated tag and are published verbatim as the GitHub release body; the release workflow refuses a tag without meaningful notes. Past notes are the [GitHub Releases](https://github.com/bigtcze/tendo/releases) and their annotated tags. |
| `release_notes_vulns` | MUST | Not met for past releases | v2.0.0 moved the Go toolchain from 1.27.2 to 1.27.3, which fixed GO-2026-6809 (CVE-2026-111943, public 2026-10-21), but its notes do not name it. From now on, the [release process](release.md#cut-a-release) requires a **Security** section that lists every fixed CVE in what the release ships. |

### Reporting

| Criterion | Level | Status | Evidence |
|---|---|---|---|
| `report_process` | MUST | Met | [Report a problem](../../CONTRIBUTING.md#report-a-problem-or-suggest-a-change) |
| `report_tracker` | SHOULD | Met | GitHub issues |
| `report_responses` | MUST | Met (no outside reports) | All issues so far were opened by the maintainer or Renovate; there were no reports from others to answer |
| `enhancement_responses` | SHOULD | Met (no outside requests) | As above |
| `report_archive` | MUST | Met | GitHub issues and pull requests are public and kept |
| `vulnerability_report_process` | MUST | Met | [Security policy](../../.github/SECURITY.md) |
| `vulnerability_report_private` | MUST | Met | Email and GitHub private vulnerability reporting (enabled) |
| `vulnerability_report_response` | MUST | N/A (owner attestation for email) | No vulnerability reports in the last 6 months through GitHub (no advisories or private reports). Whether any arrived by email can only be confirmed by the maintainer. |

### Quality

| Criterion | Level | Status | Evidence |
|---|---|---|---|
| `build` | MUST | Met | `Dockerfile`; `go build`; `npm run build` |
| `build_common_tools` | SUGGESTED | Met | Go, npm, Docker |
| `build_floss_tools` | SHOULD | Met | All build tools are FLOSS |
| `test` | MUST | Met | [Development and tests](testing.md) |
| `test_invocation` | SHOULD | Met | `go test ./...`, `npm test`; complete gate `mise run verify` |
| `test_most` | SUGGESTED | Met | Go 88.9% and TypeScript 92.96% statement coverage measured 2026-12-17 on `v5.1.1`, plus E2E and smokes ([test coverage](testing.md#test-coverage)) |
| `test_continuous_integration` | SUGGESTED | Met | [`required.yml`](../../.github/workflows/required.yml) on every pull request and push to `main` |
| `test_policy` | MUST | Met | [CONTRIBUTING](../../CONTRIBUTING.md#requirements-for-an-acceptable-contribution) item 2; [TESTING](../../.agents/TEST_STRATEGY.md) |
| `tests_are_added` | MUST | Met | Major features add tests: test files grew from 143 at v3.0.0 to 180 at v4.0.0 and 336 on `main`, including 76 MCP test files (68 Go, 8 frontend) for the 5.0 MCP feature; the bug-fix ratio is under `regression_tests_added50` |
| `tests_documented_added` | SUGGESTED | Met | CONTRIBUTING item 2 |
| `warnings` | MUST | Met | `go vet` (all analyzers), staticcheck, gosec, ESLint, `tsc --strict` |
| `warnings_fixed` | MUST | Met | Each tool fails the build; there are no open findings |
| `warnings_strict` | SUGGESTED | Met | ESLint `--max-warnings=0`; every `go vet` analyzer except two style-only ones |

### Security

| Criterion | Level | Status | Evidence |
|---|---|---|---|
| `know_secure_design` | MUST | Owner attestation | Applied design principles are argued in the [assurance case](assurance-case.md#secure-design-principles) |
| `know_common_errors` | MUST | Owner attestation | [Common implementation weaknesses](assurance-case.md#common-implementation-weaknesses) |
| `crypto_published` | MUST | Met | Argon2id, SHA-256 (and SHA3-256 when selected with `TENDO_TOKEN_DIGEST`), TLS, OAuth 2.0 with PKCE S256, OpenID Connect |
| `crypto_call` | SHOULD | Met | Go standard library, `golang.org/x/crypto/argon2`, `go-oidc`; no own primitives |
| `crypto_floss` | MUST | Met | All FLOSS |
| `crypto_keylength` | MUST | Partly met (fixed on `main`) | Tendo's own secrets are 256-bit random tokens with 16-byte password salts. ID-token signatures use the identity provider's keys, and RSA keys (RS and PS algorithms) below 2048 bits are refused: they are dropped from every JWKS response before the key set can cache them, so tokens signed with them fail verification. ES256/384/512 and EdDSA keys are not size-checked here, because go-jose only admits the standard curves. The rule is enforced in code with no configuration switch ([OIDC](../admin/oidc.md#pocket-id-setup)). Released versions up to `v5.0.0` set no minimum, so the criterion is fully met from the next release |
| `crypto_working` | MUST | Met | No broken algorithms in production code; ID tokens accept only asymmetric algorithms (RS, PS and ES at 256/384/512, and EdDSA), never HS or `none` |
| `crypto_weaknesses` | SHOULD | Met | No MD5, SHA-1, DES or RC4 in production code |
| `crypto_pfs` | SHOULD | Met | Outbound TLS uses Go's defaults, which are ECDHE-only for TLS 1.2 since Go 1.22 (RSA key exchange is removed from the default list) plus TLS 1.3; `tlsrsakex` was removed in Go 1.27. The opt-in app listener (`deploy/compose.tls.yaml`) sets no cipher suites and uses the same defaults. Inbound TLS ends at the operator's reverse proxy by default; the documented Caddy, Nginx and Traefik setups use their forward-secret defaults |
| `crypto_password_storage` | MUST | Met | Argon2id, 64 MiB, 3 iterations, per-hash salt ([assurance case](assurance-case.md#local-passwords-and-rate-limits)) |
| `crypto_random` | MUST | Met | `crypto/rand` for every token |
| `delivery_mitm` | MUST | Met | HTTPS from GitHub releases and `ghcr.io`. `compose.yaml` pulls by tag; users can pin the image by digest and, since v5.0.0, verify its attestation |
| `delivery_unsigned` | MUST | Met | No hash is fetched over HTTP; signatures are checked with `gh attestation verify` ([check that a release is genuine](../admin/update.md#check-that-a-release-is-genuine)) |
| `vulnerabilities_fixed_60_days` | MUST | Not met (fixed on `main`) | See [Vulnerabilities in the latest release](#vulnerabilities-in-the-latest-release) |
| `vulnerabilities_critical_fixed` | SHOULD | Met | No critical vulnerability is known in Tendo or what it ships |
| `no_leaked_credentials` | MUST | Met | Secret scanning with push protection: 0 alerts. A gitleaks scan of the full history found 10 matches, all test fixtures (idempotency keys and test-runner placeholders in `frontend/e2e/journey.spec.ts`, `scripts/test_e2e_native_runner.py` and a placeholder in `docs/development/testing.md`) |

### Analysis

| Criterion | Level | Status | Evidence |
|---|---|---|---|
| `static_analysis` | MUST | Met | golangci-lint with staticcheck and gosec; ESLint; actionlint with ShellCheck ([static analysis](assurance-case.md#static-analysis)) |
| `static_analysis_common_vulnerabilities` | SUGGESTED | Met | gosec |
| `static_analysis_fixed` | MUST | Met | Findings fail the build; accepted exceptions are listed with reasons |
| `static_analysis_often` | SUGGESTED | Met | Every pull request and every push to `main` |
| `dynamic_analysis` | SUGGESTED | Met | Go race detector on every unit test run; fuzz targets `FuzzCanonicalEmail` and `FuzzNextCycle`, whose seed corpus runs as unit tests (no continuous fuzzing); Playwright E2E with axe accessibility checks; deployment smokes against real proxies |
| `dynamic_analysis_unsafe` | SUGGESTED | N/A | Go built with `CGO_ENABLED=0`, and TypeScript: no memory-unsafe language. Tendo's own code does not import `unsafe`; some dependencies do (`golang.org/x/sys`, `segmentio/encoding` through the MCP SDK) |
| `dynamic_analysis_enable_assertions` | SUGGESTED | Met | The race detector, and tests that assert stored state |
| `dynamic_analysis_fixed` | MUST | Met | No open findings |

## Best Practices: silver

| Criterion | Level | Status | Evidence |
|---|---|---|---|
| `achieve_passing` | MUST | Not met | Not registered on bestpractices.dev (maintainer only) |
| `contribution_requirements` | MUST | Met | [CONTRIBUTING](../../CONTRIBUTING.md#requirements-for-an-acceptable-contribution) |
| `dco` | SHOULD | Not met | No DCO or CLA. [CONTRIBUTING](../../CONTRIBUTING.md#license-of-contributions) relies on Apache-2.0 section 5 and asks contributors to submit only work they may contribute; there are no outside contributors so far |
| `governance` | MUST | Met | [GOVERNANCE](../../GOVERNANCE.md#how-decisions-are-made) |
| `code_of_conduct` | MUST | Met | [CODE_OF_CONDUCT](../../CODE_OF_CONDUCT.md) (Contributor Covenant) |
| `roles_responsibilities` | MUST | Met | [Roles and who holds them](../../GOVERNANCE.md#roles-and-who-holds-them) |
| `access_continuity` | MUST | Met | [Continuity](../../GOVERNANCE.md#continuity): @archaoncze has repository write access (GitHub API, 2026-12-17) and package access (lead maintainer confirmation). The lead maintainer confirmed on 2026-12-17 that both maintainers can independently maintain the project and publish releases. The documented handover delegates the necessary authority; owner-only settings remain with the personal account. |
| `bus_factor` | SHOULD | Met | Bus factor of at least 2, based on the lead maintainer confirmation on 2026-12-17: @archaoncze understands the product direction and founding principles, and can independently maintain and release the project. See [governance](../../GOVERNANCE.md#continuity). |
| `documentation_roadmap` | MUST | Met | [Future work](../../GOVERNANCE.md#future-work) and [GitHub issues](https://github.com/bigtcze/tendo/issues) |
| `documentation_architecture` | MUST | Met | [ARCHITECTURE](../../.agents/ARCHITECTURE.md), [ADRs](../adr/), [runtime](runtime.md) |
| `documentation_security` | MUST | Met | [Security requirements](../../.agents/SECURITY.md), [assurance case](assurance-case.md), [security policy scope](../../.github/SECURITY.md#scope) |
| `documentation_quick_start` | MUST | Met | [README quick start](../../README.md#quick-start), checked by `scripts/quickstart-smoke.sh` in required CI |
| `documentation_current` | MUST | Met | Behavior changes must update their guide ([release rules](release.md#compatibility-rules-for-every-change)); install, backup and signature commands are run by CI smokes; no known documentation defect is open |
| `documentation_achievements` | MUST | Met (no achievements yet) | There is nothing to link yet. Once a badge is granted, the README must link to it within 48 hours (maintainer step) |
| `accessibility_best_practices` | SHOULD | Met | WCAG 2.2 AA target ([UX](../../.agents/UX.md)); axe in E2E; Orca screen-reader check in [release qualification](release-qualification.md) |
| `internationalization` | SHOULD | Met | English and Czech interface (`frontend/src/i18n/`) |
| `sites_password_security` | MUST | N/A | Project sites are on GitHub; the project stores no passwords for its sites |
| `maintenance_or_update` | MUST | Met | [Supported versions](../../.github/SECURITY.md#supported-versions) and an upgrade path from every major version ([update](../admin/update.md)); required CI (`upgrade-smoke`) tests the upgrade from the newest release (v4.0.0) to every change, and release qualification tests upgrades from every published release (v1.0.0 to v4.0.0) before a release publishes |
| `report_tracker` | MUST | Met | GitHub issues |
| `vulnerability_report_credit` | MUST | N/A | No vulnerability reports resolved in the last 12 months; the policy promises credit ([security policy](../../.github/SECURITY.md#what-happens-after-you-report)) |
| `vulnerability_response_process` | MUST | Met | [What happens after you report](../../.github/SECURITY.md#what-happens-after-you-report) |
| `coding_standards` | MUST | Met | [CONTRIBUTING](../../CONTRIBUTING.md#requirements-for-an-acceptable-contribution) item 3 |
| `coding_standards_enforced` | MUST | Met | `gofmt`, golangci-lint, ESLint and `tsc` in required CI |
| `build_standard_variables` | MUST | N/A | No native C or C++ build; Go builds with `CGO_ENABLED=0` |
| `build_preserve_debug` | SHOULD | Met | The root `Dockerfile` takes `KEEP_DEBUG_SYMBOLS`. Checked 2026-12-18 with `linux/amd64`: `KEEP_DEBUG_SYMBOLS=true` gives a non-stripped `/tendo` with `.symtab` and `.debug_info` (27 section headers); the default build has no symbol or debug sections (17 section headers) and is byte-identical to a build of the previous `Dockerfile` (SHA-256 `abef9da5…fb184a`). Any other value fails the build. The debug image is for local diagnostics only and is never published ([build an image with debug symbols](runtime.md#build-an-image-with-debug-symbols)) |
| `build_non_recursive` | MUST | Met | One Go module and one frontend build, each built by its own tool |
| `build_repeatable` | MUST | Met | Rebuilding `v4.0.0` from its tag (`linux/amd64`) gave a binary byte-identical to the one in the published image (SHA-256 `a47efdb4…1e583602`); the build uses `-trimpath` and pinned toolchains |
| `installation_common` | MUST | Met | Container image plus Docker Compose; [install](../admin/install.md) and [remove](../admin/install.md#remove-tendo) |
| `installation_standard_variables` | MUST | N/A | Installed as a container; nothing is written to host paths |
| `installation_development_quick` | MUST | Met | mise with checksum-verified pins and native tasks ([development and tests](testing.md)) |
| `external_dependencies` | MUST | Met | `backend/go.mod`, `frontend/package.json`, `api/package.json` and their lock files; toolchains in `mise.toml` and `mise.lock` |
| `dependency_monitoring` | MUST | Met | Dependabot alerts (0 open), Renovate, `npm audit` in the gate, gosec; scanner runs recorded below |
| `updateable_reused_components` | MUST | Met | Everything comes through Go modules, npm and pinned images, with no vendored copies |
| `interfaces_current` | SHOULD | Met | staticcheck reports deprecated APIs; Renovate keeps dependencies current |
| `automated_integration_testing` | MUST | Met | `required.yml` runs unit, PostgreSQL, E2E, visual and deployment tests on every pull request and push to `main` |
| `regression_tests_added50` | MUST | Met | 58 of 61 bug fixes in the last six months (95%) included test changes |
| `test_statement_coverage80` | MUST | Met | Go 88.9% across 30 production packages and TypeScript 92.96% (8,215/8,837 statements), measured 2026-12-17 on `v5.1.1`; both diagnostics exited 0; no CI quota ([test coverage](testing.md#test-coverage)) |
| `test_policy_mandated` | MUST | Met | [TESTING](../../.agents/TEST_STRATEGY.md); CONTRIBUTING item 2 |
| `tests_documented_added` | MUST | Met | CONTRIBUTING item 2 |
| `warnings_strict` | MUST | Met | See `warnings_strict` above |
| `implement_secure_design` | MUST | Met | [Secure design principles](assurance-case.md#secure-design-principles) |
| `crypto_weaknesses` | MUST | Met | See passing `crypto_weaknesses` |
| `crypto_algorithm_agility` | SHOULD | Partly met (fixed on `main`) | Password hashes are self-describing PHC strings, so parameters or the algorithm can change without breaking old hashes; ID tokens accept several RS, PS, ES and EdDSA algorithms. Released versions up to `v5.1.1` fix token digests to SHA-256. On `main`, the operator selects the token digest with `TENDO_TOKEN_DIGEST` (`sha256`, the default, or `sha3-256`). While a switch is in effect, old-algorithm credentials do not work. Rows not removed by a password change, reset, app disconnect or expiry can revive on a switch back or rollback; sign-out and RFC 7009 revocation with old credentials do not remove them. See [configuration](../admin/configuration.md#switch-the-token-digest-algorithm). Protocol-defined algorithms such as PKCE S256 and SCRAM-SHA-256 are not configurable |
| `crypto_credential_agility` | MUST | Partly met (separate files and the rotation procedure fixed on `main`) | All secrets live outside `compose.yaml`, the image and the database, and are replaced without recompiling. The database passwords and the setup code can come from separate mounted files through the opt-in overlay `deploy/compose.secrets.yaml` (`TENDO_SECRETS_DIR`); the OIDC client secret can also come from its own file (`TENDO_OIDC_CLIENT_SECRET_FILE`). Rotating a database password is a documented procedure that keeps the data and the roles' privileges ([rotate database passwords](../admin/configuration.md#rotate-database-passwords)). Released versions have no separate-file option and no documented rotation until the next release |
| `crypto_used_network` | SHOULD | Partly met | HTTPS is required for MCP on any non-loopback origin, and for the OIDC issuer whenever `TENDO_PUBLIC_URL` is HTTPS; a plain-HTTP public URL also allows a plain-HTTP issuer. The app serves plain HTTP, by default only on `127.0.0.1`, and HTTPS comes from the operator's reverse proxy. The opt-in `deploy/compose.tls.yaml` makes the app serve HTTPS to the proxy on the same port, with the proxy verifying the app certificate; the proxy-to-app hop is then encrypted, while client-facing TLS still ends at the proxy. PostgreSQL is reached with `sslmode=disable`, only on the private Compose network |
| `crypto_tls12` | SHOULD | Met | Go's TLS client (minimum TLS 1.2) for OIDC; the opt-in app listener and its healthcheck also set a TLS 1.2 minimum; otherwise inbound TLS is the reverse proxy's |
| `crypto_certificate_verification` | MUST | Met | Default Go certificate verification; no `InsecureSkipVerify` in production code; proxy smoke checks real TLS to the identity provider and, in its upstream-TLS phase, that each proxy refuses an app certificate from an untrusted CA |
| `crypto_verification_private` | MUST | Met | The only outbound TLS is to the identity provider, and certificates are verified before any request is sent |
| `signed_releases` | MUST | Not met (fixed on `main`) | Keyless Sigstore build provenance for the image, `compose.yaml`, `example.env` and the source archive `tendo-vX.Y.Z-source.tar.gz` (built from the tag, pinned to its commit), verified before publishing; no long-lived private key exists ([release signing](assurance-case.md#release-signing), [check that a release is genuine](../admin/update.md#check-that-a-release-is-genuine)). v1.0.0 to v4.0.0 carry no signatures. v5.0.0 and v5.1.1 sign the image, `compose.yaml` and `example.env`, but their source is identified only by unsigned tags. The next release is the first with a signed source archive; GitHub's automatic source archives are not signed |
| `version_tags_signed` | SUGGESTED | Not met | Tags are annotated but unsigned |
| `input_validation` | MUST | Met | [Input validation with allowlists](assurance-case.md#secure-design-principles) |
| `hardening` | SHOULD | Met | CSP, `X-Frame-Options`, `nosniff`, timeouts and size limits ([HTTP hardening](assurance-case.md#http-hardening)); read-only, non-root container, on distroless static from the next release (`v4.0.0` runs on `base-debian13`) ([container](assurance-case.md#container)) |
| `assurance_case` | MUST | Met | [Assurance case](assurance-case.md): threat model, trust boundaries, secure design principles, common weaknesses |
| `static_analysis_common_vulnerabilities` | MUST | Met | gosec in required CI |
| `dynamic_analysis_unsafe` | MUST | N/A | No memory-unsafe language |

### Vulnerabilities in the latest release

`v4.0.0` (2026-11-11) was scanned on 2026-12-01:

- **Operating-system packages:** Trivy found 45 findings in the `base-debian13` runtime image (libc6, libssl3t64, libzstd1, zlib1g; 4 high, 24 medium). Some medium and high findings with a Debian fix have been public for more than 60 days, for example CVE-2026-85091 in zlib1g (2026-09-03). The Tendo binary is static and loads none of these libraries, but they ship in the image. [#607](https://github.com/bigtcze/tendo/pull/607) moved the image to `static-debian13`, which has no C library or OpenSSL; a build of `main` shows 0 operating-system findings.
- **Go standard library:** GO-2026-6859 (CVE-2026-97054, `net/http`, public 2026-11-11) is fixed on `main` by Go 1.27.4. It is less than 60 days old.
- **Go modules:** GO-2026-5932 marks the whole `golang.org/x/crypto/openpgp` package as unmaintained. Tendo does not link that package (`go list -deps ./cmd/tendo`), and `govulncheck` reports no call path. The module update is pending in the Renovate Dependency Dashboard.
- **npm:** 0 open Dependabot alerts. The one past alert (zod, CVE-2023-54404) was in a development dependency and was fixed on 2026-10-24.

`main` cannot ship as a 4.x patch release because it already holds the 5.0 changes. The fixes reach self-hosters with the next release.

## Security Baseline level 1

| Control | Status | Evidence |
|---|---|---|
| OSPS-AC-01.01 MFA for sensitive repository actions | Unverifiable | The API token used for this assessment cannot read the two-factor status of the owner account `bigtcze`, and a personal-account repository cannot enforce two-factor authentication on collaborators. Both `bigtcze` and `archaoncze` have repository access; their MFA status has not been verified |
| OSPS-AC-02.01 Least privilege for new collaborators | Partly met | Collaborators join only by a manual invitation from the owner. A personal-account repository has one collaborator level (read and write), so a lower default is not available |
| OSPS-AC-03.01 No direct commits to the primary branch | Met | `main` protection: pull request required, `required` status check, enforced for administrators |
| OSPS-AC-03.02 Primary branch deletion | Met | Deletion and force pushes are disabled for `main` |
| OSPS-BR-01.01 Sanitize untrusted CI metadata | Met | No workflow puts pull-request titles, branch names or other untrusted event fields into a script; the release tag name reaches scripts only through `GITHUB_REF_NAME` after a `v[0-9]+.[0-9]+.[0-9]+` tag filter. actionlint checks for script injection on every pull request |
| OSPS-BR-01.03 Untrusted code gets no privileged credentials | Met | Pull requests run under `pull_request` (not `pull_request_target`) with `contents: read`; the repository has 0 Actions secrets; first-time contributors need approval to run workflows; signing permissions exist only in the tag-triggered release jobs |
| OSPS-BR-03.01 Encrypted official channels | Met | GitHub repository, issues and releases over HTTPS |
| OSPS-BR-03.02 Authenticated distribution channels | Met | `ghcr.io` and GitHub releases over HTTPS; image and release files signed since v5.0.0, source archive from the next release on |
| OSPS-BR-07.01 No unencrypted secrets in version control | Met | `.env` is ignored by Git; secret scanning and push protection are on with 0 alerts; gitleaks over the full history found only test fixtures |
| OSPS-DO-01.01 User guides | Met | [docs/user](../user/), [docs/admin](../admin/) |
| OSPS-DO-02.01 Defect reporting guide | Met | [Report a problem](../../CONTRIBUTING.md#report-a-problem-or-suggest-a-change) |
| OSPS-GV-02.01 Public discussion | Met | GitHub issues and pull requests |
| OSPS-GV-03.01 Contribution process | Met | [CONTRIBUTING](../../CONTRIBUTING.md) |
| OSPS-LE-02.01 Source license is OSI or FSF approved | Met | Apache-2.0 |
| OSPS-LE-02.02 Release license is OSI or FSF approved | Met | Apache-2.0; image label `org.opencontainers.image.licenses=Apache-2.0` |
| OSPS-LE-03.01 License file in the repository | Met | [`LICENSE`](../../LICENSE) |
| OSPS-LE-03.02 License with released assets | Met | `LICENSE` is in the released source of every tag |
| OSPS-QA-01.01 Public repository at a static URL | Met | <https://github.com/bigtcze/tendo> |
| OSPS-QA-01.02 Public change history | Met | Git history; pull requests |
| OSPS-QA-02.01 Dependency list | Met | `go.mod`, `package.json` and lock files |
| OSPS-QA-04.01 List of codebases | N/A | One repository |
| OSPS-QA-05.01 No generated executables | Met | No tracked executables or archives; the built frontend is ignored by Git |
| OSPS-QA-05.02 No unreviewable binaries | Met | The tracked binary files are not code: PNG screenshots and visual baselines, `favicon.ico`, and 12 Liberation TTF fonts for visual tests, which are byte-identical to Debian `fonts-liberation` 1:2.1.5-3 (checked with `cmp`) and come with their [license](../../frontend/e2e/visual/fonts/OFL-LICENSE.txt). `ci/e2e-artifact-recipient.asc` is an ASCII-armored public key |
| OSPS-VM-02.01 Security contacts | Met | [Security policy](../../.github/SECURITY.md): info@veselarodina.cz and GitHub private reporting |

Not part of level 1, recorded for completeness: GitHub code scanning is not set up. Static analysis runs in required CI instead.

## Maintainer-only steps

None of these is required by the project ([governance](../../GOVERNANCE.md#continuity)). Each one closes an external gap above if the maintainer chooses to take it:

1. **Register the project** on [bestpractices.dev](https://www.bestpractices.dev/) while signed in as the repository owner, and answer the criteria from this page. Passing is the prerequisite for silver (`achieve_passing`).
2. **Link a granted badge** from the README within 48 hours (`documentation_achievements`).
3. **Confirm two-factor authentication** on the `bigtcze` account (OSPS-AC-01.01). Signed in as that account, `gh api user --jq .two_factor_authentication` prints `true` once it is on; the token needs the `user` scope (`gh auth refresh -s user`).
4. **Continuity arranged (completed 2026-12-17):** the second maintainer has the necessary access and independent maintenance and release capability, as confirmed by the lead maintainer ([governance](../../GOVERNANCE.md#continuity), `access_continuity`, `bus_factor`).
5. **Decide on a contributor sign-off** (DCO) before accepting outside contributions (`dco`).
6. **Optionally sign release tags** with a key the maintainer controls (`version_tags_signed`).
7. **State on bestpractices.dev** that the maintainer knows secure design principles and common errors (`know_secure_design`, `know_common_errors`), and whether any vulnerability report arrived by email in the last six months (`vulnerability_report_response`).

The next release ships the signed source archive and the static runtime image without any maintainer step, through the normal release process.
