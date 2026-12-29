#!/usr/bin/env python3
"""Offline tests for the per-platform SBOM of a release (scripts/release-sbom.py).

The cases merge small synthetic Syft documents with the frontend files of this checkout, and check that a missing
category, a wrong digest or a bundled package that the lockfile does not have stops the merge. No network, Docker or
Syft is needed.
"""

import importlib.util
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('release_sbom', ROOT / 'scripts' / 'release-sbom.py')
assert SPEC is not None and SPEC.loader is not None
sbom = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(sbom)

IMAGE = 'ghcr.io/bigtcze/tendo'
INDEX = 'sha256:' + '1' * 64
MANIFEST = 'sha256:' + '2' * 64
PLATFORM = 'linux/amd64'
ROOT_ID = 'SPDXRef-DocumentRoot-Image-tendo'


def purl_package(spdx_id, purl):
    return {
        'SPDXID': spdx_id,
        'name': purl.split('/')[-1],
        'externalRefs': [{'referenceCategory': 'PACKAGE-MANAGER', 'referenceType': 'purl', 'referenceLocator': purl}],
    }


def scan(*purls, digest=MANIFEST):
    """A Syft-shaped SPDX document: an image root that records the scanned digest, plus one package per purl."""
    packages = [{'SPDXID': ROOT_ID, 'name': IMAGE, 'checksums': [{'algorithm': 'SHA256', 'checksumValue': digest.removeprefix('sha256:')}]}]
    packages += [purl_package(f'SPDXRef-Package-{i}', purl) for i, purl in enumerate(purls)]
    describes = {'spdxElementId': 'SPDXRef-DOCUMENT', 'relatedSpdxElement': ROOT_ID, 'relationshipType': 'DESCRIBES'}
    return {'spdxVersion': 'SPDX-2.3', 'packages': packages, 'relationships': [describes]}


COMPLETE = scan('pkg:golang/stdlib@1.27.5', 'pkg:golang/github.com/go-chi/chi/v5@v5.5.0', 'pkg:deb/debian/libc6@2.41')
# A synthetic frontend, so the cases do not depend on the versions of the live lockfile. Renovate can move any
# dependency and the cases below keep passing. The live lockfile is checked only for names, in one case.
FRONTEND_LOCK = {
    'lockfileVersion': 3,
    'packages': {
        '': {'name': 'tendo-frontend'},
        'node_modules/react': {'version': '1.0.0', 'resolved': 'https://example.invalid/react.tgz'},
        'node_modules/scheduler': {'version': '2.0.0', 'resolved': 'https://example.invalid/scheduler.tgz'},
        'node_modules/tailwindcss': {'version': '3.0.0', 'resolved': 'https://example.invalid/tailwindcss.tgz'},
        'node_modules/vite': {'version': '4.0.0', 'dev': True, 'resolved': 'https://example.invalid/vite.tgz'},
        'node_modules/cookie-es': {'version': '5.0.0', 'resolved': 'https://example.invalid/cookie-es.tgz'},
    },
}
FRONTEND_PACKAGE_JSON = {'dependencies': {'react': '^1.0.0', 'tailwindcss': '^3.0.0'}, 'devDependencies': {'vite': '^4.0.0'}}
# Vite's build.license report of the synthetic bundle: react and scheduler are in the bundle. Scheduler is not a
# direct dependency, so it can only be listed through the report.
BUNDLED = [('react', '1.0.0'), ('scheduler', '2.0.0')]


def frontend():
    return json.loads(json.dumps(FRONTEND_LOCK)), json.loads(json.dumps(FRONTEND_PACKAGE_JSON))


