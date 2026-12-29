#!/usr/bin/env python3
"""SPDX 2.3 software bill of materials of one platform of a released image (.github/workflows/release.yml).

Usage: release-sbom.py IMAGE INDEX_DIGEST PLATFORM OUTFILE BUNDLE_LICENSES
       (run inside the checkout; PLATFORM is linux/amd64 or linux/arm64; BUNDLE_LICENSES is the licenses.json that
       the Dockerfile's web stage writes with Vite's build.license option, exported by the bundle-licenses stage)

The document lists what the platform image ships:
- Go standard library, Go modules and the OS packages of the distroless base image: Syft scans the platform manifest,
  addressed by digest. Build stages are not in the image, so they are not scanned.
- Frontend packages: the packages that Vite's bundle report names, plus the direct dependencies of frontend/package.json
  (CSS and font packages are not in the bundle report). Each is matched by name and version to frontend/package-lock.json.
  The report names only JavaScript packages, so a CSS or font package that is not a direct dependency is not listed. The
  report does not name small runtime helpers that the build tool injects into the bundle, such as Vite's module-preload
  polyfill.

Before anything is written, the index bytes must hash to INDEX_DIGEST. The manifest that the index lists for PLATFORM is
the digest Syft scans; the registry client checks the manifest bytes against that digest when it fetches them, and the
document must record it on its image root. The document names that platform digest, and the workflow attests it as the
subject.
On success the platform manifest digest is printed on stdout. A failed check, including a missing category, writes
nothing: it is reported on stderr as `::error::` and exits 1.
"""

import argparse
import base64
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
PLATFORM_RE = re.compile(r'linux/(amd64|arm64)')
DIGEST_RE = re.compile(r'sha256:[0-9a-f]{64}')


class SbomError(Exception):
    pass


def sha256_digest(raw):
    return 'sha256:' + hashlib.sha256(raw).hexdigest()


def run(command):
    """Run a command with an argument list (never a shell) and return its stdout bytes."""
    try:
        result = subprocess.run(command, capture_output=True, check=False)
    except OSError as error:
        raise SbomError(f'{command[0]} cannot run: {error}') from error
    if result.returncode != 0:
        raise SbomError(f'{command[0]} failed: {result.stderr.decode(errors="replace").strip()}')
    return result.stdout


def platform_manifest(index, platform):
    """The digest of the one manifest that the index lists for PLATFORM, such as linux/amd64."""
    os_name, _, arch = platform.partition('/')
    found = [
        entry['digest']
        for entry in index.get('manifests', [])
        if (entry.get('platform') or {}).get('os') == os_name and (entry.get('platform') or {}).get('architecture') == arch
    ]
    if len(found) != 1:
        raise SbomError(f'the index lists {len(found)} manifests for {platform}, expected exactly one')
    return found[0]


def purls(packages):
    return [
        ref['referenceLocator'] for package in packages for ref in package.get('externalRefs', []) if ref.get('referenceType') == 'purl'
    ]


def check_image_categories(packages):
    """Fail closed: every category the image must ship has to be in the scan."""
    found = purls(packages)
    checks = [
        ('Go standard library', any(p.startswith('pkg:golang/stdlib@') for p in found)),
        ('Go modules', any(p.startswith('pkg:golang/') and not p.startswith('pkg:golang/stdlib@') for p in found)),
        ('base image OS packages', any(p.startswith('pkg:deb/') for p in found)),
    ]
    missing = [name for name, present in checks if not present]
    if missing:
        raise SbomError('the scan has no packages for: ' + ', '.join(missing))


def bundled_packages(path):
    """The (name, version) of each package that Vite's build.license report names in the bundle."""
    entries = json.loads(Path(path).read_text(encoding='utf-8'))
    if not isinstance(entries, list):
        raise SbomError(f'{path} is not a list of bundled packages')
    return [(entry['name'], entry['version']) for entry in entries]


def lock_name(key, entry):
    """The package name of a lockfile entry: its `name` for an npm alias, else the directory name."""
    return entry.get('name') or key.rpartition('node_modules/')[2]


def frontend_packages(lock, package_json, bundled):
    """The frontend packages that ship: the bundled ones and the package.json dependencies, each matched to its lockfile entry.

    The lockfile dev flags do not decide anything. A bundled package ships whatever its flags say, and a build-only package
    is in neither set. Every bundled package and dependency must be in the lockfile, and the bundle report must not be empty.
    """
    if lock.get('lockfileVersion', 0) < 2:
        raise SbomError('frontend/package-lock.json must be lockfileVersion 2 or newer')
    if not bundled:
        raise SbomError('the frontend bundle report lists no packages')
    entries = lock['packages']
    keys = set()
    for name, version in bundled:
        matches = [key for key, entry in entries.items() if key and lock_name(key, entry) == name and entry.get('version') == version]
        if not matches:
            raise SbomError(f'bundled package {name}@{version} is not in frontend/package-lock.json')
        keys.update(matches)
    for name in package_json.get('dependencies', {}):
        if f'node_modules/{name}' not in entries:
            raise SbomError(f'frontend dependency {name} is not in frontend/package-lock.json')
        keys.add(f'node_modules/{name}')
    packages = []
    for key, entry in entries.items():
        if key not in keys:
            continue
        name = lock_name(key, entry)
        package = {
            'SPDXID': 'SPDXRef-npm-' + re.sub(r'[^A-Za-z0-9.-]', '-', key),
            'name': name,
            'versionInfo': entry['version'],
            'downloadLocation': entry.get('resolved', 'NOASSERTION'),
            'filesAnalyzed': False,
            'licenseConcluded': 'NOASSERTION',
            'licenseDeclared': 'NOASSERTION',
            'copyrightText': 'NOASSERTION',
            'comment': 'Frontend package from the bundle report or a package.json dependency. Source: frontend/package-lock.json.',
            'externalRefs': [
                {
                    'referenceCategory': 'PACKAGE-MANAGER',
                    'referenceType': 'purl',
                    'referenceLocator': f'pkg:npm/{quote(name, safe="/")}@{entry["version"]}',
                }
            ],
        }
        integrity = entry.get('integrity', '')
        if integrity.startswith('sha512-'):
            package['checksums'] = [{'algorithm': 'SHA512', 'checksumValue': base64.b64decode(integrity[len('sha512-') :]).hex()}]
        packages.append(package)
    return packages


