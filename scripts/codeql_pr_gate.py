"""Gate a pull request on the CodeQL default-setup analysis of its head commit.

Default setup analyses every pull request head (workflow path dynamic/github-code-scanning/codeql), so this gate reads
that analysis and runs no second one. It fails closed: a missing, unfinished or failed run, a head commit without an
analysis, and any API error fail the check. A pull request fails only for an open alert that is not open on the default
branch and is either an error-level rule or has high or critical security severity.

Usage: codeql_pr_gate.py REPO HEAD_SHA PR_NUMBER DEFAULT_BRANCH [--timeout-seconds N] [--poll-seconds N]

Needs an authenticated gh on PATH with actions: read and security-events: read.
"""

import argparse
import json
import subprocess
import sys
import time
from typing import Any

CODEQL_PATH = 'dynamic/github-code-scanning/codeql'
SERIOUS_SECURITY_LEVELS = {'high', 'critical'}


class GateError(Exception):
    pass


def gh_json(endpoint: str) -> Any:
    # --paginate --slurp returns one JSON array holding every page body, in order, so no page is silently dropped.
    result = subprocess.run(
        ['gh', 'api', '--paginate', '--slurp', endpoint],
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        raise GateError(f'gh api failed for {endpoint}: {result.stderr.strip() or f"exit {result.returncode}"}')
    try:
        return json.loads(result.stdout)
    except json.JSONDecodeError as error:
        raise GateError(f'gh api returned invalid JSON for {endpoint}: {error}') from error


def codeql_run_for(repo: str, head_sha: str) -> dict[str, Any] | None:
    pages = gh_json(f'repos/{repo}/actions/runs?head_sha={head_sha}&per_page=100')
    runs = [run for page in pages for run in page.get('workflow_runs', []) if run.get('path') == CODEQL_PATH]
    if not runs:
        return None
    return max(runs, key=lambda run: run['id'])


def wait_for_completed_run(repo: str, head_sha: str, timeout: float, poll: float) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    while True:
        run = codeql_run_for(repo, head_sha)
        if run is not None and run.get('status') == 'completed':
            return run
        if time.monotonic() >= deadline:
            state = 'no run' if run is None else f'run {run.get("id")} is {run.get("status")}'
            raise GateError(f'no completed CodeQL default-setup run for {head_sha} before the timeout ({state})')
        time.sleep(poll)


def analysed(repo: str, pr_number: int, head_sha: str) -> bool:
    pages = gh_json(f'repos/{repo}/code-scanning/analyses?ref=refs/pull/{pr_number}/head&per_page=100')
    return any(
        analysis.get('commit_sha') == head_sha and analysis.get('tool', {}).get('name') == 'CodeQL' for page in pages for analysis in page
    )


def open_alerts(repo: str, ref: str) -> list[dict[str, Any]]:
    pages = gh_json(f'repos/{repo}/code-scanning/alerts?ref={ref}&state=open&per_page=100')
    return [alert for page in pages for alert in page]


def is_serious(alert: dict[str, Any]) -> bool:
    rule = alert.get('rule', {})
    return rule.get('severity') == 'error' or rule.get('security_severity_level') in SERIOUS_SECURITY_LEVELS


def gate(repo: str, head_sha: str, pr_number: int, default_branch: str, timeout: float, poll: float) -> list[dict[str, Any]]:
    run = wait_for_completed_run(repo, head_sha, timeout, poll)
    if run.get('conclusion') != 'success':
        raise GateError(f'CodeQL default-setup run {run.get("id")} for {head_sha} concluded {run.get("conclusion")}')
    if not analysed(repo, pr_number, head_sha):
        raise GateError(f'CodeQL has no analysis of {head_sha} for pull request {pr_number}')
    baseline = {alert['number'] for alert in open_alerts(repo, f'refs/heads/{default_branch}')}
    return [alert for alert in open_alerts(repo, f'refs/pull/{pr_number}/head') if alert['number'] not in baseline and is_serious(alert)]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description='Fail a pull request on new serious CodeQL alerts.')
    parser.add_argument('repo')
    parser.add_argument('head_sha')
    parser.add_argument('pr_number', type=int)
    parser.add_argument('default_branch')
    parser.add_argument('--timeout-seconds', type=float, default=1200)
    parser.add_argument('--poll-seconds', type=float, default=30)
    args = parser.parse_args(argv)
    try:
        introduced = gate(args.repo, args.head_sha, args.pr_number, args.default_branch, args.timeout_seconds, args.poll_seconds)
    except GateError as error:
        print(f'CodeQL gate failed: {error}', file=sys.stderr)
        return 1
    for alert in introduced:
        rule = alert.get('rule', {})
        print(
            f'new serious CodeQL alert #{alert["number"]} {rule.get("id")} '
            f'(severity {rule.get("severity")}, security {rule.get("security_severity_level")}): {alert.get("html_url")}',
            file=sys.stderr,
        )
    if introduced:
        return 1
    print(f'CodeQL gate passed: no new serious alerts for {args.head_sha}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
