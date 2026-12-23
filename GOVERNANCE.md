# Governance

Tendo is a small open-source project with a lead maintainer and a second maintainer. This page says who decides what, how changes are accepted, how the project continues when either maintainer is unavailable, and where planned work is tracked.

## Roles and who holds them

| Role | Held by | Responsibilities |
| --- | --- | --- |
| Lead maintainer and repository owner | [@bigtcze](https://github.com/bigtcze) | Sets product direction and scope; accepts or declines changes; reviews or arranges independent review of pull requests; cuts releases; handles security reports under the [security policy](.github/SECURITY.md); enforces the [code of conduct](CODE_OF_CONDUCT.md); manages repository settings, branch protection, the `ghcr.io/bigtcze/tendo` package and the security contact address. |
| Second maintainer | [@archaoncze](https://github.com/archaoncze) | Handles issues, reviews and accepts changes, maintains the project and can authorize and publish releases when the lead maintainer is unavailable, following the same review, CI and release rules. Has repository write access and access to the published container package. |
| Contributor | Anyone who opens an issue or pull request | Follows [contributing](CONTRIBUTING.md) and the code of conduct. Contributors have no write access; their changes are merged by the maintainer or an AI agent acting for them. |
| Automated contributors | [Renovate](https://docs.renovatebot.com/) (dependency updates) and AI coding agents run by the maintainer | Renovate opens and updates dependency pull requests; it does not merge them. Automated contributions follow the same protected PR, independent review, required CI and release qualification rules as other contributions. Their engineering rules are in [AGENTS.md](AGENTS.md) and `.agents/`; locked contracts change only with explicit owner authorization in a reviewed PR. Work management and release authorization are external. The maintainer is accountable for everything the automation merges or releases. |

The lead maintainer retains ownership and repository administration. Changes to maintainer roles are recorded in this table.

## How decisions are made

- **Everyday changes** are proposed as pull requests and decided on review. A change is accepted when it meets the [contribution requirements](CONTRIBUTING.md#requirements-for-an-acceptable-contribution), including review, and the protected `main` branch's required checks pass.
- **Product scope** is decided by the maintainer. The permanent product, security, architecture and testing rules live in `.agents/` (start with the [charter](.agents/CHARTER.md)); an explicit owner-authorized issue or direct instruction authorizes the corresponding contract and lock-manifest updates in a reviewed pull request. Larger work for a release is planned as GitHub issues.
- **Disagreement** is discussed in the issue or pull request. The lead maintainer makes the final decision and explains it. If the lead maintainer is unavailable, the second maintainer can make the decisions needed to keep the project running.
- **Security** decisions follow the [security policy](.github/SECURITY.md).
- **Releases** follow the [release process](docs/development/release.md): release qualification on a green `main`, reviewed release notes for self-hosters, and an annotated tag on the qualified commit. Dependency and security updates follow semantic versioning and product compatibility requirements; security fixes should ship promptly. Release scheduling and publication authorization are external.

## Continuity

The project aims to continue within a week if either maintainer becomes unavailable, including issue management, accepting changes and publishing software releases.

- The lead maintainer, [@bigtcze](https://github.com/bigtcze), owns the repository and the `ghcr.io/bigtcze/tendo` package. The second maintainer, [@archaoncze](https://github.com/archaoncze), has repository write access and access to the container package. Repository write access was confirmed on 2026-12-17; package access was confirmed by the lead maintainer.
- If the lead maintainer is unavailable, the second maintainer is authorized to manage issues, review and accept changes, and decide on and publish releases using their own GitHub identity and the documented [release process](docs/development/release.md). If the second maintainer is unavailable, the lead maintainer continues in the same way. All required checks and independent review remain in force.
- Release qualification and publication use GitHub Actions ([release process](docs/development/release.md)). Release artifacts use keyless Sigstore signing, so no project signing key exists. Releases do not depend on any maintainer's own automation. A release must still satisfy the qualification and authorization requirements.
- On 2026-12-17, the lead maintainer confirmed that the second maintainer has received handover instructions, understands the product direction and its founding principles, and can independently maintain the project and publish releases. Both maintainers can carry out the documented development and release process. The project can therefore continue within a week if either maintainer becomes unavailable.
- The repository remains under a personal GitHub account. Owner-only settings and ownership transfer are outside the collaborator role. Access by the second maintainer to the security mailbox has not been confirmed. GitHub private vulnerability reporting remains available through the repository.
- Self-hosted installations keep running without an external project service. The Apache-2.0 license permits a fork if the original repository or package becomes unavailable.

## Roadmap – 2027

Over the next 12 months, Tendo will focus on becoming a mature, dependable application for managing everyday household obligations.

The main areas of development are:

- Improving the user experience and existing household workflows.
- Strengthening security, privacy and reliability.
- Improving accessibility and localization.
- Keeping installation, maintenance and upgrades simple for self-hosters.
- Maintaining high engineering standards, performance and long-term maintainability.

Tendo will remain a focused, self-hosted household management application without mandatory external services.

Specific features, priorities and release scope are tracked through GitHub issues.
