"""Offline tests for scripts/codeql_pr_gate.py with a fake gh.

The fake gh serves fixture pages keyed by the exact endpoint the gate requests, so an endpoint the gate does not
expect fails the test. No network, GitHub or Docker access.
"""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts' / 'codeql_pr_gate.py'
REPO = 'bigtcze/tendo'
HEAD = 'a' * 40
PR = 886
RUNS = f'repos/{REPO}/actions/runs?head_sha={HEAD}&per_page=100'
ANALYSES = f'repos/{REPO}/code-scanning/analyses?ref=refs/pull/{PR}/head&per_page=100'
MAIN_ALERTS = f'repos/{REPO}/code-scanning/alerts?ref=refs/heads/main&state=open&per_page=100'
PR_ALERTS = f'repos/{REPO}/code-scanning/alerts?ref=refs/pull/{PR}/head&state=open&per_page=100'
CODEQL_RUN = {'id': 9, 'path': 'dynamic/github-code-scanning/codeql', 'status': 'completed', 'conclusion': 'success'}
JOBS = f'repos/{REPO}/actions/runs/9/jobs?per_page=100'
# Default setup analyses each language in the run; the fixture run analyses two, and both must have a head analysis.
JOB_LIST = {'jobs': [{'name': 'Analyze (actions)', 'conclusion': 'success'}, {'name': 'Analyze (go)', 'conclusion': 'success'}]}


def analysis(category, commit=HEAD):
    return {'commit_sha': commit, 'category': f'/language:{category}', 'tool': {'name': 'CodeQL'}}


ANALYSIS_SET = [analysis('actions'), analysis('go')]


def alert(number, severity='error', security=None, rule='js/sql-injection'):
    return {
        'number': number,
        'html_url': f'https://github.com/{REPO}/security/code-scanning/{number}',
        'rule': {'id': rule, 'severity': severity, 'security_severity_level': security},
    }


