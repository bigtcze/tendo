# Release quality

Release scope and authorization belong in GitHub issues and explicit maintainer decisions, not a second release specification. This contract defines the quality of an authorized release, independent of how work is scheduled or approval is collected.

## Candidate and compatibility

- Use stable SemVer `vX.Y.Z` and an annotated, new tag on a verified green commit of `main`. Never move or reuse tags, publish empty/documentation-only releases, or bypass required CI, independent review or release authorization.
- Preserve the public API, configuration, published Compose and image consumers, persistent data and supported upgrade paths. Breaking changes require an explicitly authorized compatibility decision and appropriate SemVer; document required operator actions. Forward-only migrations and populated upgrade tests remain mandatory.
- Before tagging, run the product qualification against the exact candidate SHA using `gh workflow run release-qualification.yml --ref main --repo bigtcze/tendo`; verify the resulting successful run and SHA. Qualification covers an upgrade from the newest published stable release and the actual Orca screen-reader harness. A tag must also pass the native qualification again. Never report simulated or unavailable verification as real evidence.

## Artifacts and publication

- The native `.github/workflows/release.yml` is the only publishing pipeline. Follow `docs/development/release.md` for the authorized tagging procedure. It validates required CI, candidate ancestry, notes and tag order, then builds and publishes the multi-architecture `ghcr.io/bigtcze/tendo` image (amd64/arm64) with stable and floating tags.
- The published image is built with the Dockerfile's default build arguments (stripped binary); the `KEEP_DEBUG_SYMBOLS` build argument is for local diagnostic builds only and is never published.
- Preserve reproducible artifact inputs, pinned toolchains and dependency locks. Stage the downloadable `compose.yaml` and `example.env` using `scripts/release-assets.sh`; keep their published names and compatibility. No secret-bearing artifacts.
- Each release publishes one SPDX 2.3 SBOM per platform image (`linux/amd64`, `linux/arm64`), attested to that platform's manifest digest and verified before the release is created. It covers the shipped Go and base-image packages and the frontend packages that the bundle contains and the frontend's direct dependencies; it is not a release file.
- The signed canonical source is `tendo-vX.Y.Z-source.tar.gz`, built from the exact tag's tree by `scripts/release-source.sh` and checked to embed the tag's commit. GitHub's automatic "Source code" archives are not signed and are not the release source.
- The image digest, both files, the source archive and `SHA256SUMS` (the checksums of the three files) require verified keyless Sigstore build provenance tied to the repository, release workflow, tag and GitHub-hosted runner. The source archive is also pinned to the tagged commit. The public GitHub Release is created only after mandatory checks and provenance verification succeed. The existing image job pushes tags before final provenance verification; if that later step fails, the documented recovery procedure applies, not manual publication or tag reuse.
- Verify after publication that anonymous image pulls, attached files and their attestations work. Verify the supported installation and upgrade behavior as described in `docs/development/release-qualification.md`. The upgrade source is the newest published release, resolved automatically, so no inventory update is needed after a release. Record real evidence and limitations.

## Release notes

- Carry professional, user-facing release notes in the annotated tag message, published verbatim as the GitHub release body, and independently review them before tagging. Explain actual shipped changes, security fixes with known vulnerability identifiers where applicable, compatibility, upgrade steps and limitations. Do not substitute a raw PR/commit list or a speculative release plan for meaningful notes.
- Review outstanding PRs and blockers and disclose justified unresolved prerequisites; never publish with an unresolved release-blocking defect.
- Technical procedures, verification commands and recovery are maintained in `docs/development/release.md`, `docs/development/release-qualification.md` and `docs/admin/update.md`. Preserve the existing release contract rather than inventing a parallel pipeline.
