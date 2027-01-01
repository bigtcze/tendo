# Contributing to Tendo

Thank you for helping. Tendo is a small project, so focused, well-tested changes are the easiest to accept. Everyone who takes part follows the [code of conduct](CODE_OF_CONDUCT.md). How decisions are made is in [governance](GOVERNANCE.md).

## Report a problem or suggest a change

- **Security vulnerabilities:** never in a public issue. Follow the [security policy](.github/SECURITY.md).
- **Bugs:** open a [GitHub issue](https://github.com/bigtcze/tendo/issues) with the Tendo version, how you run it, the steps to reproduce, what you expected and what happened. Leave out passwords, tokens and real household data.
- **Features:** open an issue before you write code. Tendo deliberately stays a household backlog; check what it will not do in the [charter](.agents/CHARTER.md) and [product contract](.agents/PRODUCT_SCOPE.md) ("Explicitly deferred or excluded"). A pull request for an unagreed feature may be declined even if it works.

## Requirements for an acceptable contribution

A pull request is merged only when all of these hold:

1. **One focused change.** One fix or feature per pull request, on a branch from current `main`. `main` is protected and changes only through pull requests.
2. **Tests come with the change.** New functionality gets automated tests in the same pull request, at the layer where it can break: Go unit tests, real-PostgreSQL integration tests, frontend tests, Playwright end-to-end tests, API contract checks or deployment smokes. A bug fix needs behavioral regression coverage of the reported failure and its boundary; reuse or extend suitable existing coverage and name in the pull request the tests that cover the fixed behavior. Tests must check behavior and stored state, not only that a request returned `200`. Never weaken, skip or delete a meaningful test to get green CI. The full test policy is [.agents/TEST_STRATEGY.md](.agents/TEST_STRATEGY.md).
3. **Coding standards.**
   - Go follows [Effective Go](https://go.dev/doc/effective_go), [Go Code Review Comments](https://go.dev/wiki/CodeReviewComments) and the [Google Go Style Guide](https://google.github.io/styleguide/go/guide.html). `gofmt` and `golangci-lint` (`backend/.golangci.yml`: `go vet`, `staticcheck`, `errcheck`, the `gosec` security checks and complexity limits) enforce it.
   - TypeScript and React follow the [Rules of React](https://react.dev/reference/rules) with strict TypeScript. ESLint (`frontend/eslint.config.js`, zero warnings) and `tsc` enforce it.
   - Project conventions for readability, boundaries and size are in [.agents/CODE_QUALITY.md](.agents/CODE_QUALITY.md); module boundaries are in [.agents/ARCHITECTURE.md](.agents/ARCHITECTURE.md).
4. **Contracts stay in step.** API changes update `api/openapi.yaml` and the generated code ([API conventions](docs/development/api.md)). Database changes are forward-only migrations with an upgrade test. Configuration changes update `.env.example`, `compose.yaml` and the [configuration reference](docs/admin/configuration.md). Behavior changes update the user or admin guide that describes them ([release rules](docs/development/release.md#compatibility-rules-for-every-change)). An intentional change to the Home screen shown in the README regenerates and reviews `docs/images/v5-overview.png` and `docs/images/v5-overview-phone.png` in the same pull request; the `visual` check fails until it does ([README images](docs/development/testing.md#readme-images)).
5. **Security rules hold.** Authorization is checked on the server for every request; household data never leaks across households; no secrets, tokens or personal data in code, logs, fixtures or screenshots; no telemetry. See [.agents/SECURITY.md](.agents/SECURITY.md).
6. **Checks pass.** The `required` GitHub check is green on the latest commit, the branch is current with `main`, and review conversations are resolved. Run `mise run verify` before you open the pull request when you can; the required CI checks, including the deployment smokes, still decide.
7. **Review.** The maintainer reviews contributor pull requests. Changes written by the coding agents and every Renovate pull request need independent review by a reviewer that did not write them, before protected merge ([Renovate maintenance](docs/development/dependencies.md#renovate-maintenance)). Review depth follows dependency risk and the actual diff. Record the verdict on the pull request. Renovate never merges pull requests. GitHub does not require an approving review; this is a project rule, not a repository setting.

## Developer Certificate of Origin (DCO)

Tendo uses the [Developer Certificate of Origin 1.1](https://developercertificate.org/) to record that contributors have the right to submit their changes under the project license. It applies to contributions made after adoption of this policy.

Sign off your commits using your real name or established contributor identity and email address:

```sh
git commit -s -m "Describe the change"
```

This adds a `Signed-off-by: Name <email>` trailer. By signing off, you certify the DCO for the contribution. A sign-off is not a cryptographic signature. If you forgot to sign off a commit you authored, add the trailer before submitting it for review.

Automated contributions, including dependency updates and AI-assisted changes, require a responsible human to certify the contribution under the DCO. The maintainer may sign off changes that they have the right to submit, including on the final squash commit for automated contributions. Preserve applicable contributor sign-offs when merging. Automation must not invent a sign-off or certify rights on behalf of someone who has not authorized it.

The maintainer verifies the applicable sign-offs before accepting a contribution. Unsigned automated intermediate commits require the responsible maintainer’s sign-off on the final contribution.

## Set up and run the checks

The [development and tests guide](docs/development/testing.md) covers the pinned toolchain (managed by [mise](https://mise.jdx.dev)) and the dedicated PostgreSQL 19 test service you need to provide. Then run the local pre-PR gate. It is not a superset of CI; the required GitHub checks still decide:

```sh
mise run verify
```

Before you commit, format and check your change: `mise run format` rewrites files, and `mise run check` is a fast gate that needs no database. `check` and `lint` need `npm ci` first in the repository root, `frontend/` and `api/`; `verify` runs those installs itself. For a quicker loop, run only the relevant check ([targeted checks](docs/development/testing.md#targeted-checks-and-complete-pre-pr-gate)) through `mise exec -- …`. The [runtime](docs/development/runtime.md) and [frontend](docs/development/frontend.md) guides show how to run Tendo locally.

## Pull request description

Say what changed for users or self-hosters, which tests protect it (and, for a fix, which tests cover the fixed behavior), and which checks you ran. Link the issue. Write commit messages in the existing style, for example `fix(ui): ...`, `feat(admin): ...`, `test(e2e): ...`, `docs: ...`.

## License of contributions

Tendo is licensed under the [Apache License 2.0](LICENSE). Unless you state otherwise, a contribution you submit is licensed under the same terms (section 5 of the license). Submit only work you have the right to contribute.
