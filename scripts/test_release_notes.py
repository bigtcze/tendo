#!/usr/bin/env python3
"""Offline tests for the release notes of an annotated tag (scripts/release-notes.py).

Each case builds a throwaway git repository with real tags, so nothing depends on global git configuration.
No network, Docker or GitHub access.
"""
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts' / 'release-notes.py'
GIT = ['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
       '-c', 'tag.gpgSign=false', '-c', 'commit.gpgSign=false']

# Multiline notes with content that must never be interpreted: a bare EOF line, command substitution, backticks,
# a GitHub expression and Markdown headings. The tag stores these bytes exactly (--cleanup=verbatim).
VALID = '''# v9.9.9

## Highlights

- Shipped a fix; the notes stay verbatim.

## Security

- Fixed GO-2026-0001 in the Go toolchain.

EOF
$(echo injected) `backticks` ${{ github.token }}
'''


def git(repo, *args):
    return subprocess.run([*GIT, '-C', str(repo), *args], check=True, capture_output=True).stdout


class ReleaseNotes(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.repo = Path(directory.name)
        git(self.repo, 'init', '-q')
        git(self.repo, 'commit', '-q', '--allow-empty', '-m', 'release')
        self.sha = git(self.repo, 'rev-parse', 'HEAD').decode().strip()

    def annotate(self, tag, message):
        path = self.repo / 'message.txt'
        path.write_text(message, encoding='utf-8')
        git(self.repo, 'tag', '-a', '--cleanup=verbatim', '-F', str(path), tag)

    def run_script(self, tag, sha=None):
        outfile = self.repo / 'notes.md'
        env = {**os.environ, 'GITHUB_SHA': self.sha if sha is None else sha}
        result = subprocess.run([sys.executable, str(SCRIPT), tag, str(outfile)], cwd=self.repo, env=env,
                                capture_output=True, text=True)
        return result, outfile

    def assertPublishes(self, tag, expected):
        result, outfile = self.run_script(tag)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(outfile.read_bytes(), expected.encode())

    def assertRefused(self, tag, message, sha=None):
        result, outfile = self.run_script(tag, sha)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('::error::', result.stderr)
        self.assertIn(message, result.stderr)
        self.assertFalse(outfile.exists(), 'nothing may be written for a refused tag')

    def test_valid_annotated_tag_publishes_multiline_notes_verbatim(self):
        self.annotate('v9.9.9', VALID)
        self.assertPublishes('v9.9.9', VALID)

    def test_signature_block_is_not_published(self):
        self.annotate('v9.9.9', 'Tendo v9.9.9 notes\n\n- Fixed a bug.\n\n'
                                '-----BEGIN PGP SIGNATURE-----\n\nfake\n-----END PGP SIGNATURE-----\n')
        self.assertPublishes('v9.9.9', 'Tendo v9.9.9 notes\n\n- Fixed a bug.\n')

    def test_empty_placeholder_and_boilerplate_messages_are_refused(self):
        cases = [
            ('empty message', ''),
            ('heading only', '# v9.9.9\n'),
            ('version title and links only',
             'Tendo v9.9.9\n\n<!-- generated -->\nFull Changelog: https://github.com/bigtcze/tendo/compare/v9.9.8...v9.9.9\n'),
            ('TBD placeholder', '# v9.9.9\n\nTBD\n'),
            ('release notes placeholder', 'Release notes\n'),
        ]
        for name, message in cases:
            with self.subTest(name):
                self.annotate('v9.9.9', message)
                self.assertRefused('v9.9.9', 'no meaningful release notes')
                git(self.repo, 'tag', '-d', 'v9.9.9')

    def test_non_stable_tag_names_are_refused(self):
        for tag in ('v9.9.9-rc.1', 'v09.9.9', '9.9.9'):
            with self.subTest(tag):
                self.annotate(tag, VALID)
                self.assertRefused(tag, 'not a stable vX.Y.Z tag')
                git(self.repo, 'tag', '-d', tag)

    def test_lightweight_tag_is_refused(self):
        git(self.repo, 'tag', 'v9.9.9')
        self.assertRefused('v9.9.9', 'not an annotated tag')

    def test_missing_tag_is_refused(self):
        self.assertRefused('v9.9.9', 'does not exist')

    def test_tag_on_another_commit_is_refused(self):
        self.annotate('v9.9.9', VALID)
        self.assertRefused('v9.9.9', 'not GITHUB_SHA', sha='0' * 40)


if __name__ == '__main__':
    unittest.main()
