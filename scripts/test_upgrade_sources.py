#!/usr/bin/env python3
"""Offline tests for the published upgrade-source policy (scripts/upgrade-sources.py).

No network, Docker or GitHub access: release listings are fixtures.
"""
import importlib.util
import json
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts' / 'upgrade-sources.py'
spec = importlib.util.spec_from_file_location('upgrade_sources', SCRIPT)
sources = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sources)

HEADER = '# version\tlast_migration\tci\n'
VALID = HEADER + 'v1.0.0\t14\trelease\nv2.1.0\t16\trelease\nv4.0.0\t20\trequired\n'


def release(tag, assets=('compose.yaml', 'example.env'), draft=False, prerelease=False):
    return {'tag_name': tag, 'draft': draft, 'prerelease': prerelease, 'assets': [{'name': name} for name in assets]}


class Workspace:
    """A throwaway table, workflow and migration directory."""

    def __init__(self, table=VALID, workflow_sources=('v4.0.0',), migrations=(14, 16, 20, 33)):
        self.dir = tempfile.TemporaryDirectory()
        base = Path(self.dir.name)
        self.table = base / 'upgrade-sources.tsv'
        self.table.write_text(table, encoding='utf-8')
        self.workflow = base / 'required.yml'
        entries = ''.join(f'          - smoke: upgrade-smoke\n            from: {version}\n            timeout: 900\n'
                          for version in workflow_sources)
        # A differently named smoke with a `from:` must not count as an upgrade-smoke source.
        decoy = '          - smoke: upgrade-smoke-other\n            from: v1.0.0\n'
        self.workflow.write_text('    strategy:\n      matrix:\n        include:\n          - smoke: setup-smoke\n'
                                 + decoy + entries + '          - smoke: quickstart-smoke\n', encoding='utf-8')
        self.migrations = base / 'migrations'
        self.migrations.mkdir()
        for number in migrations:
            (self.migrations / f'{number:03d}_step.sql').write_text('SELECT 1;\n', encoding='utf-8')

    def check(self):
        return sources.check(self.table, self.workflow, self.migrations)

    def close(self):
        self.dir.cleanup()


