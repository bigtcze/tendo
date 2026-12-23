# Documentation

## README
README is for self-hosting households deciding whether to install and use Tendo. Keep product internals in the engineering documentation, not the public entry point.

README structure:
1. product name + one-sentence purpose
2. screenshot
3. "What Tendo does" with 4-6 concrete bullets
4. quick start (Docker Compose)
5. first login / first household
6. reverse proxy note/link
7. update + backup links
8. documentation/support/contributing links
9. project status/license

Rules:
- keep README short; detailed configuration belongs under `docs/`.
- no architecture dump, internal package list, development orchestration details, roadmap essay, or generated changelog in README.
- no marketing filler: avoid "powerful", "seamless", "revolutionary", "robust", "next-generation", "effortlessly".
- short paragraphs, concrete headings, exact commands.
- never claim unimplemented features; document actual functionality, supported configurations and known limitations accurately.
- screenshots reflect current release.
- instructions state prerequisites first and use copy-pasteable verified commands.
- README must be understandable by a non-developer comfortable with Docker/self-hosting.

`AGENTS.md` is the tool-independent entry point; enduring product and engineering contracts belong in `.agents/`, and public documentation belongs in `docs/`.

## Documentation tree
docs/user/
- using Tendo
- subjects/items/repeat toggle/history
- invitations/accounts

docs/admin/
- installation
- configuration reference
- reverse proxy
- OIDC/PocketID
- updates
- backup + restore
- troubleshooting

docs/development/
- local development and tests
- API/OpenAPI conventions
- dependencies
- release process and qualification
- security assurance and OpenSSF evidence

docs/adr/
- durable engineering decisions only: context, decision, reasons, consequences and limits
- a superseded decision says so and links to its replacement
- no delivery slices, progress notes or test logs

## Reverse proxy documentation
Provide maintained examples for:
- Caddy
- Nginx
- Traefik

Clearly state:
- reverse proxy terminates HTTPS
- Tendo backend is HTTP by default
- public URL setting
- trusted proxy configuration
- forwarded headers
- root-path/subdomain expectation
- secure cookie/OIDC considerations

Never tell users to expose PostgreSQL publicly.

## Config documentation
- one canonical configuration reference
- every environment variable: name, required/default, example, security note
- sample `.env.example` contains no secrets and is kept synchronized/testable where practical

## Writing quality
- write for a human who does not know past issues, pull requests or agents: plain short sentences, the task first, then prerequisites, exact commands, expected result and what to do on failure
- keep one canonical place for each fact and link to it from elsewhere; versions, lists, schemas and settings belong to their source file (`mise.toml`, manifests and lockfiles, workflows, `api/openapi.yaml`, `scripts/upgrade-sources.tsv`), not to prose
- do not hardcode the current release; name a release only for a fact that stays true, such as the first release with a change, and date every measurement
- do not commit per-issue, per-PR or per-release diaries, audit reports, evidence logs or archives; Git history is the archive, and evidence belongs in the issue or PR; link an immutable commit, tag or PR where old evidence is still needed
- before removing text, keep every rule, guarantee, limitation and unresolved gap that is still true and stated nowhere else
- check commands, paths, names and links against the repository, and update every reference when a file or heading moves
- keep guides for people separate from instructions for coding agents
- documentation changes ship with behavior changes; disclose compatibility constraints, unverified claims and known limitations in the relevant user, admin or developer guide
- no duplicate contradictory instructions across README/docs
- prefer task-oriented docs ("Back up Tendo") over component prose
- troubleshooting: observable symptom -> checks -> fix
- verify commands/examples when feasible
