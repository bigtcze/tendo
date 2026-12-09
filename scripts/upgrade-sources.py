#!/usr/bin/env python3
"""Published upgrade sources for scripts/upgrade-smoke.sh (scripts/upgrade-sources.tsv).

Commands:
  list [--ci required|release|all]   one version per line, oldest first (default: all)
  matrix [--ci ...]                  the same versions as a compact JSON array (GitHub matrix)
  last-migration VERSION             the newest migration VERSION ships; exit 2 if VERSION is not listed
  check                              offline: table well-formed, consistent with the checkout's
                                     migrations and with the required.yml upgrade-smoke entries
  check-published [--releases-json FILE]
                                     every published release is listed, the `required` row is the
                                     newest one and each listed release ships compose.yaml; reads
                                     `gh api repos/$GITHUB_REPOSITORY/releases` unless FILE is given

Every failure exits non-zero with the reason on stderr; nothing is skipped silently.
"""
import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TABLE = ROOT / 'scripts' / 'upgrade-sources.tsv'
WORKFLOW = ROOT / '.github' / 'workflows' / 'required.yml'
MIGRATIONS = ROOT / 'backend' / 'internal' / 'platform' / 'database'
VERSION_RE = re.compile(r'^v(\d+)\.(\d+)\.(\d+)$')
CI_LANES = ('required', 'release')


class SourceError(Exception):
    pass


def version_key(version):
    match = VERSION_RE.match(version)
    if not match:
        raise SourceError(f'not a vX.Y.Z release version: {version!r}')
    return tuple(int(part) for part in match.groups())


def load(path=TABLE):
    """Return [(version, last_migration, ci)] in file order, validated."""
    try:
        lines = Path(path).read_text(encoding='utf-8').splitlines()
    except OSError as error:
        raise SourceError(f'cannot read upgrade source table {path}: {error}') from error
    rows, seen = [], set()
    for number, line in enumerate(lines, 1):
        if not line.strip() or line.startswith('#'):
            continue
        fields = line.split('\t')
        if len(fields) != 3:
            raise SourceError(f'{path}:{number}: expected 3 tab-separated fields, got {len(fields)}')
        version, migration, ci = fields
        version_key(version)
        if not migration.isdigit() or int(migration) < 1:
            raise SourceError(f'{path}:{number}: last_migration must be a positive integer, got {migration!r}')
        if ci not in CI_LANES:
            raise SourceError(f'{path}:{number}: ci must be one of {", ".join(CI_LANES)}, got {ci!r}')
        if version in seen:
            raise SourceError(f'{path}:{number}: duplicate version {version}')
        seen.add(version)
        rows.append((version, int(migration), ci))
    if not rows:
        raise SourceError(f'{path}: no upgrade sources listed')
    ordered = sorted(rows, key=lambda row: version_key(row[0]))
    if rows != ordered:
        raise SourceError(f'{path}: rows must be ordered by version, oldest first')
    for (older, older_migration, _), (newer, newer_migration, _) in zip(rows, rows[1:]):
        if newer_migration < older_migration:
            raise SourceError(f'{path}: {newer} ships migration {newer_migration}, older than {older} ({older_migration})')
    required = [row[0] for row in rows if row[2] == 'required']
    if required != [rows[-1][0]]:
        raise SourceError(f'{path}: exactly the newest listed release ({rows[-1][0]}) must be ci=required, found {required or "none"}')
    return rows


def select(rows, lane):
    return [version for version, _, ci in rows if lane == 'all' or ci == lane]


def checkout_migration_max(directory=MIGRATIONS):
    numbers = [int(match.group(1)) for path in Path(directory).iterdir()
               if (match := re.match(r'^(\d+)_.*\.sql$', path.name)) and path.is_file()]
    if not numbers:
        raise SourceError(f'no migrations found in {directory}')
    return max(numbers)


def workflow_upgrade_sources(path=WORKFLOW):
    """The `from:` values of the upgrade-smoke entries in the required deployment matrix."""
    sources, pending = [], False
    for line in Path(path).read_text(encoding='utf-8').splitlines():
        stripped = line.strip()
        if stripped.startswith('- smoke:'):
            pending = stripped == '- smoke: upgrade-smoke'
        elif pending and stripped.startswith('from:'):
            sources.append(stripped.partition(':')[2].strip().strip('\'"'))
            pending = False
    return sources