class TableValidation(unittest.TestCase):
    def rejects(self, table, message):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'table.tsv'
            path.write_text(table, encoding='utf-8')
            with self.assertRaises(sources.SourceError) as caught:
                sources.load(path)
        self.assertIn(message, str(caught.exception))

    def test_valid_table_lists_sources_by_lane(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'table.tsv'
            path.write_text(VALID, encoding='utf-8')
            rows = sources.load(path)
        self.assertEqual(sources.select(rows, 'all'), ['v1.0.0', 'v2.1.0', 'v4.0.0'])
        self.assertEqual(sources.select(rows, 'required'), ['v4.0.0'])
        self.assertEqual(sources.select(rows, 'release'), ['v1.0.0', 'v2.1.0'])

    def test_empty_table_is_refused(self):
        self.rejects(HEADER, 'no upgrade sources listed')

    def test_malformed_rows_are_refused(self):
        self.rejects(HEADER + 'v4.0.0 20 required\n', 'expected 3 tab-separated fields')
        self.rejects(HEADER + 'v4.0\t20\trequired\n', 'not a vX.Y.Z release version')
        self.rejects(HEADER + 'v4.0.0\ttwenty\trequired\n', 'last_migration must be a positive integer')
        self.rejects(HEADER + 'v4.0.0\t20\tnightly\n', 'ci must be one of')

    def test_duplicate_and_unordered_versions_are_refused(self):
        self.rejects(HEADER + 'v4.0.0\t20\trelease\nv4.0.0\t20\trequired\n', 'duplicate version v4.0.0')
        self.rejects(HEADER + 'v4.0.0\t20\trelease\nv1.0.0\t14\trequired\n', 'oldest first')
        # Numeric, not lexical, version order: v10 is newer than v9.
        self.rejects(HEADER + 'v10.0.0\t40\trelease\nv9.0.0\t30\trequired\n', 'oldest first')

    def test_migration_ledger_cannot_go_backwards(self):
        self.rejects(HEADER + 'v1.0.0\t20\trelease\nv2.0.0\t14\trequired\n', 'older than v1.0.0')

    def test_exactly_the_newest_source_is_required(self):
        self.rejects(HEADER + 'v1.0.0\t14\trelease\nv4.0.0\t20\trelease\n', 'found none')
        self.rejects(HEADER + 'v1.0.0\t14\trequired\nv4.0.0\t20\trelease\n', "found ['v1.0.0']")
        self.rejects(HEADER + 'v1.0.0\t14\trequired\nv4.0.0\t20\trequired\n', "found ['v1.0.0', 'v4.0.0']")


class CheckoutConsistency(unittest.TestCase):
    def test_consistent_workspace_passes(self):
        workspace = Workspace()
        self.addCleanup(workspace.close)
        self.assertEqual(len(workspace.check()), 3)

    def test_required_workflow_must_run_exactly_the_required_sources(self):
        for workflow_sources in ((), ('v1.0.0',), ('v1.0.0', 'v4.0.0'), ('v4.0.0', 'v4.0.0')):
            with self.subTest(workflow_sources=workflow_sources):
                workspace = Workspace(workflow_sources=workflow_sources)
                self.addCleanup(workspace.close)
                with self.assertRaises(sources.SourceError) as caught:
                    workspace.check()
                self.assertIn('must equal the ci=required sources', str(caught.exception))

    def test_checkout_older_than_a_source_is_refused(self):
        workspace = Workspace(migrations=(14, 16))
        self.addCleanup(workspace.close)
        with self.assertRaises(sources.SourceError) as caught:
            workspace.check()
        self.assertIn('older than a listed source release (20)', str(caught.exception))

    def test_repository_table_matches_this_checkout(self):
        rows = sources.check()
        self.assertEqual(sources.select(rows, 'required'), sources.workflow_upgrade_sources())
        # Every listed source runs in release qualification; the PR lane is a subset, never extra coverage.
        self.assertEqual(sources.select(rows, 'all'), [row[0] for row in rows])


class PublishedCoverage(unittest.TestCase):
    def setUp(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'table.tsv'
            path.write_text(VALID, encoding='utf-8')
            self.rows = sources.load(path)
        self.published = [release('v1.0.0'), release('v2.1.0'), release('v4.0.0')]

    def refused(self, releases, message):
        with self.assertRaises(sources.SourceError) as caught:
            sources.check_published(self.rows, releases)
        self.assertIn(message, str(caught.exception))

    def test_complete_coverage_passes(self):
        self.assertEqual(sources.check_published(self.rows, self.published), ['v1.0.0', 'v2.1.0', 'v4.0.0'])

    def test_drafts_and_prereleases_are_not_sources(self):
        extra = self.published + [release('v5.0.0', draft=True), release('v4.1.0', prerelease=True)]
        self.assertEqual(sources.check_published(self.rows, extra), ['v1.0.0', 'v2.1.0', 'v4.0.0'])

    def test_unlisted_published_release_fails_closed(self):
        self.refused(self.published + [release('v2.0.0')], 'missing from the upgrade source table: v2.0.0')

    def test_new_release_must_become_the_required_source(self):
        self.refused(self.published + [release('v5.0.0')], 'missing from the upgrade source table: v5.0.0')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'table.tsv'
            path.write_text(HEADER + 'v1.0.0\t14\trelease\nv2.1.0\t16\trelease\nv4.0.0\t20\trelease\nv5.0.0\t33\trequired\n',
                            encoding='utf-8')
            rows = sources.load(path)
        with self.assertRaises(sources.SourceError) as caught:
            sources.check_published(rows, self.published)
        self.assertIn('not published releases: v5.0.0', str(caught.exception))

    def test_listed_but_unpublished_source_fails_closed(self):
        self.refused([release('v1.0.0'), release('v4.0.0')], 'not published releases: v2.1.0')

    def test_missing_compose_asset_fails_closed(self):
        self.refused([release('v1.0.0', assets=('example.env',)), release('v2.1.0'), release('v4.0.0')],
                     'v1.0.0 has no compose.yaml asset')

    def test_gh_release_listing_shape_is_checked(self):
        def listing(stdout):
            completed = subprocess.CompletedProcess([], 0, stdout=stdout, stderr='')
            with mock.patch.object(sources.subprocess, 'run', return_value=completed):
                return sources.fetch_releases()
        pages = [[release('v1.0.0')], [release('v4.0.0')]]
        self.assertEqual([item['tag_name'] for item in listing(json.dumps(pages))], ['v1.0.0', 'v4.0.0'])
        for bad in ('not json', json.dumps([release('v4.0.0')]), json.dumps({'tag_name': 'v4.0.0'}), json.dumps([['v4.0.0']])):
            with self.subTest(bad=bad), self.assertRaises(sources.SourceError) as caught:
                listing(bad)
            self.assertIn('unexpected release listing from gh', str(caught.exception))

    def test_no_published_release_fails_closed(self):
        self.refused([], 'no published releases found')
        self.refused([release('v4.0.0', draft=True)], 'no published releases found')


class CommandLine(unittest.TestCase):
    def run_cli(self, *args):
        return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True, check=False)

    def test_last_migration_for_listed_and_unlisted_sources(self):
        listed = self.run_cli('last-migration', 'v4.0.0')
        self.assertEqual((listed.returncode, listed.stdout.strip()), (0, '20'))
        unlisted = self.run_cli('last-migration', 'v0.9.0')
        self.assertEqual(unlisted.returncode, 2)
        self.assertEqual(unlisted.stdout, '')
        self.assertIn("Unsupported upgrade source 'v0.9.0'", unlisted.stderr)

    def test_matrix_is_compact_json_for_github(self):
        result = self.run_cli('matrix', '--ci', 'required')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), sources.workflow_upgrade_sources())
        self.assertNotIn(' ', result.stdout.strip())

    def test_matrix_lanes_partition_every_listed_source(self):
        rows = sources.load()
        lanes = {}
        for lane in ('all', 'required', 'release'):
            result = self.run_cli('matrix', '--ci', lane)
            self.assertEqual(result.returncode, 0, result.stderr)
            lanes[lane] = json.loads(result.stdout)
        # Release qualification runs `--ci all`: exactly every row, so no listed source can drop out of it.
        self.assertEqual(lanes['all'], [version for version, _, _ in rows])
        self.assertEqual(lanes['required'], [version for version, _, ci in rows if ci == 'required'])
        self.assertEqual(lanes['release'], [version for version, _, ci in rows if ci == 'release'])
        self.assertEqual(sorted(lanes['required'] + lanes['release'], key=sources.version_key), lanes['all'])
        self.assertGreater(len(lanes['release']), 0)

    def test_check_published_reads_a_release_fixture(self):
        rows = sources.load()
        with tempfile.TemporaryDirectory() as directory:
            fixture = Path(directory) / 'releases.json'
            fixture.write_text(json.dumps([release(version) for version, _, _ in rows]), encoding='utf-8')
            passed = self.run_cli('check-published', '--releases-json', str(fixture))
            fixture.write_text(json.dumps([release(version) for version, _, _ in rows] + [release('v99.0.0')]),
                               encoding='utf-8')
            failed = self.run_cli('check-published', '--releases-json', str(fixture))
        self.assertEqual(passed.returncode, 0, passed.stderr)
        self.assertEqual(failed.returncode, 1)
        self.assertIn('missing from the upgrade source table: v99.0.0', failed.stderr)


