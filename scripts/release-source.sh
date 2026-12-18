#!/usr/bin/env bash
# Build the signed source archive of a release tag: tendo-TAG-source.tar.gz, the tracked files of the tag's commit.
# Usage (inside the checkout, with the tag fetched): release-source.sh TAG EXPECTED_COMMIT OUTPUT_DIRECTORY
# The archive is built from the tag, never from the working tree, and nothing is written unless the tag resolves to
# EXPECTED_COMMIT. The archive must then embed that commit id, checked by reading it back. GitHub's automatic
# "Source code" archives are not this file and are not signed.
set -euo pipefail
tag=${1:?usage: release-source.sh TAG EXPECTED_COMMIT OUTPUT_DIRECTORY}
expected=${2:?usage: release-source.sh TAG EXPECTED_COMMIT OUTPUT_DIRECTORY}
out=${3:?usage: release-source.sh TAG EXPECTED_COMMIT OUTPUT_DIRECTORY}
stable='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
# The tag name is data: it is validated, quoted and never evaluated, and it becomes part of a file name.
if [[ ! $tag =~ $stable ]]; then
  echo "::error::$tag is not a stable vX.Y.Z tag" >&2
  exit 1
fi
if ! commit=$(git rev-parse --verify --quiet "refs/tags/$tag^{commit}"); then
  echo "::error::tag $tag does not exist; fetch it before building its source archive" >&2
  exit 1
fi
if [[ $commit != "$expected" ]]; then
  echo "::error::$tag points at $commit, not the expected commit $expected" >&2
  exit 1
fi
mkdir -p "$out"
archive="$out/tendo-$tag-source.tar.gz"
if ! git archive --format=tar.gz --prefix="tendo-$tag/" "$commit" > "$archive"; then
  rm -f "$archive"
  echo "::error::git archive failed for $tag" >&2
  exit 1
fi
# Reading the tar with a pipe would end with SIGPIPE under pipefail, so the check uses process substitution.
if ! gzip -t "$archive" || ! embedded=$(git get-tar-commit-id < <(gzip -dc "$archive")) || [[ $embedded != "$commit" ]]; then
  rm -f "$archive"
  echo "::error::the source archive of $tag does not embed its commit $commit" >&2
  exit 1
fi
echo "$tag: source archive of $commit written to $archive"