def check(table=TABLE, workflow=WORKFLOW, migrations=MIGRATIONS):
    rows = load(table)
    current = checkout_migration_max(migrations)
    newest_source = max(migration for _, migration, _ in rows)
    if newest_source > current:
        raise SourceError(f'checkout migrations ({current}) are older than a listed source release ({newest_source})')
    in_workflow, required = workflow_upgrade_sources(workflow), select(rows, 'required')
    if in_workflow != required:
        raise SourceError(f'{workflow} upgrade-smoke entries {in_workflow} must equal the ci=required sources {required}')
    return rows


def fetch_releases():
    repository = os.environ.get('GITHUB_REPOSITORY', 'bigtcze/tendo')
    command = ['gh', 'api', '--paginate', '--slurp', f'repos/{repository}/releases']
    try:
        output = subprocess.run(command, check=True, capture_output=True, text=True).stdout
    except (OSError, subprocess.CalledProcessError) as error:
        detail = getattr(error, 'stderr', '') or str(error)
        raise SourceError(f'cannot list published releases: {detail.strip()}') from error
    try:
        pages = json.loads(output)
    except ValueError as error:
        raise SourceError(f'unexpected release listing from gh: {error}') from error
    # `--slurp` wraps each page in an outer list: a list of lists of release objects.
    if not isinstance(pages, list) or not all(isinstance(page, list) and all(isinstance(release, dict) for release in page)
                                              for page in pages):
        raise SourceError('unexpected release listing from gh: expected a list of pages of release objects')
    return [release for page in pages for release in page]


def check_published(rows, releases):
    published = {release['tag_name']: release for release in releases
                 if not release.get('draft') and not release.get('prerelease')}
    if not published:
        raise SourceError('no published releases found; refusing to qualify upgrades against nothing')
    listed = {version for version, _, _ in rows}
    missing = sorted(set(published) - listed, key=version_key)
    if missing:
        raise SourceError(f'published releases missing from the upgrade source table: {", ".join(missing)}')
    unpublished = sorted(listed - set(published), key=version_key)
    if unpublished:
        raise SourceError(f'listed upgrade sources that are not published releases: {", ".join(unpublished)}')
    # load() makes the ci=required row the newest listed one, and the listed and published sets are equal
    # here, so the required source is the newest published release.
    for version in sorted(listed, key=version_key):
        assets = {asset.get('name') for asset in published[version].get('assets', [])}
        if 'compose.yaml' not in assets:
            raise SourceError(f'published release {version} has no compose.yaml asset')
    return sorted(listed, key=version_key)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    for name in ('list', 'matrix'):
        command = commands.add_parser(name)
        command.add_argument('--ci', choices=(*CI_LANES, 'all'), default='all')
    commands.add_parser('last-migration').add_argument('version')
    commands.add_parser('check')
    commands.add_parser('check-published').add_argument('--releases-json')
    args = parser.parse_args(argv)
    try:
        rows = load()
        if args.command == 'list':
            print('\n'.join(select(rows, args.ci)))
        elif args.command == 'matrix':
            print(json.dumps(select(rows, args.ci), separators=(',', ':')))
        elif args.command == 'last-migration':
            versions = {version: migration for version, migration, _ in rows}
            if args.version not in versions:
                print(f'Unsupported upgrade source {args.version!r} (listed: {", ".join(versions)})', file=sys.stderr)
                return 2
            print(versions[args.version])
        elif args.command == 'check':
            check()
            print(f'{len(rows)} upgrade sources consistent with the checkout and required.yml')
        else:
            if args.releases_json:
                releases = json.loads(Path(args.releases_json).read_text(encoding='utf-8'))
            else:
                releases = fetch_releases()
            versions = check_published(rows, releases)
            print(f'Upgrade source table covers every published release: {", ".join(versions)}')
    except SourceError as error:
        print(f'upgrade sources: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