class UpgradeSmokeSourceLookup(unittest.TestCase):
    """Runs the real upgrade-smoke.sh up to its first network call, with fake docker and curl."""

    def run_smoke(self, version):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            fake_bin, scratch, calls = base / 'bin', base / 'tmp', base / 'calls.log'
            fake_bin.mkdir()
            scratch.mkdir()
            for tool in ('docker', 'curl'):
                fake = fake_bin / tool
                # Record the call and succeed without doing anything: no container, no download.
                fake.write_text(f'#!/bin/sh\necho "{tool} $*" >> "{calls}"\nexit 0\n', encoding='utf-8')
                fake.chmod(0o755)
            # The smoke's own python3 is the interpreter running these tests, wherever it is installed.
            env = {'PATH': f'{fake_bin}:{Path(sys.executable).parent}:/usr/bin:/bin', 'HOME': directory, 'TMPDIR': str(scratch),
                   'TENDO_UPGRADE_FROM': version}
            result = subprocess.run(['bash', str(ROOT / 'scripts' / 'upgrade-smoke.sh')], env=env,
                                    capture_output=True, text=True, check=False, timeout=60)
            log = calls.read_text(encoding='utf-8') if calls.exists() else ''
            leftovers = list(scratch.iterdir())
        return result, log, leftovers

    def test_unlisted_source_is_refused_before_any_download(self):
        result, log, leftovers = self.run_smoke('v0.9.0')
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertIn("Unsupported upgrade source 'v0.9.0'", result.stderr)
        self.assertNotIn('curl', log)
        self.assertIn('docker compose', log)  # the cleanup trap still ran
        self.assertEqual(leftovers, [])

    def test_listed_source_downloads_its_own_published_compose_file(self):
        # The fake curl writes no file, so the smoke must stop at its Compose-file check, not carry on.
        result, log, _ = self.run_smoke('v2.0.0')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('https://github.com/bigtcze/tendo/releases/download/v2.0.0/compose.yaml', log)
        self.assertNotIn('Unsupported upgrade source', result.stderr)


