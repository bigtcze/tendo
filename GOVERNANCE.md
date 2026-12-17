# Governance

Tendo is a small open-source project led by a single maintainer. This page says who decides what, how changes are accepted, what happens if the maintainer is unavailable, and where planned work is tracked.

## Roles and who holds them

| Role | Held by | Responsibilities |
| --- | --- | --- |
| Maintainer | [@bigtcze](https://github.com/bigtcze) (only maintainer and repository administrator) | Sets product direction and scope; accepts or declines changes; reviews or arranges independent review of pull requests; cuts releases; handles security reports under the [security policy](.github/SECURITY.md); enforces the [code of conduct](CODE_OF_CONDUCT.md); manages repository settings, branch protection, the `ghcr.io/bigtcze/tendo` package and the security contact address. |
| Contributor | Anyone who opens an issue or pull request | Follows [contributing](CONTRIBUTING.md) and the code of conduct. Contributors have no write access; their changes are merged by the maintainer or an AI agent acting for them. |
| Automated contributors | [Renovate](https://docs.renovatebot.com/) (dependency updates) and AI coding agents run by the maintainer | Renovate opens and updates dependency pull requests; it does not merge them. Automated contributions follow the same protected PR, independent review, required CI and release qualification rules as other contributions. Their engineering rules are in [AGENTS.md](AGENTS.md) and `.agents/`; locked contracts change only with explicit owner authorization in a reviewed PR. Work management and release authorization are external. The maintainer is accountable for everything the automation merges or releases. |

There are no other roles today. A regular contributor may be offered review or write access by the maintainer; any such change is announced by updating this table.

## How decisions are made

- **Everyday changes** are proposed as pull requests and decided on review. A change is accepted when it meets the [contribution requirements](CONTRIBUTING.md#requirements-for-an-acceptable-contribution), including review, and the protected `main` branch's required checks pass.
- **Product scope** is decided by the maintainer. The permanent product, security, architecture and testing rules live in `.agents/` (start with the [charter](.agents/CHARTER.md)); an explicit owner-authorized issue or direct instruction authorizes the corresponding contract and lock-manifest updates in a reviewed pull request. Larger work for a release is planned as GitHub issues.
- **Disagreement** is discussed in the issue or pull request. The maintainer makes the final decision and explains it.
- **Security** decisions follow the [security policy](.github/SECURITY.md).
- **Releases** follow the [release process](docs/development/release.md): a tag on a green `main`, release notes for self-hosters and automated release qualification. Dependency and security updates follow semantic versioning and product compatibility requirements; security fixes should ship promptly. Release scheduling and publication authorization are external.

## Continuity

OpenSSF Best Practices asks that a project can keep going within a week if any one person cannot continue: create and close issues, accept changes, and publish releases. This section describes Tendo's actual status against that goal. It is not met today.

**Current status:**

- Tendo has one maintainer, and the bus factor is 1. No second person has administrator access to the repository or the `ghcr.io/bigtcze/tendo` image, and only the maintainer is known to have access to the security mailbox **info@veselarodina.cz**.
- The repository and the image belong to the personal GitHub account `bigtcze`. GitHub does not let a collaborator administer a repository owned by a personal account.
- Releases are built and published by GitHub Actions from this repository, so no separate publishing key exists outside GitHub.
- The AI coding agents run on the maintainer's own machine with the maintainer's credentials. They are not a continuity arrangement: they keep running only as long as that machine and those credentials work.
- A conduct report about the maintainer goes to the same address, because there is no independent second contact.

**If the maintainer becomes unavailable:**

- Self-hosters keep running their installed release, which needs no outside service. Published images stay available for as long as the `bigtcze` account exists.
- Anyone may fork the project from any published release under the [Apache License 2.0](LICENSE) and publish their own image. Self-hosters would then switch to that image with a Compose override file or the fork's own `compose.yaml`.

**Options that would close the gap:** giving a trusted second person write access to the repository and access to the `ghcr.io/bigtcze/tendo` package, which is enough to handle issues, accept changes and push release tags but not to change repository settings; a second owner through a GitHub organization; or a [GitHub account successor](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/repository-access-and-collaboration/maintaining-ownership-continuity-of-your-personal-accounts-repositories), which applies only after the account holder's death, goes through GitHub Support, and covers repositories but not the published image. Whether to use any of them is the maintainer's decision; none is a project requirement.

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
