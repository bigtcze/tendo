"""Capture and validate live API responses for setup-smoke.sh."""

import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

# The status route answers 400 only for malformed forwarded metadata from a trusted proxy hop, which this smoke does not configure.
COVERAGE_EXEMPTIONS = 'getRegistrationStatus:malformed forwarded metadata needs a trusted proxy hop this smoke does not configure'
REGISTRATION = '/api/v1/auth/registration'
HOUSEHOLD = '/api/v1/auth/registration/household'
REGISTRATION_LOGIN = 'newcomer_smoke'
REGISTRATION_PASSWORD = 'a long enough passphrase'
COVERAGE_SCOPE = ','.join((
    'getInitialSetup', 'createInitialOwner', 'createSession', 'getSession',
    'deleteSession', 'changePassword', 'getRegistrationStatus', 'createRegistration',
    'completeRegistrationOnboarding', 'createInvitation', 'listInvitations', 'revokeInvitation',
    'acceptInvitationWithNewAccount', 'acceptInvitation', 'listMembers',
    'getHousehold', 'renameHousehold', 'deleteHousehold', 'createSubject', 'listSubjects', 'getSubject', 'getMemberPerson',
    'listHouseholds', 'updateSession',
    'listAdminHouseholds', 'createAdminHousehold', 'getAdminHousehold', 'renameAdminHousehold', 'deleteAdminHousehold',
    'listAdminAccounts', 'listAdminHouseholdAccounts',
    'getAdminHouseholdAccount', 'assignAdminHouseholdAccount',
    'updateAdminHouseholdAccountRole', 'removeAdminHouseholdAccount',
    'createAdminAccountDeletion', 'renameAdminAccount',
    'updateSubject', 'transferMemberPerson', 'createItem', 'listItems', 'createItemCompletion',
    'listItemCompletions', 'undoItemCompletion', 'getItemsSummary', 'getItem',
    'updateItem', 'listHouseholdAccounts', 'addHouseholdAccountDirectly', 'getHouseholdAccount',
    'updateHouseholdAccountRole', 'removeHouseholdAccount',
    'issueHouseholdAccountPasswordReset',
    'revokeHouseholdAccountPasswordReset', 'redeemPasswordReset',
    'listMcpGrants', 'revokeMcpGrant',
    'getAdminAccountMcpPolicy', 'updateAdminAccountMcpPolicy', 'getMcpSettings', 'updateMcpSettings',
    'getMcpPermissions', 'updateMcpPermissions', 'getHouseholdMcpPermissions', 'updateHouseholdMcpPermissions',
    'getAdminHouseholdMcpPermissions', 'updateAdminHouseholdMcpPermissions',
    'getMcpInstallationPolicy', 'updateMcpInstallationPolicy', 'listMcpPolicyEvents',
    'listAdminAccountMcpGrants', 'revokeAdminAccountMcpGrant', 'revokeAdminAccountMcpGrants',
    'getEmailNotificationSettings', 'updateEmailNotificationSettings', 'startEmailNotificationVerification',
    'confirmEmailNotificationAddress', 'sendTestEmailNotification',
))


def request(origin, method, url, body=None, headers=None):
    request_headers = {'Content-Type': 'application/json', **(headers or {})}
    data = body if isinstance(body, bytes) else (
        json.dumps(body, ensure_ascii=False).encode() if body is not None else None
    )
    request = urllib.request.Request(
        origin + url, data=data, headers=request_headers, method=method
    )
    try:
        with urllib.request.urlopen(request, timeout=8) as response:
            status, response_headers, raw = response.status, response.headers, response.read()
    except urllib.error.HTTPError as error:
        with error:
            status, response_headers, raw = error.code, error.headers, error.read()
    result = json.loads(raw) if raw else None
    return status, response_headers, result


