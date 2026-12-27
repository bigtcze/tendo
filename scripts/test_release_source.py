#!/usr/bin/env python3
"""Offline tests for the source archive of a release tag (scripts/release-source.sh).

Each case builds a throwaway git repository with real tags, so nothing depends on global git configuration.
No network, Docker or GitHub access.
"""
import gzip
import subprocess
import tarfile
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts' / 'release-source.sh'
GIT = ['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
       '-c', 'tag.gpgSign=false', '-c', 'commit.gpgSign=false']
TAG = 'v9.9.9'


def git(repo, *args):
    return subprocess.run([*GIT, '-C', str(repo), *args], check=True, capture_output=True).stdout


class ReleaseSource(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.repo = Path(directory.name) / 'repo'
        self.out = Path(directory.name) / 'out'
        self.archive = self.out / f'tendo-{TAG}-source.tar.gz'
        self.repo.mkdir()
        git(self.repo, 'init', '-q')
        (self.repo / 'app.txt').write_text('released content\n', encoding='utf-8')
        (self.repo / 'docs').mkdir()
        (self.repo / 'docs' / 'notes.md').write_text('# notes\n', encoding='utf-8')
        git(self.repo, 'add', '.')
        git(self.repo, 'commit', '-q', '-m', 'release')
        self.sha = git(self.repo, 'rev-parse', 'HEAD').decode().strip()
        git(self.repo, 'tag', '-a', '-m', f'# {TAG}\n\nNotes.', TAG)

    def run_script(self, tag=TAG, expected=None):
        expected = self.sha if expected is None else expected
        return subprocess.run(['bash', str(SCRIPT), tag, expected, str(self.out)], cwd=self.repo,
                              capture_output=True, text=True)

    def test_archive_holds_exactly_the_tag_tree_and_embeds_its_commit(self):
        # Working-tree edits, an untracked file and a commit after the tag must not reach the archive.
        (self.repo / 'app.txt').write_text('uncommitted edit\n', encoding='utf-8')
        (self.repo / 'untracked.txt').write_text('not released\n', encoding='utf-8')
        (self.repo / 'later.txt').write_text('later\n', encoding='utf-8')
        git(self.repo, 'add', 'later.txt')
        git(self.repo, 'commit', '-q', '-m', 'after the tag')

        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)

        with tarfile.open(self.archive, 'r:gz') as archive:
            members = {}
            for member in archive.getmembers():
                if member.isfile():
                    extracted = archive.extractfile(member)
                    assert extracted is not None
                    members[member.name] = extracted.read()
        tree = git(self.repo, 'ls-tree', '-r', '--name-only', TAG).decode().split()
        self.assertEqual(sorted(members), sorted(f'tendo-{TAG}/{name}' for name in tree))
        for name in tree:
            self.assertEqual(members[f'tendo-{TAG}/{name}'], git(self.repo, 'show', f'{TAG}:{name}'), name)

        with gzip.open(self.archive) as tar_stream:
            tar_bytes = tar_stream.read()
        embedded = subprocess.run(['git', 'get-tar-commit-id'], input=tar_bytes, capture_output=True, check=True)
        self.assertEqual(embedded.stdout.decode().strip(), self.sha)

    def test_tag_on_another_commit_is_refused_without_an_archive(self):
        result = self.run_script(expected='0' * 40)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('::error::', result.stderr)
        self.assertIn('not the expected commit', result.stderr)
        self.assertFalse(self.out.exists(), 'nothing may be written for a tag on another commit')

    def test_missing_tag_is_refused_without_an_archive(self):
        result = self.run_script(tag='v8.8.8')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('::error::', result.stderr)
        self.assertIn('does not exist', result.stderr)
        self.assertFalse(self.out.exists(), 'nothing may be written for a missing tag')

    def test_tag_name_is_validated_and_never_evaluated(self):
        injected = 'v9.9.9;touch injected'
        result = self.run_script(tag=injected)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('not a stable vX.Y.Z tag', result.stderr)
        self.assertFalse(self.out.exists(), 'nothing may be written for a refused tag')
        self.assertFalse((self.repo / 'injected').exists(), 'the tag name must never be evaluated')


if __name__ == '__main__':
    unittest.main()
