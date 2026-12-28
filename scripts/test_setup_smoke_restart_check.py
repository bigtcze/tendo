"""Offline tests for the post-restart setup check in scripts/setup-smoke.sh.

The check is extracted from the script itself and run against a local stub server, so the test cannot drift from
the code CI runs. No Docker, PostgreSQL or external network access.
"""

import re
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts' / 'setup-smoke.sh'
OK = b'{"required": false}'


def check_program():
    text = SCRIPT.read_text(encoding='utf-8')
    match = re.search(r"if python3 - \"\$origin/api/v1/auth/setup\" 2>/dev/null <<'PY'; then.*?\n(.*?)\nPY\n", text, re.DOTALL)
    if match is None:
        raise AssertionError('restart check heredoc not found in scripts/setup-smoke.sh')
    return match.group(1) + '\n'


# Path -> (status, body, extra headers). "trickle" sends one byte every 0.5 s, so each socket read beats a 3 s
# per-operation timeout while the whole response takes about 9 s.
ROUTES = {
    '/ok': (200, OK, []),
    '/required-true': (200, b'{"required": true}', []),
    '/required-zero': (200, b'{"required": 0}', []),
    '/extra-key': (200, b'{"required": false, "extra": 1}', []),
    '/non-object': (200, b'[{"required": false}]', []),
    '/bare-false': (200, b'false', []),
    '/malformed': (200, b'{"required": false', []),
    '/not-json': (200, b'<html>', []),
    '/status-404': (404, OK, []),
    '/status-500': (500, OK, []),
    '/status-201': (201, OK, []),
    '/status-204': (204, b'', []),
    '/redirect-302': (302, b'', [('Location', '/ok')]),
    '/redirect-301': (301, b'', [('Location', '/ok')]),
}


class Stub(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, format, *args):
        pass

    def do_GET(self):
        if self.path == '/trickle':
            self.send_response(200)
            self.send_header('Content-Length', str(len(OK)))
            self.send_header('Connection', 'close')
            self.end_headers()
            for index in range(len(OK)):
                try:
                    self.wfile.write(OK[index : index + 1])
                    self.wfile.flush()
                except OSError:
                    return
                time.sleep(0.5)
            return
        status, body, headers = ROUTES.get(self.path, (404, b'', []))
        self.send_response(status)
        for name, value in headers:
            self.send_header(name, value)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Connection', 'close')
        self.end_headers()
        if body:
            self.wfile.write(body)


class SetupRestartCheck(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.program = check_program()
        cls.server = ThreadingHTTPServer(('127.0.0.1', 0), Stub)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.origin = f'http://127.0.0.1:{cls.server.server_address[1]}'
        cls.directory = tempfile.TemporaryDirectory()
        cls.program_path = Path(cls.directory.name) / 'check.py'
        cls.program_path.write_text(cls.program, encoding='utf-8')

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.directory.cleanup()

    def passes(self, path):
        # The script passes the endpoint as argv[1] after the heredoc program.
        result = subprocess.run(
            [sys.executable, str(self.program_path), f'{self.origin}{path}'],
            capture_output=True,
            timeout=30,
            check=False,
        )
        return result.returncode == 0

    def test_only_the_expected_response_passes(self):
        self.assertTrue(self.passes('/ok'))

    def test_wrong_values_and_shapes_fail(self):
        for path in ('/required-true', '/required-zero', '/extra-key', '/non-object', '/bare-false'):
            with self.subTest(path=path):
                self.assertFalse(self.passes(path))

    def test_malformed_or_non_json_bodies_fail(self):
        for path in ('/malformed', '/not-json'):
            with self.subTest(path=path):
                self.assertFalse(self.passes(path))

    def test_http_errors_and_non_200_success_fail_even_with_the_expected_body(self):
        for path in ('/status-404', '/status-500', '/status-201', '/status-204'):
            with self.subTest(path=path):
                self.assertFalse(self.passes(path))

    def test_redirects_are_refused(self):
        for path in ('/redirect-301', '/redirect-302'):
            with self.subTest(path=path):
                self.assertFalse(self.passes(path))

    def test_connection_refused_fails(self):
        probe = ThreadingHTTPServer(('127.0.0.1', 0), Stub)
        closed = f'http://127.0.0.1:{probe.server_address[1]}/ok'
        probe.server_close()
        result = subprocess.run(
            [sys.executable, str(self.program_path), closed],
            capture_output=True,
            timeout=30,
            check=False,
        )
        self.assertNotEqual(result.returncode, 0)

    def test_total_three_second_deadline_bounds_a_trickling_response(self):
        started = time.monotonic()
        self.assertFalse(self.passes('/trickle'))
        self.assertLess(time.monotonic() - started, 6)


if __name__ == '__main__':
    unittest.main()