class CodeqlPrGate(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.bin = Path(directory.name) / 'bin'
        self.bin.mkdir()
        self.fixtures = Path(directory.name) / 'fixtures.json'
        self.calls = Path(directory.name) / 'calls.txt'
        gh = self.bin / 'gh'
        gh.write_text(
            f'#!{sys.executable}\n'
            'import json, os, sys\n'
            'endpoint = sys.argv[-1]\n'
            f'open({str(self.calls)!r}, "a").write(endpoint + "\\n")\n'
            f'fixtures = json.load(open({str(self.fixtures)!r}))\n'
            'if endpoint not in fixtures:\n'
            '    sys.stderr.write("fake gh: unexpected endpoint " + endpoint + "\\n")\n'
            '    sys.exit(1)\n'
            'value = fixtures[endpoint]\n'
            'if isinstance(value, dict) and "__error__" in value:\n'
            '    sys.stderr.write(value["__error__"] + "\\n")\n'
            '    sys.exit(1)\n'
            'print(json.dumps(value))\n',
            encoding='utf-8',
        )
        gh.chmod(0o755)

    def serve(self, runs=None, analyses=None, main=None, pr=None, jobs=None):
        """Fixture pages per endpoint. Each argument is a list of pages, so pagination is exercised."""
        fixtures = {
            RUNS: [{'workflow_runs': run_list} for run_list in (runs if runs is not None else [[CODEQL_RUN]])],
            JOBS: [jobs if jobs is not None else JOB_LIST],
            ANALYSES: [analyses if analyses is not None else ANALYSIS_SET],
            MAIN_ALERTS: main if main is not None else [[]],
            PR_ALERTS: pr if pr is not None else [[]],
        }
        self.fixtures.write_text(json.dumps(fixtures), encoding='utf-8')

    def serve_error(self, endpoint, message):
        fixtures = json.loads(self.fixtures.read_text(encoding='utf-8'))
        fixtures[endpoint] = {'__error__': message}
        self.fixtures.write_text(json.dumps(fixtures), encoding='utf-8')

    def run_gate(self, timeout='0'):
        env = dict(os.environ, PATH=f'{self.bin}{os.pathsep}{os.environ["PATH"]}')
        return subprocess.run(
            [sys.executable, str(SCRIPT), REPO, HEAD, str(PR), 'main', '--timeout-seconds', timeout, '--poll-seconds', '0'],
            capture_output=True,
            text=True,
            env=env,
            check=False,
        )

    def test_new_serious_alert_fails(self):
        self.serve(pr=[[alert(21, severity='error')]])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('new serious CodeQL alert #21', result.stderr)

    def test_new_high_security_severity_alert_fails_even_when_rule_is_a_warning(self):
        self.serve(pr=[[alert(22, severity='warning', security='high')]])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('new serious CodeQL alert #22', result.stderr)

    def test_alert_open_on_default_branch_is_baseline_and_passes(self):
        self.serve(main=[[alert(7, severity='error', security='critical')]], pr=[[alert(7, severity='error', security='critical')]])
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('CodeQL gate passed', result.stdout)

    def test_non_serious_new_alert_passes(self):
        self.serve(pr=[[alert(23, severity='warning', security='medium')]])
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_serious_alert_on_a_later_page_is_still_found(self):
        self.serve(pr=[[alert(24, severity='warning')], [alert(25, severity='error')]])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('new serious CodeQL alert #25', result.stderr)

    def test_missing_codeql_run_fails_closed(self):
        self.serve(runs=[[{'id': 3, 'path': '.github/workflows/required.yml', 'status': 'completed', 'conclusion': 'success'}]])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('no completed CodeQL default-setup run', result.stderr)

    def test_unfinished_codeql_run_times_out_and_fails(self):
        self.serve(runs=[[dict(CODEQL_RUN, status='in_progress', conclusion=None)]])
        result = self.run_gate(timeout='0')
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('run 9 is in_progress', result.stderr)

    def test_failed_codeql_run_fails_closed(self):
        self.serve(runs=[[dict(CODEQL_RUN, conclusion='failure')]])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('concluded failure', result.stderr)

    def test_missing_analysis_of_head_fails_closed(self):
        self.serve(analyses=[analysis('actions', 'b' * 40)])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('has no analysis of', result.stderr)

    def test_api_error_fails_closed(self):
        self.serve()
        self.serve_error(MAIN_ALERTS, 'gh: HTTP 403 Resource not accessible')
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('HTTP 403', result.stderr)

    def test_partial_upload_missing_one_language_fails_closed(self):
        # One language uploaded, the other never did: a single head analysis must not satisfy the gate.
        self.serve(analyses=[analysis('actions')])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('/language:go', result.stderr)
        self.assertNotIn('/language:actions', result.stderr)

    def test_analysis_of_another_commit_does_not_satisfy_a_language(self):
        self.serve(analyses=[analysis('actions'), analysis('go', 'b' * 40)])
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('/language:go', result.stderr)

    def test_all_languages_of_the_run_present_passes(self):
        self.serve(analyses=[analysis('actions'), analysis('go')])
        result = self.run_gate()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_run_with_no_analyze_jobs_fails_closed(self):
        self.serve(jobs={'jobs': []})
        result = self.run_gate()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('has no Analyze jobs', result.stderr)

    def test_unrecognised_job_name_fails_closed(self):
        # Ignoring a renamed language job would shrink the expected set, so any unrecognised name must fail the gate.
        for name in ('Analyze (go) / matrix', 'analyze (go)', 'CodeQL (go)'):
            with self.subTest(name=name):
                self.serve(jobs={'jobs': [{'name': 'Analyze (actions)'}, {'name': name}]})
                result = self.run_gate()
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn(f'named {name!r}', result.stderr)

    def test_queries_the_run_by_head_sha_and_the_pr_head_ref(self):
        self.serve()
        self.run_gate()
        calls = self.calls.read_text(encoding='utf-8').splitlines()
        self.assertIn(RUNS, calls)
        self.assertIn(ANALYSES, calls)
        self.assertIn(PR_ALERTS, calls)


if __name__ == '__main__':
    unittest.main()
