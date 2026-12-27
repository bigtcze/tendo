#!/usr/bin/env python3
"""Offline tests for scripts/latest-release.py. No network: `gh` is replaced by a fake on PATH."""
import importlib.util
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts' / 'latest-release.py'
spec = importlib.util.spec_from_file_location('latest_release', SCRIPT)
assert spec is not None and spec.loader is not None
latest = importlib.util.module_from_spec(spec)
spec.loader.exec_module(latest)


def release(tag, assets=('compose.yaml', 'example.env'), draft=False, prerelease=False):
    return {'tag_name': tag, 'draft': draft, 'prerelease': prerelease, 'assets': [{'name': name} for name in assets]}


CURRENT = [[release('v5.4.0'), release('v5.3.0'), release('v5.2.0'), release('v5.1.1'), release('v5.0.0'),
            release('v4.0.0'), release('v3.0.0'), release('v2.1.0'), release('v2.0.0'), release('v1.0.0')]]


class Selection(unittest.TestCase):
    def pick(self, pages):
        return latest.resolve(latest.releases_from(pages))

    def test_current_listing_selects_v5_4_0(self):
        self.assertEqual(self.pick(CURRENT), 'v5.4.0')

    def test_a_later_release_moves_the_selection(self):
        self.assertEqual(self.pick(CURRENT + [[release('v5.5.0')]]), 'v5.5.0')

    def test_semver_is_numeric_not_lexical(self):
        self.assertEqual(self.pick([[release('v5.9.0'), release('v5.10.0')]]), 'v5.10.0')
        self.assertEqual(self.pick([[release('v9.0.0'), release('v10.0.0')]]), 'v10.0.0')

    def test_drafts_prereleases_and_other_tags_are_ignored(self):
        pages = [[release('v5.4.0'), release('v6.0.0', draft=True), release('v5.9.0', prerelease=True),
                  release('v5.8.0-rc.1'), release('v5.7'), release('release-5.6.0'), release('v5.5.0-beta'),
                  release('nightly')]]
        self.assertEqual(self.pick(pages), 'v5.4.0')

    def test_pages_are_all_read(self):
        pages = [[release('v5.0.0')], [release('v5.4.0')], [release('v5.1.0')]]
        self.assertEqual(self.pick(pages), 'v5.4.0')

    def test_no_stable_release_fails(self):
        for pages in ([], [[]], [[release('v6.0.0', draft=True), release('v5.9.0', prerelease=True)]]):
            with self.subTest(pages=pages), self.assertRaises(latest.ResolveError) as caught:
                self.pick(pages)
            self.assertIn('no published stable vX.Y.Z release', str(caught.exception))

    def test_selected_release_without_compose_fails_and_never_falls_back(self):
        pages = [[release('v5.4.0', assets=('example.env',)), release('v5.3.0')]]
        with self.assertRaises(latest.ResolveError) as caught:
            self.pick(pages)
        self.assertIn('v5.4.0 has no compose.yaml asset', str(caught.exception))

    def test_malformed_listing_fails(self):
        bad = (
            [release('v5.4.0')],  # not pages
            [['v5.4.0']],  # release is not an object
            [[{'draft': False, 'prerelease': False, 'assets': []}]],  # no tag_name
            [[{'tag_name': 'v5.4.0', 'draft': 'no', 'prerelease': False, 'assets': []}]],  # draft is not a bool
            [[{'tag_name': 'v5.4.0', 'draft': False, 'prerelease': False}]],  # no assets
        )
        for pages in bad:
            with self.subTest(pages=pages), self.assertRaises(latest.ResolveError) as caught:
                self.pick(pages)
            self.assertIn('unexpected release listing', str(caught.exception))


