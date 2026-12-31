"""Offline tests for local E2E result retention in scripts/e2e-native-runner.py.

Each case works in a private temporary root, so frontend/test-results is never touched. No network, Docker or PostgreSQL.
"""

import contextlib
import importlib.util
import io
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('e2e_native_runner', ROOT / 'scripts' / 'e2e-native-runner.py')
assert SPEC is not None and SPEC.loader is not None
runner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runner)

OLD = time.time() - runner.RETENTION_SECONDS - 3600
RECENT = time.time() - 60


def run_name(prefix, char, length=32):
    return f'{prefix}-{char * length}'


def make_run(parent, name, marked=True, when=OLD):
    run = parent / name
    (run / 'html-report-1').mkdir(parents=True)
    if marked:
        runner.mark_completed(run)
        os.utime(run / runner.COMPLETION_MARKER, (when, when))
    return run


def prune(results):
    """Run retention and return what it printed to stderr."""
    stderr = io.StringIO()
    with contextlib.redirect_stderr(stderr):
        runner.prune_completed_runs(results)
    return stderr.getvalue()


class RetentionTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix='tendo-e2e-retention-')
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.results = self.base / 'test-results'
        self.results.mkdir()

    def test_tree_removes_only_old_completed_runs(self):
        outside = self.base / 'outside'
        keep = outside / 'keep'
        keep.mkdir(parents=True)
        (keep / 'data.txt').write_text('precious', encoding='utf-8')
        aged_target = make_run(outside, 'aged-target')
        results = self.results
        # Removed: an old completed run that also holds a symlink out of the tree.
        escaping = make_run(results, run_name('native-items', 'f'))
        (escaping / 'artifacts-link').symlink_to(keep, target_is_directory=True)
        make_run(results, run_name('native-items', 'a'))
        # Kept: recent, unmarked (active, killed or legacy), and near misses that fail the exact name pattern.
        recent = run_name('native-opt-in', 'b')
        make_run(results, recent, when=RECENT)
        unmarked = run_name('native-layout', 'c')
        make_run(results, unmarked, marked=False)
        # Each near miss breaks exactly one rule: unknown group, 31 hex digits, uppercase hex, trailing suffix.
        near_misses = [
            run_name('native-bogus', '1'),
            run_name('native-items', '2', 31),
            run_name('native-items', 'A'),
            run_name('native-items', '3') + '-extra',
        ]
        for name in near_misses:
            make_run(results, name)
        linked_run = run_name('native-items', 'd')
        (results / linked_run).symlink_to(aged_target, target_is_directory=True)
        forged = results / run_name('native-identity-admin', 'e')
        forged.mkdir()
        (forged / runner.COMPLETION_MARKER).symlink_to(aged_target / runner.COMPLETION_MARKER)
        # Age the link itself: the runner judges the marker by its own mtime, so only the regular-file check can keep it.
        os.utime(forged / runner.COMPLETION_MARKER, (OLD, OLD), follow_symlinks=False)
        (results / 'e2e-bin').mkdir()
        (results / 'e2e-bin' / 'tendo').write_text('binary', encoding='utf-8')
        (results / 'report.json').write_text('{}', encoding='utf-8')

        self.assertEqual(prune(results), '', 'nothing may be reported for a clean pass')
        expected = {recent, unmarked, linked_run, forged.name, 'e2e-bin', 'report.json', *near_misses}
        self.assertEqual({entry.name for entry in results.iterdir()}, expected)
        self.assertTrue((results / linked_run).is_symlink())
        self.assertTrue((forged / runner.COMPLETION_MARKER).is_symlink())
        self.assertTrue((aged_target / runner.COMPLETION_MARKER).is_file(), 'symlink target outside the tree must survive')
        self.assertEqual((keep / 'data.txt').read_text(encoding='utf-8'), 'precious')

    def test_symlinked_test_results_root_is_skipped(self):
        real = self.base / 'real'
        real.mkdir()
        run = make_run(real, run_name('native-items', 'a'))
        linked = self.base / 'linked'
        linked.symlink_to(real, target_is_directory=True)
        prune(linked)
        self.assertTrue(run.is_dir())

    def test_cancelled_run_skips_retention(self):
        run = make_run(self.results, run_name('native-items', 'a'))
        with mock.patch.object(runner, 'CANCELLED', True):
            prune(self.results)
        self.assertTrue(run.is_dir())

    def test_cleanup_error_is_reported_and_other_runs_are_still_pruned(self):
        stuck = make_run(self.results, run_name('native-items', 'a'))
        removable = make_run(self.results, run_name('native-opt-in', 'b'))
        original_rmtree = runner.shutil.rmtree

        def failing_rmtree(path, *args, **kwargs):
            if Path(path) == stuck:
                raise PermissionError(13, 'denied', str(path))
            return original_rmtree(path, *args, **kwargs)

        with mock.patch.object(runner.shutil, 'rmtree', side_effect=failing_rmtree):
            reported = prune(self.results)
        self.assertTrue(stuck.is_dir())
        self.assertFalse(removable.exists())
        self.assertIn(f'could not remove {stuck}', reported)

    def test_marker_write_failure_is_reported_not_raised(self):
        # mark_completed runs in the run's finally block; an exception there would replace the run's primary error.
        missing = self.base / 'gone'
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            runner.mark_completed(missing)
        self.assertIn('completion marker not written', stderr.getvalue())


if __name__ == '__main__':
    unittest.main()