def capture_initial(origin, token, output):
    fixtures = []

    def capture(method, url, body=None, headers=None):
        status, response_headers, result = request(origin, method, url, body, headers)
        if url in ('/api/v1/auth/setup', '/api/v1/session') and status != 409:
            fixture = {
                'path': url, 'method': method.lower(), 'status': status,
                'headers': dict(response_headers.items()),
            }
            if result is not None:
                fixture['body'] = result
            fixtures.append(fixture)
        return status, response_headers, result

    status, headers, body = capture('GET', '/api/v1/auth/setup')
    assert status == 200 and body == {'required': True}
    assert headers['ETag'] == '"setup-v1-required"'
    cases = (
        ('GET', '/api/v1/auth/oidc', None, None, 200, 'status'),
        ('GET', '/api/v1/auth/oidc', None, {'Origin': 'http://foreign.example'}, 403, 'status'),
        ('GET', '/api/v1/auth/oidc/identity', None, None, 404, 'identity'),
        ('POST', '/api/v1/auth/oidc/start', {'purpose': 'login'}, {'Origin': origin}, 404, 'start'),
        ('GET', '/api/v1/auth/setup', None, {'Origin': 'http://foreign.example'}, 403, 'setup origin'),
        ('GET', '/api/v1/auth/registration', None, None, 200, 'status'),
        ('POST', '/api/v1/auth/registration', {'login': 'newcomer_smoke', 'password': REGISTRATION_PASSWORD},
         {'Origin': origin}, 404, 'registration'),
    )
    for method, url, payload, headers, expected, label in cases:
        status, response_headers, result = request(origin, method, url, payload, headers)
        assert status == expected, (label, status, result)
        if label == 'status' and status == 200:
            assert result == {'enabled': False}, (label, status, result)
        elif label in ('identity', 'start'):
            assert result['code'] == 'oidc_disabled', (label, status, result)
        elif label == 'registration':
            assert result['code'] == 'registration_disabled', (label, status, result)
        fixtures.append({
            'path': url, 'method': method.lower(), 'status': status,
            'headers': dict(response_headers.items()), 'body': result,
        })
    valid = {
        'login': 'owner_smoke', 'password': 'correct horse battery',
        'householdName': 'Veselí 家族', 'timezone': 'Europe/Prague',
    }
    checks = (
        ('PUT', valid, {'Origin': origin, 'X-Tendo-Setup-Token': 'wrong'}, 401),
        ('PUT', valid, {'X-Tendo-Setup-Token': token}, 403),
        ('PUT', b'x' * 8193, {'Origin': origin, 'X-Tendo-Setup-Token': token}, 413),
        ('PUT', valid, {'Origin': 'http://foreign.example', 'X-Tendo-Setup-Token': token}, 403),
    )
    for method, payload, headers, expected in checks:
        status, _, _ = capture(method, '/api/v1/auth/setup', payload, headers)
        assert status == expected, ('setup rejection', status)
    status, _, body = capture('GET', '/api/v1/auth/setup')
    assert status == 200 and body == {'required': True}
    status, _, _ = capture(
        'PUT', '/api/v1/auth/setup', b'{}',
        {'Origin': origin, 'X-Tendo-Setup-Token': token, 'Content-Type': 'text/plain'},
    )
    assert status == 415
    invalid = {**valid, 'timezone': 'Not/A_Timezone'}
    status, _, _ = capture(
        'PUT', '/api/v1/auth/setup', invalid,
        {'Origin': origin, 'X-Tendo-Setup-Token': token},
    )
    assert status == 422
    status, _, body = capture('GET', '/api/v1/auth/setup')
    assert status == 200 and body == {'required': True}
    status, headers, body = capture(
        'PUT', '/api/v1/auth/setup', valid,
        {'Origin': origin, 'X-Tendo-Setup-Token': token},
    )
    assert status == 201 and body == {'required': False}
    fixtures.append({
        'path': '/api/v1/auth/setup', 'method': 'put', 'status': status,
        'headers': dict(headers.items()), 'body': body,
    })
    status, _, body = capture('GET', '/api/v1/auth/setup')
    assert status == 200 and body == {'required': False}
    status, _, _ = capture(
        'PUT', '/api/v1/auth/setup', valid,
        {'Origin': origin, 'X-Tendo-Setup-Token': token},
    )
    assert status == 429
    with open(output, 'w', encoding='utf-8') as stream:
        json.dump(fixtures, stream, ensure_ascii=False)


def assert_duplicate_setup(origin, token):
    body = {
        'login': 'owner_smoke', 'password': 'correct horse battery',
        'householdName': 'Veselí 家族', 'timezone': 'Europe/Prague',
    }
    request = urllib.request.Request(
        origin + '/api/v1/auth/setup',
        data=json.dumps(body, ensure_ascii=False).encode(),
        headers={
            'Content-Type': 'application/json', 'Origin': origin,
            'X-Tendo-Setup-Token': token,
        },
        method='PUT',
    )
    try:
        with urllib.request.urlopen(request, timeout=8):
            raise AssertionError('duplicate setup unexpectedly succeeded')
    except urllib.error.HTTPError as error:
        assert error.code == 409, ('duplicate setup after restart', error.code)


def wait_for_mail(path, count):
    """Return the sink output once exactly `count` messages have arrived."""
    deadline = time.monotonic() + 10
    while True:
        with open(path, encoding='utf-8') as stream:
            mail = stream.read()
        received = mail.splitlines().count('END')
        if received >= count or time.monotonic() > deadline:
            assert received == count, ('delivered messages', received, count)
            return mail
        time.sleep(0.1)