def merge(syft, npm, image, index_digest, platform, manifest_digest):
    """Add the frontend packages to the Syft document and bind its root package to the platform manifest digest."""
    if syft.get('spdxVersion') != 'SPDX-2.3':
        raise SbomError(f'Syft wrote {syft.get("spdxVersion")}, expected SPDX-2.3')
    packages = syft.get('packages', [])
    check_image_categories(packages)
    ids = [package['SPDXID'] for package in packages + npm]
    if len(ids) != len(set(ids)):
        raise SbomError('duplicate SPDX identifiers between the scan and the frontend packages')
    described = [
        r['relatedSpdxElement']
        for r in syft.get('relationships', [])
        if r.get('spdxElementId') == 'SPDXRef-DOCUMENT' and r.get('relationshipType') == 'DESCRIBES'
    ]
    if len(described) != 1:
        raise SbomError(f'the scan describes {len(described)} roots, expected exactly one')
    root = described[0]
    root_package = next(package for package in packages if package['SPDXID'] == root)
    # Syft scans the manifest addressed by digest and records that digest on the image root. The binding is checked here,
    # not added again: the root must carry the platform manifest digest as SHA256, or the document is refused.
    if {'algorithm': 'SHA256', 'checksumValue': manifest_digest.removeprefix('sha256:')} not in root_package.get('checksums', []):
        raise SbomError(f'the scan does not record {manifest_digest} on its image root')
    syft['packages'] = packages + npm
    syft.setdefault('relationships', []).extend(
        {'spdxElementId': root, 'relationshipType': 'CONTAINS', 'relatedSpdxElement': package['SPDXID']} for package in npm
    )
    syft['name'] = f'{image}@{manifest_digest} ({platform})'
    syft['comment'] = (
        f'Image {image}. Platform manifest {manifest_digest} ({platform}) of index {index_digest}. '
        'Covers the Go standard library and modules and the base image OS packages (Syft, scanned by '
        'digest), and the frontend packages of the bundle and the package.json dependencies (frontend/package-lock.json). '
        'Not covered: build-only tools, the small runtime helpers that the build tool injects into the bundle, and the '
        'zoneinfo.zip file of the Go toolchain, which is data, not a package.'
    )
    return syft


def generate(image, index_digest, platform, bundle_licenses):
    """Return the SPDX document of PLATFORM and its manifest digest, after every digest and category check passes."""
    if not DIGEST_RE.fullmatch(index_digest):
        raise SbomError(f'{index_digest!r} is not a sha256 digest')
    index_raw = run(['docker', 'buildx', 'imagetools', 'inspect', '--raw', f'{image}@{index_digest}'])
    if sha256_digest(index_raw) != index_digest:
        raise SbomError(f'the index bytes do not hash to {index_digest}')
    manifest_digest = platform_manifest(json.loads(index_raw), platform)
    syft = json.loads(run(['syft', f'registry:{image}@{manifest_digest}', '--platform', platform, '-o', 'spdx-json']))
    lock = json.loads((ROOT / 'frontend' / 'package-lock.json').read_text(encoding='utf-8'))
    package_json = json.loads((ROOT / 'frontend' / 'package.json').read_text(encoding='utf-8'))
    bundled = bundled_packages(bundle_licenses)
    document = merge(syft, frontend_packages(lock, package_json, bundled), image, index_digest, platform, manifest_digest)
    return document, manifest_digest


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('image')
    parser.add_argument('index_digest')
    parser.add_argument('platform')
    parser.add_argument('outfile')
    parser.add_argument('bundle_licenses')
    args = parser.parse_args(argv)
    try:
        if not PLATFORM_RE.fullmatch(args.platform):
            raise SbomError(f'{args.platform!r} is not linux/amd64 or linux/arm64')
        document, manifest_digest = generate(args.image, args.index_digest, args.platform, args.bundle_licenses)
    except (SbomError, KeyError, IndexError, OSError, StopIteration, ValueError) as error:
        print(f'::error::SBOM for {args.platform}: {error}', file=sys.stderr)
        return 1
    Path(args.outfile).write_text(json.dumps(document, indent=2) + '\n', encoding='utf-8')
    print(f'{args.platform}: {len(document["packages"])} packages in {args.outfile}', file=sys.stderr)
    print(manifest_digest)
    return 0


if __name__ == '__main__':
    sys.exit(main())
