# Tendo — engineering guidance

Tendo is a self-hosted household organization product for one-off and recurring obligations. These repository instructions apply to any coding agent or contributor independently of its runtime or work-management system.

## Authoritative contracts

- Product and architecture: `.agents/CHARTER.md`, `.agents/PRODUCT_SCOPE.md`, `.agents/ARCHITECTURE.md`, `.agents/RECURRENCE.md`.
- API, security and UX: `.agents/API_CONTRACT.md`, `.agents/SECURITY.md`, `.agents/UX.md`.
- Engineering quality: `.agents/GUARDRAILS.md`, `.agents/CODE_QUALITY.md`, `.agents/TEST_STRATEGY.md`, `.agents/DOCUMENTATION.md`, `.agents/DEFINITION_OF_DONE.md`, `.agents/RELEASE_QUALITY.md`.

These documents describe the product baseline and enduring engineering requirements, not a release backlog or proof of implementation. The authorized GitHub issue defines work and acceptance criteria; explicit owner instructions can also authorize a focused change. Planned changes, dependencies and release scope belong exclusively in GitHub issues, not separate release specifications. Do not implement unrelated backlog items merely because they appear in a product contract.

Preserve existing behavior, data and mandatory product requirements. An explicit owner-authorized issue or direct owner instruction changing a product or engineering contract authorizes the corresponding contract and lock-manifest updates in the same independently reviewed PR. Otherwise, do not modify locked requirements, reduce scope or claim unverified behavior is complete. The lock manifest protects requirements; it is not a release approval mechanism.

## Development and verification

- Run `mise install --locked` from the repository root, then use `mise exec -- <command>`; the full local gate is `mise run verify`. Use the real dedicated PostgreSQL test service described in `docs/development/testing.md`.
- Formatting and fast checks: `mise run format` writes changes; `mise run check` is the no-database gate (formatting, Ruff, shfmt, `ty`, lint). Legacy files are excluded only through each tool's baseline; see `docs/development/testing.md` "Formatting baseline". Do not reformat unrelated files.
- Preserve module boundaries, API generation, household isolation, recurrence semantics and migration compatibility. Prefer existing implementation and meaningful tests over duplicate or speculative abstractions.
- Test actual behavior with Go, real PostgreSQL, frontend, Playwright production-build E2E and deployment smokes. Inspect existing coverage first; use risk-proportionate behavioral regression coverage and name the tests that cover the fixed behavior; preserve required test strength and honest evidence. Read applicable contracts before editing.
- Protect secrets and household data; do not invent review, screenshots, test results or release evidence.
- Keep Renovate and required GitHub Actions CI working. Use focused protected pull requests, independent review, required green checks and verified green main. Never push directly to main or bypass protections. See `CONTRIBUTING.md`.
- Validate applicable contracts, compatibility, documentation, artifacts and upgrade/install behavior before declaring delivery complete. For an authorized release only, use the exact green `main` candidate, dispatch `gh workflow run release-qualification.yml --ref main --repo bigtcze/tendo`, verify the successful run's exact head SHA and follow `.agents/RELEASE_QUALITY.md`, `docs/development/release.md` and `docs/development/release-qualification.md` for the reviewed notes, annotated stable tag and artifact checks. Never tag or publish without authorization. Work scheduling, assignments, task-state transitions, acceptance and release publication authorization are managed outside this repository.