class WorkflowWiring(unittest.TestCase):
    @staticmethod
    def job(workflow, name):
        """The text of one top-level job block in a workflow file."""
        text = (ROOT / '.github' / 'workflows' / workflow).read_text(encoding='utf-8')
        start = text.index(f'\n  {name}:\n')
        following = [match.start() for match in re.finditer(r'\n  [a-z][a-z0-9-]*:\n', text) if match.start() > start]
        return text[start:following[0] if following else len(text)]

    def test_release_qualification_runs_every_source(self):
        sources_job = self.job('release-qualification.yml', 'upgrade-sources')
        self.assertIn('python3 scripts/upgrade-sources.py check-published', sources_job)
        self.assertIn('python3 scripts/upgrade-sources.py matrix --ci all', sources_job)
        upgrade_job = self.job('release-qualification.yml', 'upgrade')
        self.assertIn('needs: upgrade-sources', upgrade_job)
        self.assertIn('fail-fast: false', upgrade_job)
        self.assertIn('from: ${{ fromJSON(needs.upgrade-sources.outputs.matrix) }}', upgrade_job)
        self.assertIn('ref: ${{ github.sha }}', upgrade_job)
        self.assertIn('TENDO_UPGRADE_FROM: ${{ matrix.from }}', upgrade_job)
        self.assertIn('bash scripts/upgrade-smoke.sh', upgrade_job)
        self.assertNotIn('continue-on-error', upgrade_job)

    def test_publication_waits_for_qualification(self):
        self.assertIn('uses: ./.github/workflows/release-qualification.yml', self.job('release.yml', 'qualification'))
        self.assertIn('needs: qualification', self.job('release.yml', 'verify'))
        self.assertIn('needs: verify', self.job('release.yml', 'image'))


class PostgreSQL19UpgradeDumpName(unittest.TestCase):
    """The 18 -> 19 docs must restore the file their own pg_dump wrote, and the smoke must write that same file."""

    def test_docs_and_smoke_name_one_dump_file(self):
        docs = (ROOT / 'docs' / 'admin' / 'update.md').read_text(encoding='utf-8')
        section = docs.split('\n## Updating from PostgreSQL 18 to 19\n', 1)[1].split('\n## ', 1)[0]
        smoke = (ROOT / 'scripts' / 'upgrade-smoke.sh').read_text(encoding='utf-8')
        smoke_names = set(re.findall(r'^dump="\$temp_dir/([^"/]+\.dump)"$', smoke, re.MULTILINE))
        self.assertEqual(len(smoke_names), 1, 'upgrade-smoke.sh must name exactly one dump file')
        (name,) = smoke_names
        dump_lines = [line for line in section.splitlines() if 'pg_dump' in line]
        restore_lines = [line for line in section.splitlines() if 'pg_restore' in line]
        self.assertEqual((len(dump_lines), len(restore_lines)), (1, 1), 'the section needs one pg_dump and one pg_restore command')
        self.assertIn(f'> {name}', dump_lines[0], 'pg_dump must write the smoke dump file')
        self.assertIn(f'< {name}', restore_lines[0], 'pg_restore must read the file that pg_dump wrote')
        self.assertEqual(set(re.findall(r'[\w.-]+\.dump', section)), {name}, 'the section must name no other dump file')


if __name__ == '__main__':
    unittest.main()