class Cli(unittest.TestCase):
    def run_with_fake_gh(self, behaviour):
        """Runs the script with a fake `gh` that prints `output`, fails with `stderr`, or exits `status`."""
        with tempfile.TemporaryDirectory() as directory:
            fake_bin = Path(directory) / 'bin'
            fake_bin.mkdir()
            gh = fake_bin / 'gh'
            gh.write_text(
                '#!/bin/sh\n'
                'case "$*" in *"repos/bigtcze/tendo/releases"*) ;; *) echo "wrong endpoint: $*" >&2; exit 9;; esac\n'
                f'{behaviour}\n', encoding='utf-8')
            gh.chmod(gh.stat().st_mode | stat.S_IXUSR)
            env = {**os.environ, 'PATH': f'{fake_bin}{os.pathsep}{os.environ["PATH"]}'}
            env.pop('GITHUB_REPOSITORY', None)
            return subprocess.run([sys.executable, str(SCRIPT)], env=env, capture_output=True, text=True,
                                  check=False, timeout=60)

    def test_prints_the_selected_tag(self):
        payload = json.dumps(CURRENT)
        result = self.run_with_fake_gh(f"cat <<'JSON'\n{payload}\nJSON")
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, 'v5.4.0\n', ''))

    def test_gh_failure_is_reported(self):
        result = self.run_with_fake_gh('echo "HTTP 503: unavailable" >&2; exit 1')
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, '')
        self.assertIn('cannot list releases of bigtcze/tendo: HTTP 503: unavailable', result.stderr)

    def test_non_json_output_is_reported(self):
        result = self.run_with_fake_gh('echo "<html>"')
        self.assertEqual(result.returncode, 1)
        self.assertIn('release listing is not JSON', result.stderr)

    def test_missing_compose_is_reported_without_stdout(self):
        payload = json.dumps([[release('v5.4.0', assets=())]])
        result = self.run_with_fake_gh(f"cat <<'JSON'\n{payload}\nJSON")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, '')
        self.assertIn('v5.4.0 has no compose.yaml asset', result.stderr)


