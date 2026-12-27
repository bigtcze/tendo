#!/usr/bin/env bash
# Install the PostgreSQL 19 client from the PGDG apt repository for CI jobs and the release qualification container.
# The repository signing key is downloaded from postgresql.org and trusted only when its primary fingerprint is the
# expected one. Runs as root (the Debian job container) or with passwordless sudo (GitHub-hosted Ubuntu runners).
# Needs curl and gnupg already installed.
set -euo pipefail
readonly key_fingerprint=B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8
readonly key_url=https://www.postgresql.org/media/keys/ACCC4CF8.asc
privileged() {
  if ((EUID == 0)); then "$@"; else sudo "$@"; fi
}
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export GNUPGHOME="$work/gnupg"
install -d -m 0700 "$GNUPGHOME"
curl -fsSL --max-time 60 -o "$work/pgdg.asc" "$key_url"
# The file must hold exactly one primary key, it must be public, and it must be the expected one. A second key appended to
# the file would otherwise be dearmored into the keyring and trusted for the apt repository. Any secret record (`sec`
# primary or `ssb` subkey) is rejected outright: dearmoring would write secret key material into a world-readable
# keyring. Public subkeys (`sub`) are allowed; they belong to the primary key.
records=$(gpg --batch --with-colons --show-keys "$work/pgdg.asc")
secrets=$(awk -F: '/^(sec|ssb):/ { n++ } END { print n + 0 }' <<< "$records")
if [[ $secrets != 0 ]]; then
  printf 'PostgreSQL apt key file holds %s secret key records; refusing to install\n' "$secrets" >&2
  exit 1
fi
primaries=$(awk -F: '/^pub:/ { n++ } END { print n + 0 }' <<< "$records")
if [[ $primaries != 1 ]]; then
  printf 'PostgreSQL apt key file holds %s primary keys, expected exactly 1; refusing to install\n' "$primaries" >&2
  exit 1
fi
# The fingerprint is taken from the primary key record, not from any subkey record.
actual=$(awk -F: '/^pub:/ { kind = "pub" } /^sub:/ { kind = "sub" } /^fpr:/ && kind == "pub" { print $10; exit }' <<< "$records")
if [[ $actual != "$key_fingerprint" ]]; then
  printf 'PostgreSQL apt key fingerprint is %s, expected %s; refusing to install\n' "$actual" "$key_fingerprint" >&2
  exit 1
fi
gpg --batch --yes --dearmor -o "$work/postgresql.gpg" "$work/pgdg.asc"
privileged install -d -m 0755 /etc/apt/keyrings
privileged install -m 0644 "$work/postgresql.gpg" /etc/apt/keyrings/postgresql.gpg
# shellcheck source=/dev/null
. /etc/os-release
printf 'deb [signed-by=/etc/apt/keyrings/postgresql.gpg] https://apt.postgresql.org/pub/repos/apt %s-pgdg main\n' \
  "$VERSION_CODENAME" | privileged tee /etc/apt/sources.list.d/pgdg.list > /dev/null
privileged apt-get update
privileged apt-get install -y postgresql-client-19
psql_version=$(psql --version)
if [[ ! $psql_version =~ PostgreSQL\)\ 19([.]|$) ]]; then
  printf 'PostgreSQL client major 19 is required; found %s\n' "$psql_version" >&2
  exit 1
fi
printf 'installed %s\n' "$psql_version"
