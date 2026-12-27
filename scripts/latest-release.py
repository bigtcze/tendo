#!/usr/bin/env python3
"""Print the newest published stable release tag of bigtcze/tendo.

A stable release is not a draft, not a prerelease, and its tag is exactly vX.Y.Z. The highest SemVer wins.
The repository is fixed: forks have no releases, and the upgrade smoke downloads assets from bigtcze/tendo.

Every failure exits 1 with the reason on stderr. An older release is never chosen when the newest one is unusable.
"""
import json
import re
import subprocess
import sys

REPOSITORY = 'bigtcze/tendo'
STABLE_TAG = re.compile(r'v([0-9]+)\.([0-9]+)\.([0-9]+)')


class ResolveError(Exception):
    pass


def fetch_pages():
    command = ['gh', 'api', '--paginate', '--slurp', f'repos/{REPOSITORY}/releases']
    try:
        completed = subprocess.run(command, check=True, capture_output=True, text=True)
    except OSError as error:
        raise ResolveError(f'cannot run gh: {error}') from error
    except subprocess.CalledProcessError as error:
        detail = (error.stderr or '').strip() or f'exit status {error.returncode}'
        raise ResolveError(f'cannot list releases of {REPOSITORY}: {detail}') from error
    try:
        return json.loads(completed.stdout)
    except ValueError as error:
        raise ResolveError(f'release listing is not JSON: {error}') from error


def releases_from(pages):
    # `--slurp` wraps each page in an outer list: a list of pages, each a list of release objects.
    if not isinstance(pages, list) or not all(isinstance(page, list) for page in pages):
        raise ResolveError('unexpected release listing: expected a list of pages of release objects')
    releases = [release for page in pages for release in page]
    for release in releases:
        if (not isinstance(release, dict) or not isinstance(release.get('tag_name'), str)
                or not isinstance(release.get('draft'), bool) or not isinstance(release.get('prerelease'), bool)
                or not isinstance(release.get('assets'), list)):
            raise ResolveError('unexpected release listing: a release lacks tag_name, draft, prerelease or assets')
    return releases


def version_key(tag):
    match = STABLE_TAG.fullmatch(tag)
    if match is None:
        raise ResolveError(f'not a stable release tag: {tag}')
    return tuple(int(part) for part in match.groups())


def resolve(releases):
    stable = [release for release in releases
              if not release['draft'] and not release['prerelease'] and STABLE_TAG.fullmatch(release['tag_name'])]
    if not stable:
        raise ResolveError(f'no published stable vX.Y.Z release in {REPOSITORY}')
    newest = max(stable, key=lambda release: version_key(release['tag_name']))
    tag = newest['tag_name']
    if not any(isinstance(asset, dict) and asset.get('name') == 'compose.yaml' for asset in newest['assets']):
        raise ResolveError(f'published release {tag} has no compose.yaml asset; refusing to use an older release')
    return tag


def main():
    try:
        print(resolve(releases_from(fetch_pages())))
    except ResolveError as error:
        print(f'latest-release: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
