# Guardrails

## Git safety
- `main` changes only through pull requests.
- Never commit or push directly to `main`.
- Never force-push shared branches or rewrite published history.
- One focused work branch/PR at a time unless a blocker makes independent work necessary.
- Required checks must pass and branch must be current before merge.
- Authorization for changes and releases is external; do not bypass owner-authorized scope or protection gates.
- Auto-merge is allowed only after required checks/rules permit it.
- Never bypass branch protection, required checks, or conversation-resolution rules.
- Never merge known-broken code.
- After merge, verify resulting `main`; command success alone is not proof.

## Scope safety
- Work only on the authorized change; an issue's existence, label, title, version or milestone alone is not authorization. Preserve published data and all canonical product, security, recurrence, API, backup, regression and access-control contracts.
- Product, recurrence, security, UX, architecture, API, test strategy, definition of done and code quality contracts remain binding. Design work does not authorize unrelated behavior or security changes.
- No unrelated features, AI, native apps, calendar/email integrations, notifications beyond PRODUCT_SCOPE, arbitrary schema/API rewrites or enterprise dashboard redesign.
- Only focused changes and necessary verified fixes. Verify real usability/browser visuals, not tests alone.
- Never weaken acceptance, tests, independent review or merge gates. Do not overwrite another contributor's active work; preserve uncommitted changes and use normal non-force Git operations.
- All new/refactored UI follows CODE_QUALITY.md; never create giant tangled components to obtain a superficial redesign.
- Locked requirements and their SHA manifest may change together in a reviewed PR when an explicit owner-authorized issue or direct owner instruction changes the requirement. Otherwise do not weaken them.

## Environment boundary
- Do not alter global host configuration, credentials, other repositories or external work-management/runtime services. Never change remote repository settings, branch protection, access grants, app permissions or secret configuration without explicit owner authorization. Use project-local tooling and resources. Record exact external blockers on the relevant issue or PR rather than bypassing safety checks.

## Tooling autonomy
Allowed when directly required to build/test Tendo:
- project-local dependencies;
- user-space development tools;
- Docker images/tooling used by this project;
- noninteractive apt package installation only when already permitted by host policy.

For apt:
- use `sudo -n` only for already permitted, directly necessary package installation; never execute unreviewed repository code or tasks with elevated privileges;
- allowed operations are update/install of required development/build/test packages;
- never remove packages, dist-upgrade, alter repositories, or wait for a sudo password;
- verify installed version and rerun the blocked task;
- record durable requirements once; do not repeatedly reinstall the same tool.

## Secrets/privacy
- Never expose/commit credentials, tokens, private keys, cookies, session secrets, or `.env` contents.
- No telemetry, analytics, crash reporting, or external tracking by default.
- Do not send household data to external services; any future exception requires explicit owner-authorized product changes and user authorization with appropriate security controls.
- Use least privilege and secure defaults.

## Product invariants
- Tendo is a household organization tool, not a medical/legal/financial authority.
- It may record user-defined intervals; it must not invent professional schedules/recommendations.
- Time passing alone never silently deletes/completes an item.
- Time may derive UPCOMING -> NEEDS_ATTENTION; only explicit user actions may complete, archive, pause, or otherwise remove an item from normal attention.
- Never shame users for lateness.
- Recurrence is optional; a one-off item is a first-class use case.
- Turning recurrence off must never be treated as an exceptional/secondary path.

## Quality
- No placeholder tests, tests that only prove mocks, or assertions that merely check a request returned `200`.
- Do not weaken/delete meaningful tests to make CI green.
- Every fixed behavior regression needs meaningful regression evidence; reuse or extend suitable existing tests where sufficient. Follow TEST_STRATEGY.md for risk-proportionate testing and removal of redundant tests.
- No `|| true`, ignored failures, broad test skips, or flaky-test retries in required CI.
- A PR is not done until behavior, tests, docs, migrations, and API contract agree.

## Legal/dependencies
- Project license is a human decision; do not add/change the root project license without explicit human instruction.
- Prefer mature, actively maintained dependencies with licenses compatible with an open-source project.
- Record third-party UI starter/template source and license.