class ReleaseSbom(unittest.TestCase):
    def merged(self, syft=None, npm=None):
        if npm is None:
            npm = sbom.frontend_packages(*frontend(), BUNDLED)
        return sbom.merge(syft or json.loads(json.dumps(COMPLETE)), npm, IMAGE, INDEX, PLATFORM, MANIFEST)

    def test_complete_scan_merges_frontend_and_binds_the_platform_digest(self):
        document = self.merged()
        names = {package['name'] for package in document['packages']}
        self.assertIn('tailwindcss', names, 'a package.json dependency must be listed, even if the bundle report omits it')
        self.assertIn('react', names, 'a bundled package must be listed')
        self.assertIn('scheduler', names, 'a bundled package that is not a direct dependency must be listed')
        self.assertNotIn('vite', names, 'a build-only tool is neither bundled nor a dependency, so it must not be listed')
        self.assertNotIn('cookie-es', names, 'a lockfile package that is neither bundled nor a dependency must not be listed')
        frontend_ids = {p['SPDXID'] for p in document['packages'] if p['SPDXID'].startswith('SPDXRef-npm-')}
        contained = {r['relatedSpdxElement'] for r in document['relationships'] if r['relationshipType'] == 'CONTAINS'}
        self.assertEqual(frontend_ids, contained, 'every frontend package must be related to the image root')

    def test_live_lockfile_names_every_direct_dependency(self):
        # Names only, so a version bump keeps this passing. Fails if package.json lists a dependency the lockfile lacks.
        lock = json.loads((ROOT / 'frontend' / 'package-lock.json').read_text(encoding='utf-8'))
        package_json = json.loads((ROOT / 'frontend' / 'package.json').read_text(encoding='utf-8'))
        for name in package_json.get('dependencies', {}):
            self.assertIn(f'node_modules/{name}', lock['packages'], f'{name} is a dependency but not in the lockfile')

    def test_missing_category_fails_closed(self):
        for name, purls in {
            'Go standard library': ('pkg:golang/github.com/go-chi/chi/v5@v5.5.0', 'pkg:deb/debian/libc6@2.41'),
            'Go modules': ('pkg:golang/stdlib@1.27.5', 'pkg:deb/debian/libc6@2.41'),
            'base image OS packages': ('pkg:golang/stdlib@1.27.5', 'pkg:golang/github.com/go-chi/chi/v5@v5.5.0'),
        }.items():
            with self.subTest(name), self.assertRaisesRegex(sbom.SbomError, f'no packages for: {name}'):
                self.merged(scan(*purls))

    def test_bundled_package_that_the_lockfile_marks_dev_is_listed(self):
        lock, package_json = frontend()
        lock['packages']['node_modules/react']['dev'] = True
        names = {package['name'] for package in sbom.frontend_packages(lock, package_json, BUNDLED)}
        self.assertIn('react', names, 'the bundle contains react, so it ships whatever the lockfile flags it as')

    def test_bundled_npm_alias_is_matched_by_its_package_name(self):
        # An alias installs under its directory name; the bundle report names the package it really is.
        lock, package_json = frontend()
        del lock['packages']['node_modules/scheduler']
        lock['packages']['node_modules/scheduler-alias'] = {'name': 'scheduler', 'version': '2.0.0', 'resolved': 'x'}
        names = {package['name'] for package in sbom.frontend_packages(lock, package_json, [('scheduler', '2.0.0')])}
        self.assertIn('scheduler', names, 'the alias entry is the bundled scheduler, so it must be listed under its real name')

    def test_missing_frontend_entry_or_empty_bundle_report_fails_closed(self):
        lock, package_json = frontend()
        del lock['packages']['node_modules/react']
        with self.subTest('bundled package not in the lockfile'), self.assertRaisesRegex(sbom.SbomError, 'react@1.0.0 is not in'):
            sbom.frontend_packages(lock, package_json, BUNDLED)
        lock, package_json = frontend()
        del lock['packages']['node_modules/tailwindcss']
        with self.subTest('dependency not in the lockfile'), self.assertRaisesRegex(sbom.SbomError, 'tailwindcss is not in'):
            sbom.frontend_packages(lock, package_json, BUNDLED)
        with self.subTest('empty bundle report'), self.assertRaisesRegex(sbom.SbomError, 'lists no packages'):
            sbom.frontend_packages(*frontend(), [])

    def test_scan_of_another_digest_is_refused(self):
        with self.assertRaisesRegex(sbom.SbomError, 'does not record'):
            self.merged(
                scan(
                    'pkg:golang/stdlib@1.27.5',
                    'pkg:golang/github.com/go-chi/chi/v5@v5.5.0',
                    'pkg:deb/debian/libc6@2.41',
                    digest='sha256:' + '9' * 64,
                )
            )

    def test_scan_with_another_spdx_version_is_refused(self):
        syft = json.loads(json.dumps(COMPLETE))
        syft['spdxVersion'] = 'SPDX-2.2'
        with self.assertRaisesRegex(sbom.SbomError, 'expected SPDX-2.3'):
            self.merged(syft)

    def test_platform_manifest_must_be_exactly_one_entry(self):
        index = {
            'manifests': [
                {'digest': MANIFEST, 'platform': {'os': 'linux', 'architecture': 'amd64'}},
                {'digest': 'sha256:' + '3' * 64, 'platform': {'os': 'linux', 'architecture': 'arm64'}},
                {'digest': 'sha256:' + '4' * 64, 'platform': {'os': 'linux', 'architecture': 'amd64'}},
            ]
        }
        self.assertEqual(sbom.platform_manifest(index, 'linux/arm64'), 'sha256:' + '3' * 64)
        with self.assertRaisesRegex(sbom.SbomError, 'lists 2 manifests for linux/amd64'):
            sbom.platform_manifest(index, 'linux/amd64')
        with self.assertRaisesRegex(sbom.SbomError, 'lists 0 manifests'):
            sbom.platform_manifest({'manifests': []}, 'linux/amd64')


if __name__ == '__main__':
    unittest.main()