class UpgradeSmokeSourceSelection(unittest.TestCase):
    """Runs the real upgrade-smoke.sh up to its first Docker or download step, with fake gh, curl and docker."""

    def run_smoke(self, gh_behaviour, extra_env=None, attest_behaviour='exit 0'):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            fake_bin, scratch, calls = base / 'bin', base / 'tmp', base / 'calls.log'
            fake_bin.mkdir()
            scratch.mkdir()
            fakes = {
                # gh serves the release listing; `gh attestation verify` succeeds unless the test says otherwise.
                'gh': (f'#!/bin/sh\ncase "$1" in attestation) echo "gh $*" >> "{calls}"; {attest_behaviour} ;;\n'
                       f'*) {gh_behaviour}\n;; esac\n'),
                # curl records the URL and writes a minimal Compose file for the -o target, so the smoke reaches its
                # attestation checks; the Docker calls that follow are the fake docker's and end the smoke.
                'curl': (f'#!/bin/sh\necho "curl $*" >> "{calls}"\n'
                         'out=\nwhile [ $# -gt 0 ]; do if [ "$1" = -o ]; then out=$2; shift; fi; shift; done\n'
                         'if [ -n "$out" ]; then printf "services:\\n  postgres:\\n    image: postgres:19.0-bookworm\\n" > "$out"; fi\n'
                         'exit 0\n'),
                'docker': f'#!/bin/sh\necho "docker $*" >> "{calls}"\nexit 0\n',
            }
            for tool, body in fakes.items():
                fake = fake_bin / tool
                fake.write_text(body, encoding='utf-8')
                fake.chmod(0o755)
            # The smoke's own python3 is the interpreter running these tests, wherever it is installed.
            env = {'PATH': f'{fake_bin}:{Path(sys.executable).parent}:/usr/bin:/bin', 'HOME': directory, 'TMPDIR': str(scratch)}
            env.update(extra_env or {})
            result = subprocess.run(['bash', str(ROOT / 'scripts' / 'upgrade-smoke.sh')], env=env,
                                    capture_output=True, text=True, check=False, timeout=60)
            log = calls.read_text(encoding='utf-8') if calls.exists() else ''
            return result, log

    def test_resolved_release_compose_file_is_requested(self):
        listing = json.dumps(CURRENT)
        gh = f"cat <<'JSON'\n{listing}\nJSON"
        result, log = self.run_smoke(gh)
        self.assertIn('Upgrade source v5.4.0 (newest published stable release)', result.stdout)
        self.assertIn('https://github.com/bigtcze/tendo/releases/download/v5.4.0/compose.yaml', log)
        self.assertNotIn('releases/download/v5.3.0', log)
        # The fake docker ends the smoke after the attestation checks; this test only covers which file was requested.
        self.assertNotEqual(result.returncode, 0)

    def test_a_later_release_is_the_next_source(self):
        listing = json.dumps([[release('v5.5.0'), release('v5.4.0')]])
        gh = f"cat <<'JSON'\n{listing}\nJSON"
        result, log = self.run_smoke(gh)
        self.assertIn('Upgrade source v5.5.0 (newest published stable release)', result.stdout)
        self.assertIn('releases/download/v5.5.0/compose.yaml', log)

    def test_explicit_source_overrides_resolution(self):
        result, log = self.run_smoke('echo "gh must not be called" >&2; exit 9', {'TENDO_UPGRADE_FROM': 'v5.0.0'})
        self.assertIn('Upgrade source v5.0.0 (from TENDO_UPGRADE_FROM)', result.stdout)
        self.assertIn('releases/download/v5.0.0/compose.yaml', log)
        self.assertNotIn('gh must not be called', result.stderr)

    def test_resolution_failure_stops_before_docker(self):
        result, log = self.run_smoke('echo "HTTP 503" >&2; exit 1')
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('Could not resolve the newest published release', result.stderr)
        self.assertEqual(log, '')  # the guard skips the cleanup trap's `down`: no docker, no curl at all

    def test_no_stable_release_stops_before_docker(self):
        listing = json.dumps([[release('v6.0.0', draft=True)]])
        result, log = self.run_smoke(f"cat <<'JSON'\n{listing}\nJSON")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('no published stable vX.Y.Z release', result.stderr)
        self.assertEqual(log, '')

    def test_unverified_source_compose_stops_before_docker(self):
        listing = json.dumps(CURRENT)
        result, log = self.run_smoke(f"cat <<'JSON'\n{listing}\nJSON", attest_behaviour='echo "no match" >&2; exit 1')
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('has no valid build provenance', result.stderr)
        self.assertIn('gh attestation verify', log)
        self.assertNotIn('docker', log)

    def test_unverified_source_image_stops_before_docker(self):
        listing = json.dumps(CURRENT)
        # Only the image check fails: the compose file verifies, so the smoke reaches the image check before Docker.
        attest = 'case "$*" in *oci://*) echo "no match" >&2; exit 1 ;; *) exit 0 ;; esac'
        result, log = self.run_smoke(f"cat <<'JSON'\n{listing}\nJSON", attest_behaviour=attest)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('image has no valid build provenance', result.stderr)
        self.assertNotIn('docker', log)

    def test_source_artifacts_are_verified_with_the_release_identity(self):
        listing = json.dumps(CURRENT)
        result, log = self.run_smoke(f"cat <<'JSON'\n{listing}\nJSON")
        self.assertIn('gh attestation verify', log)
        self.assertIn('--signer-workflow bigtcze/tendo/.github/workflows/release.yml', log)
        self.assertIn('--source-ref refs/tags/v5.4.0', log)
        self.assertIn('oci://ghcr.io/bigtcze/tendo:v5.4.0', log)
        self.assertLess(log.index('gh attestation verify'), log.index('docker'))

    def test_older_than_v5_explicit_source_is_refused_before_docker(self):
        result, log = self.run_smoke('exit 9', {'TENDO_UPGRADE_FROM': 'v4.0.0'})
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn('older than v5.0.0', result.stderr)
        self.assertEqual(log, '')


if __name__ == '__main__':
    unittest.main()