def capture_email(origin, mail_path, output):
    """Verify a notification address and send a test message through the local SMTP sink."""
    with open(output, encoding='utf-8') as stream:
        fixtures = json.load(stream)
    settings_url = '/api/v1/notifications/email'
    address = 'reminders@example.com'
    status, headers, _ = request(
        origin, 'POST', '/api/v1/session',
        {'login': 'owner_smoke', 'password': 'correct horse battery'}, {'Origin': origin},
    )
    assert status == 201, ('email phase sign-in', status)
    write = {'Origin': origin, 'Cookie': headers['Set-Cookie'].split(';', 1)[0]}

    def capture(method, path='', body=None):
        status, response_headers, result = request(origin, method, settings_url + path, body, write)
        fixture = {
            'path': settings_url + path, 'method': method.lower(), 'status': status,
            'headers': dict(response_headers.items()),
        }
        if result is not None:
            fixture['body'] = result
        fixtures.append(fixture)
        return status, response_headers, result

    # The preferences saved while SMTP was off are still there.
    saved = {'available': True, 'enabled': True, 'advanceReminder': True, 'language': 'cs'}
    status, _, body = capture('GET')
    assert status == 200 and body == saved, ('email settings with SMTP on', status, body)
    status, _, body = capture('POST', '/test-messages')
    assert status == 409 and body['code'] == 'verified_address_required', ('test without a destination', status, body)
    status, _, body = capture('POST', '/verification', {'address': address, 'language': 'cs'})
    assert status == 202 and body['pendingVerification']['address'] == address, ('start verification', status, body)
    assert 'destination' not in body, ('unverified address became the destination', body)
    codes = set(re.findall(r'^[2-9A-Z]{8}$', wait_for_mail(mail_path, 1), re.MULTILINE))
    assert len(codes) == 1, ('codes in the verification message', len(codes))
    status, _, body = capture('POST', '/address', {'code': codes.pop()})
    assert status == 200 and body == {**saved, 'destination': {'address': address, 'source': 'own'}}, (
        'confirm address', status, body)
    status, _, body = capture('POST', '/test-messages')
    assert status == 204 and body is None, ('test message', status, body)
    recipients = re.findall(r'^RCPT (.+)$', wait_for_mail(mail_path, 2), re.MULTILINE)
    assert recipients == [address, address], ('message recipients', recipients)
    with open(output, 'w', encoding='utf-8') as stream:
        json.dump(fixtures, stream)


def capture_registration(origin, output):
    """Open public registration on this app, then walk the path a new account takes to its first household."""
    with open(output, encoding='utf-8') as stream:
        fixtures = json.load(stream)

    def capture(method, url, body=None, headers=None):
        status, response_headers, result = request(origin, method, url, body, headers)
        fixture = {
            'path': url, 'method': method.lower(), 'status': status,
            'headers': dict(response_headers.items()),
        }
        if result is not None:
            fixture['body'] = result
        fixtures.append(fixture)
        return status, response_headers, result

    status, _, body = capture('GET', REGISTRATION)
    assert status == 200 and body == {'enabled': True}, ('registration open', status, body)
    household = {'householdName': 'Registrace', 'timezone': 'Europe/Prague'}
    status, _, body = capture('PUT', HOUSEHOLD, household, {'Origin': origin})
    assert status == 401 and body['code'] == 'unauthenticated', ('onboarding without a session', status, body)
    status, headers, body = capture(
        'POST', REGISTRATION, {'login': REGISTRATION_LOGIN, 'password': REGISTRATION_PASSWORD}, {'Origin': origin},
    )
    assert status == 201 and body['login'] == REGISTRATION_LOGIN and body['onboardingRequired'] is True, (
        'register', status, body)
    cookie = {'Origin': origin, 'Cookie': headers['Set-Cookie'].split(';', 1)[0]}
    status, _, body = capture('PUT', HOUSEHOLD, household, cookie)
    assert status == 200 and body['onboardingRequired'] is False and body['defaultHouseholdId'], (
        'complete onboarding', status, body)
    with open(output, 'w', encoding='utf-8') as stream:
        json.dump(fixtures, stream)


def validate_union(root, fixture_paths, output_path):
    for path in fixture_paths:
        subprocess.run([
            'node', f'{root}/api/check-health.mjs', path
        ], check=True)
    merged = []
    for path in fixture_paths:
        with open(path, encoding='utf-8') as stream:
            merged.extend(json.load(stream))
    with open(output_path, 'w', encoding='utf-8') as stream:
        json.dump(merged, stream)
    environment = os.environ.copy()
    environment['API_RESPONSE_FIXTURES'] = output_path
    environment['API_REQUIRE_OPERATION_COVERAGE'] = '1'
    environment['API_OPERATION_COVERAGE_SCOPE'] = COVERAGE_SCOPE
    environment['API_OPERATION_COVERAGE_EXEMPTIONS'] = COVERAGE_EXEMPTIONS
    subprocess.run(['node', f'{root}/api/check-health.mjs'], check=True, env=environment)


if __name__ == '__main__':
    if sys.argv[1] == 'initial':
        capture_initial(sys.argv[2], sys.argv[3], sys.argv[4])
    elif sys.argv[1] == 'email':
        capture_email(sys.argv[2], sys.argv[3], sys.argv[4])
    elif sys.argv[1] == 'registration':
        capture_registration(sys.argv[2], sys.argv[3])
    elif sys.argv[1] == 'validate':
        validate_union(sys.argv[2], sys.argv[3:6], sys.argv[6])
    elif sys.argv[1] == 'duplicate-setup':
        assert_duplicate_setup(sys.argv[2], sys.argv[3])
    else:
        raise SystemExit(f'unknown action: {sys.argv[1]}')
