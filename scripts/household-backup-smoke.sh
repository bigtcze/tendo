#!/usr/bin/env bash
# Full household backup/restore evidence: populate installation A through the public API,
# back it up with the documented pg_dump command, restore into a brand-new installation B with
# fresh credentials, and prove B serves identical household data and keeps working.
set -Eeuo pipefail
umask 077

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
suffix="${GITHUB_RUN_ID:-local}-$$-${RANDOM}"
project_a="tendo-household-backup-a-${suffix}"
project_b="tendo-household-backup-b-${suffix}"
temp_dir=$(mktemp -d "${TMPDIR:-/tmp}/tendo-household-backup.XXXXXX")
export POSTGRES_PASSWORD TENDO_DATABASE_PASSWORD TENDO_HOST_PORT TENDO_RESTART_POLICY TENDO_DB_TIMEOUT TENDO_SHUTDOWN_TIMEOUT TENDO_PUBLIC_URL TENDO_TRUSTED_PROXY_CIDRS TENDO_SETUP_TOKEN TENDO_OIDC_ISSUER TENDO_OIDC_CLIENT_ID TENDO_OIDC_CLIENT_SECRET TENDO_OIDC_CLIENT_SECRET_FILE TENDO_OIDC_DISPLAY_NAME TENDO_MCP_ENABLED
TENDO_OIDC_ISSUER=
TENDO_OIDC_CLIENT_ID=
TENDO_OIDC_CLIENT_SECRET=
TENDO_OIDC_CLIENT_SECRET_FILE=
TENDO_OIDC_DISPLAY_NAME=
TENDO_TRUSTED_PROXY_CIDRS=
TENDO_RESTART_POLICY=no
TENDO_DB_TIMEOUT=2
TENDO_SHUTDOWN_TIMEOUT=10
# Connected AI apps are part of the backup; both installations enable MCP on the
# same loopback origin, as the restore guide requires.
TENDO_MCP_ENABLED=true
# Installation B reuses the same public URL, as a restore onto a rebuilt server would.
TENDO_HOST_PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
TENDO_PUBLIC_URL="http://localhost:${TENDO_HOST_PORT}"
origin=$TENDO_PUBLIC_URL

compose_a=(docker compose --project-name "$project_a" -f "$root/compose.yaml" -f "$root/deploy/compose.build.yaml")
compose_b=(docker compose --project-name "$project_b" -f "$root/compose.yaml" -f "$root/deploy/compose.build.yaml")
cleanup() {
  local result=$?
  trap - EXIT
  local project
  for project in "$project_a" "$project_b"; do
    if ! docker compose --project-name "$project" -f "$root/compose.yaml" -f "$root/deploy/compose.build.yaml" down --volumes --remove-orphans --rmi local; then
      printf 'Compose cleanup failed for project %s\n' "$project" >&2
      (( result != 0 )) || result=1
    fi
  done
  if ! rm -rf -- "$temp_dir"; then
    printf 'Could not remove private smoke directory\n' >&2
    (( result != 0 )) || result=1
  fi
  exit "$result"
}
trap cleanup EXIT

wait_ready() {
  local _
  for _ in $(seq 1 60); do
    if curl -fsS --max-time 3 "$origin/health/ready" >/dev/null; then return 0; fi
    sleep 1
  done
  printf 'App did not become ready: %s/health/ready\n' "$origin" >&2
  return 1
}

# Exact row count and a content digest of every base table in schema public (every
# column of every row, in a stable order), plus the migration ledger. A restore that
# keeps the row count but changes, swaps or drops a value fails the comparison.
snapshot_tables() {
  "$@" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U postgres -d tendo -At <<'SQL'
SET TimeZone = 'UTC';
SELECT format('SELECT %L || ''='' || count(*) || '' md5='' || md5(coalesce(string_agg(snapshot_row::text, E''\n'' ORDER BY snapshot_row::text), '''')) FROM %I.%I snapshot_row', table_name, table_schema, table_name)
FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name \gexec
SELECT 'migration ' || version || ' dirty=' || dirty FROM tendo_schema_migrations ORDER BY version;
-- Constraints, table owners and grants must survive restore unchanged. Restore re-parses CHECK
-- expressions, so compare identity, kind, referenced table and validation rather than deparsed text.
SELECT 'constraint ' || conrelid::regclass || '.' || conname || ' type=' || contype::text || ' refs=' || coalesce(confrelid::regclass::text, '-') || ' validated=' || convalidated FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1;
SELECT 'table ' || c.relname || ' owner=' || pg_get_userbyid(c.relowner) || ' acl=' || coalesce(c.relacl::text, '') FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' ORDER BY 1;
SQL
}

api() {
  HOUSEHOLD_SMOKE_ORIGIN="$origin" HOUSEHOLD_SMOKE_STATE="$temp_dir/state.json" python3 "$temp_dir/api.py" "$1"
}
cat >"$temp_dir/api.py" <<'PY'
import base64, hashlib, json, os, sys, urllib.error, urllib.parse, urllib.request

origin = os.environ['HOUSEHOLD_SMOKE_ORIGIN']
state_path = os.environ['HOUSEHOLD_SMOKE_STATE']
phase = sys.argv[1]

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None
opener = urllib.request.build_opener(NoRedirect)

def req(method, path, body=None, cookie=None, headers=None, form=None):
    path = urllib.parse.quote(path, safe='/:?=&%')
    h = dict(headers or {})
    data = None
    if cookie:
        h['Cookie'] = '; '.join([f'tendo_session={cookie}'] + ([h['Cookie']] if 'Cookie' in h else []))
    if method != 'GET':
        h['Origin'] = origin
    if body is not None:
        h['Content-Type'] = 'application/json'
        data = json.dumps(body, ensure_ascii=False).encode()
    elif form is not None:
        h['Content-Type'] = 'application/x-www-form-urlencoded'
        data = urllib.parse.urlencode(form).encode()
    r = urllib.request.Request(origin + path, data=data, headers=h, method=method)
    try:
        with opener.open(r, timeout=10) as x:
            status, hs, raw = x.status, x.headers, x.read()
    except urllib.error.HTTPError as e:
        status, hs, raw = e.code, e.headers, e.read()
    return status, hs, (json.loads(raw) if raw else None)

def ok(expected, method, path, body=None, cookie=None, headers=None, form=None):
    status, hs, b = req(method, path, body, cookie, headers, form)
    assert status == expected, (method, path, status, b)
    return hs, b

def login(name, password):
    hs, b = ok(201, 'POST', '/api/v1/session', {'login': name, 'password': password})
    cookie = hs['Set-Cookie'].split(';', 1)[0]
    key, _, token = cookie.partition('=')
    assert key == 'tendo_session' and len(token) == 43, cookie
    return token, b

def all_pages(path, cookie):
    out, cursor = [], None
    while True:
        sep = '&' if '?' in path else '?'
        page_path = path + (f'{sep}cursor={cursor}' if cursor else '')
        hs, b = ok(200, 'GET', page_path, cookie=cookie)
        out.append({'path': page_path, 'etag': hs.get('ETag'), 'body': b})
        cursor = b.get('nextCursor')
        if not cursor:
            return out

def capture(state):
    cookie, hid = state['ownerSession'], state['householdId']
    base = f'/api/v1/households/{hid}'
    hs, b = ok(200, 'GET', base, cookie=cookie)
    snap = {'household': {'etag': hs.get('ETag'), 'body': b}, 'members': all_pages(f'{base}/members?limit=1', cookie)}
    for archived in ('false', 'true'):
        snap[f'subjects archived={archived}'] = all_pages(f'{base}/subjects?archived={archived}&limit=2', cookie)
    item_ids = set()
    for done in ('false', 'true'):
        for archived in ('false', 'true'):
            pages = all_pages(f'{base}/items?done={done}&archived={archived}&limit=2', cookie)
            snap[f'items done={done} archived={archived}'] = pages
            item_ids.update(i['id'] for p in pages for i in p['body']['items'])
    assert item_ids == set(state['items'].values()), ('listed items differ from created items', item_ids, state['items'])
    for query in ('q=%C5%BDofie', 'q=%25_%5C'):
        pages = all_pages(f'{base}/items?{query}', cookie)
        summary = ok(200, 'GET', f'{base}/items/summary?{query}', cookie=cookie)[1]
        found = [item for page in pages for item in page['body']['items']]
        assert len(found) == 1 and found[0]['id'] == state['items']['search_literal'], (query, found, state['items']['search_literal'])
        assert summary['total'] == 1, (query, summary)
        snap[f'search {query}'] = {'pages': pages, 'summary': summary}
        assert sum(len(page['body']['items']) for page in pages) == summary['total'], (query, pages, summary)
    for name, iid in sorted(state['items'].items()):
        hs, b = ok(200, 'GET', f'{base}/items/{iid}', cookie=cookie)
        snap[f'item {name}'] = {'etag': hs.get('ETag'), 'body': b}
        snap[f'completions {name}'] = all_pages(f'{base}/items/{iid}/completions?limit=1', cookie)
    # v5 state: invitation history, connected apps, MCP policy and its audit, accounts.
    snap['invitations'] = all_pages(f'{base}/invitations?limit=2', cookie)
    snap['own mcp grants'] = all_pages('/api/v1/mcp/grants?limit=1', cookie)
    snap['admin accounts'] = all_pages('/api/v1/admin/accounts?limit=2', cookie)
    # These requests move the owner's own last activity once a minute (ADR 0030), so only that value
    # may differ after the restore. Every other account's is compared, and so is the stored column.
    owners = [a for p in snap['admin accounts'] for a in p['body']['items'] if a['userId'] == state['ownerId']]
    assert len(owners) == 1 and owners[0].pop('lastActivityAt'), ('owner last activity', owners)
    snap['admin owner mcp grants'] = all_pages(f'/api/v1/admin/accounts/{state["ownerId"]}/mcp-grants?limit=1', cookie)
    snap['mcp policy events'] = all_pages('/api/v1/admin/mcp-policy-events?limit=2', cookie)
    for name, path in (('installation mcp policy', '/api/v1/admin/mcp-policy'), ('member mcp policy', f'/api/v1/admin/accounts/{state["memberId"]}/mcp-policy')):
        hs, b = ok(200, 'GET', path, cookie=cookie)
        snap[name] = {'etag': hs.get('ETag'), 'body': b}
    return snap

MCP_REDIRECT = 'http://127.0.0.1:9/callback'

def mcp_connect(client_id, session):
    """PKCE authorization through the consent API with a signed-in session."""
    verifier = base64.urlsafe_b64encode(os.urandom(32)).rstrip(b'=').decode()
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b'=').decode()
    query = urllib.parse.urlencode({'response_type': 'code', 'client_id': client_id, 'redirect_uri': MCP_REDIRECT, 'code_challenge': challenge,
                                    'code_challenge_method': 'S256', 'state': 'backup', 'resource': origin + '/mcp'})
    status, hs, _ = req('GET', '/oauth/authorize?' + query)
    location = hs.get('Location', '')
    assert status == 303 and location.startswith('/connect#request='), (status, location)
    binding = next(c.split(';', 1)[0] for c in hs.get_all('Set-Cookie') or [] if c.startswith('tendo_mcp_consent='))
    _, decision = ok(200, 'POST', f'/api/v1/mcp/authorization-requests/{location.split("=", 1)[1]}/decision', {'decision': 'approve'}, session, {'Cookie': binding})
    code = urllib.parse.parse_qs(urllib.parse.urlsplit(decision['redirectTo']).query)['code'][0]
    return ok(200, 'POST', '/oauth/token', form={'grant_type': 'authorization_code', 'code': code, 'redirect_uri': MCP_REDIRECT,
                                                 'client_id': client_id, 'code_verifier': verifier})[1]

def mcp_refresh(client_id, refresh_token, expected=200):
    status, _, b = req('POST', '/oauth/token', form={'grant_type': 'refresh_token', 'refresh_token': refresh_token, 'client_id': client_id})
    assert status == expected, ('refresh', status, b)
    return b

def mcp_call(access):
    return req('POST', '/mcp', {'jsonrpc': '2.0', 'id': 1, 'method': 'tools/call', 'params': {'name': 'list_households', 'arguments': {}}},
               headers={'Authorization': 'Bearer ' + access, 'Accept': 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25'})

def mcp_households(access):
    status, _, b = mcp_call(access)
    assert status == 200, ('mcp', status, b)
    return {(h['id'], h['name'], h['role']) for h in b['result']['structuredContent']['households']}

def mcp_refused(access):
    status, _, b = mcp_call(access)
    assert status == 401 and b['error'] == 'invalid_token', ('mcp after revocation', status, b)

def own_grant_ids(session):
    return {g['id'] for page in all_pages('/api/v1/mcp/grants?limit=100', session) for g in page['body']['items']}

def populate():
    owner_password = os.urandom(18).hex()
    member_password = os.urandom(18).hex()
    ok(201, 'PUT', '/api/v1/auth/setup', {'login': 'owner_backup', 'password': owner_password, 'householdName': 'Novákovi 家族', 'timezone': 'Europe/Prague'}, headers={'X-Tendo-Setup-Token': os.environ['TENDO_SETUP_TOKEN']})
    owner, session = login('owner_backup', owner_password)
    hid = session['defaultHouseholdId']
    base = f'/api/v1/households/{hid}'
    person_key='backup-subject-person'
    _, person = ok(201, 'POST', f'{base}/subjects', {'name': 'Žofie', 'type': 'person'}, owner, {'Idempotency-Key': person_key})
    _, car = ok(201, 'POST', f'{base}/subjects', {'name': 'Octavia', 'type': 'vehicle'}, owner, {'Idempotency-Key': 'backup-subject-car'})
    _, old = ok(201, 'POST', f'{base}/subjects', {'name': 'Old shed', 'type': 'home'}, owner, {'Idempotency-Key': 'backup-subject-old'})
    ok(200, 'PATCH', f'{base}/subjects/{old["id"]}', {'archived': True}, owner, {'If-Match': '"1"'})
    _, invitation = ok(201, 'POST', f'{base}/invitations', {}, owner, {'Idempotency-Key': 'backup-member'})
    ok(201, 'POST', '/api/v1/auth/invitations/accept', {'token': invitation['token'], 'login': 'member_backup', 'password': member_password})
    login('member_backup', member_password)
    # Two more accounts: one leaves through member removal, one is deleted (v5). Accepting
    # with a new account allows 5 requests per minute per IP; installation A makes 3.
    extra_passwords = {}
    for name in ('leaver_backup', 'gone_backup'):
        extra_passwords[name] = os.urandom(18).hex()
        _, extra = ok(201, 'POST', f'{base}/invitations', {}, owner, {'Idempotency-Key': f'backup-{name}'})
        ok(201, 'POST', '/api/v1/auth/invitations/accept', {'token': extra['token'], 'login': name, 'password': extra_passwords[name]})
    _, members = ok(200, 'GET', f'{base}/members', cookie=owner)
    ids = {m['login']: m['userId'] for m in members['items']}
    member_id = ids['member_backup']

    items = {}
    item_keys = {}
    def create(name, body):
        key = f'backup-item-{name}'
        _, b = ok(201, 'POST', f'{base}/items', body, owner, {'Idempotency-Key': key})
        items[name] = b['id']
        item_keys[name] = key
        return b
    def complete(name, version, key, completed_on):
        _, b = ok(201, 'POST', f'{base}/items/{items[name]}/completions', {'completedOn': completed_on}, owner, {'If-Match': f'"{version}"', 'Idempotency-Key': key})
        return b
    # Past dates stay needs_attention and future dates stay upcoming for the whole run.
    create('search_literal', {'title': 'Find 100%_\\filter, please', 'notes': 'Žofie家族', 'subjectId': person['id']})
    create('oneoff', {'title': 'Book dental check', 'subjectId': person['id'], 'notes': 'Ask about the\nwinter slot.', 'attentionOn': '2025-03-01', 'responsibleUserId': member_id})
    fixed = create('fixed_historical', {'title': 'Replace water filter', 'subjectId': person['id'], 'historicalCompletedOn': '2024-01-31', 'recurrence': {'intervalValue': 1, 'intervalUnit': 'month', 'mode': 'fixed'}})
    assert fixed['attentionOn'] == '2024-02-29' and fixed['attention'] == 'needs_attention', fixed
    create('fluid', {'title': 'Water the plants', 'subjectId': person['id'], 'attentionOn': '2025-01-01', 'recurrence': {'intervalValue': 1, 'intervalUnit': 'week', 'mode': 'after_completion'}})
    fluid_receipt = complete('fluid', 1, 'restore-replay-key', '2025-01-05')
    assert fluid_receipt['nextAttentionOn'] == '2025-01-12', fluid_receipt
    create('yearly', {'title': 'Car inspection', 'subjectId': car['id'], 'attentionOn': '2020-03-01', 'recurrence': {'intervalValue': 1, 'intervalUnit': 'year', 'mode': 'fixed'}})
    complete('yearly', 1, 'yearly-1', '2025-02-01')
    second = complete('yearly', 2, 'yearly-2', '2025-02-02')
    ok(200, 'PATCH', f'{base}/items/{items["yearly"]}/completions/{second["id"]}', {'undone': True}, owner, {'If-Match': '"3"'})
    create('done_oneoff', {'title': 'Buy winter tyres', 'subjectId': car['id']})
    complete('done_oneoff', 1, 'done-1', '2025-02-03')
    create('archived', {'title': 'Paint the fence', 'subjectId': person['id'], 'attentionOn': '2031-05-01'})
    ok(200, 'PATCH', f'{base}/items/{items["archived"]}', {'archived': True}, owner, {'If-Match': '"1"'})
    _, pending = ok(201, 'POST', f'{base}/invitations', {}, owner, {'Idempotency-Key': 'backup-pending'})
    state = {'ownerSession': owner, 'ownerPassword': owner_password, 'memberPassword': member_password, 'householdId': hid,
             'personId': person['id'], 'subjectKey': person_key, 'items': items, 'itemKeys': item_keys, 'fluidReceipt': fluid_receipt, 'pendingToken': pending['token'],
             'ownerId': ids['owner_backup'], 'memberId': member_id, 'leaverId': ids['leaver_backup'], 'goneId': ids['gone_backup'], 'extraPasswords': extra_passwords}
    save(state)

def load():
    with open(state_path, encoding='utf-8') as f:
        return json.load(f)

def save(state):
    with open(state_path, 'w', encoding='utf-8') as f:
        json.dump(state, f, ensure_ascii=False)

def populate_v5():
    """v5-only data, after the CLI granted instance administration to member_backup and
    gone_backup: a revoked invitation, a member removal, MCP grants (live with a consumed
    refresh token, revoked by the user, revoked by account deletion), an administrator MCP
    override and an account deletion that revokes an instance-administrator grant."""
    state = load()
    owner, hid = state['ownerSession'], state['householdId']
    base = f'/api/v1/households/{hid}'
    _, revoked = ok(201, 'POST', f'{base}/invitations', {}, owner, {'Idempotency-Key': 'backup-revoked'})
    ok(204, 'DELETE', f'{base}/invitations/{revoked["id"]}', cookie=owner)
    hs, _ = ok(200, 'GET', f'{base}/accounts/{state["leaverId"]}', cookie=owner)
    ok(204, 'DELETE', f'{base}/accounts/{state["leaverId"]}', cookie=owner, headers={'If-Match': hs['ETag']})
    _, client = ok(201, 'POST', '/oauth/register', {'redirect_uris': [MCP_REDIRECT], 'client_name': 'Backup Smoke Client'})
    cid = client['client_id']
    first = mcp_connect(cid, owner)
    live_id, = own_grant_ids(owner)
    rotated = mcp_refresh(cid, first['refresh_token'])
    assert mcp_households(rotated['access_token']) == {(hid, 'Novákovi 家族', 'admin')}
    mcp_connect(cid, owner)
    user_revoked, = own_grant_ids(owner) - {live_id}
    ok(204, 'DELETE', f'/api/v1/mcp/grants/{user_revoked}', cookie=owner)
    gone, _ = login('gone_backup', state['extraPasswords']['gone_backup'])
    gone_tokens = mcp_connect(cid, gone)
    hs, _ = ok(200, 'GET', f'/api/v1/admin/accounts/{state["memberId"]}/mcp-policy', cookie=owner)
    ok(200, 'PUT', f'/api/v1/admin/accounts/{state["memberId"]}/mcp-policy', {'enabled': False, 'maxScopes': ['tendo:read']}, owner, {'If-Match': hs['ETag']})
    ok(204, 'POST', '/api/v1/admin/account-deletions', {'userId': state['goneId'], 'confirmLogin': 'gone_backup'}, owner)
    state.update(mcpClientId=cid, liveGrantId=live_id, consumedRefresh=first['refresh_token'], liveRefresh=rotated['refresh_token'], revokedToken=revoked['token'], goneRefresh=gone_tokens['refresh_token'])
    state['before'] = capture(state)
    attention = {i['attention'] for p in state['before']['items done=false archived=false'] for i in p['body']['items']}
    assert 'needs_attention' in attention, attention
    assert [g['id'] for p in state['before']['own mcp grants'] for g in p['body']['items']] == [live_id], state['before']['own mcp grants']
    save(state)

def verify():
    state = load()
    after = capture(state)
    assert after.keys() == state['before'].keys(), (sorted(after), sorted(state['before']))
    for key in state['before']:
        assert after[key] == state['before'][key], ('restored response differs', key, state['before'][key], after[key])
    print(f'{len(after)} captured responses identical after restore (bodies and ETags)')

def exercise_v5(state, member):
    """The restored v5 state still governs access, not only reads back equal."""
    base = f'/api/v1/households/{state["householdId"]}'
    assert ok(200, 'GET', '/api/v1/session', cookie=member)[1]['instanceAdmin'] is True, 'CLI instance-administrator grant lost'
    ok(200, 'GET', '/api/v1/admin/accounts', cookie=member)
    status, _, b = req('POST', '/api/v1/session', {'login': 'gone_backup', 'password': state['extraPasswords']['gone_backup']})
    assert status == 401, ('deleted account signed in after restore', status, b)
    leaver, _ = login('leaver_backup', state['extraPasswords']['leaver_backup'])
    status, _, b = req('GET', base, cookie=leaver)
    assert status == 404, ('removed member regained the household', status, b)
    status, _, b = req('POST', '/api/v1/auth/invitations/accept', {'token': state['revokedToken'], 'login': 'revived_backup', 'password': os.urandom(18).hex()})
    assert status == 404 and b['code'] == 'invalid_invitation', ('revoked invitation accepted after restore', status, b)
    # The live grant refreshes; replaying the refresh token consumed before the backup is
    # detected from the restored digest and revokes the grant.
    cid = state['mcpClientId']
    tokens = mcp_refresh(cid, state['liveRefresh'])
    assert mcp_households(tokens['access_token']) == {(state['householdId'], 'Novákovi 家族', 'admin')}
    replay = mcp_refresh(cid, state['consumedRefresh'], 400)
    assert replay['error'] == 'invalid_grant', replay
    mcp_refused(tokens['access_token'])
    mcp_refresh(cid, tokens['refresh_token'], 400)
    # The grant revoked by the account deletion stays revoked.
    assert mcp_refresh(cid, state['goneRefresh'], 400)['error'] == 'invalid_grant'
    # The administrator's override still switches the member's AI apps off.
    _, policy = ok(200, 'GET', f'/api/v1/admin/accounts/{state["memberId"]}/mcp-policy', cookie=member)
    assert policy['enabled'] is False and policy['maxScopes'] == ['tendo:read'] and policy['effectiveScopes'] == [], policy
    _, settings = ok(200, 'GET', '/api/v1/mcp/settings', cookie=member)
    assert settings['effectiveScopes'] == [], ('restored override no longer applies', settings)

def exercise():
    state = load()
    member, _ = login('member_backup', state['memberPassword'])
    owner, _ = login('owner_backup', state['ownerPassword'])
    base = f'/api/v1/households/{state["householdId"]}'
    fluid = state['items']['fluid']
    before = state['before']['item fluid']
    # The subject creation idempotency record survives restore without creating a row.
    subjects_before = all_pages(f'{base}/subjects?archived=false&limit=100', owner)
    sh_before, _ = ok(200, 'GET', f'{base}/subjects/{state["personId"]}', cookie=owner)
    rh, subject_replay = ok(201, 'POST', f'{base}/subjects', {'name': 'Žofie', 'type': 'person'}, owner, {'Idempotency-Key': state['subjectKey']})
    assert rh['Location'] == f'{base}/subjects/{state["personId"]}' and rh['ETag'] == sh_before['ETag'], dict(rh)
    sh_after, _ = ok(200, 'GET', f'{base}/subjects/{state["personId"]}', cookie=owner)
    assert sh_after['ETag'] == sh_before['ETag'], ('replay changed subject version', sh_before['ETag'], sh_after['ETag'])
    subjects_after = all_pages(f'{base}/subjects?archived=false&limit=100', owner)
    assert subject_replay['id'] == state['personId'] and subjects_after == subjects_before, (subject_replay, subjects_before, subjects_after)
    # The item creation idempotency records survive restore without creating rows or completions.
    items_before = all_pages(f'{base}/items?done=false&archived=false&limit=100', owner)
    _, item_replay = ok(201, 'POST', f'{base}/items', {'title': 'Replace water filter', 'subjectId': state['personId'], 'historicalCompletedOn': '2024-01-31', 'recurrence': {'intervalValue': 1, 'intervalUnit': 'month', 'mode': 'fixed'}}, owner, {'Idempotency-Key': state['itemKeys']['fixed_historical']})
    assert item_replay['id'] == state['items']['fixed_historical'], item_replay
    items_after = all_pages(f'{base}/items?done=false&archived=false&limit=100', owner)
    assert items_after == items_before, ('item replay changed rows', items_before, items_after)
    historical_history = all_pages(f'{base}/items/{item_replay["id"]}/completions?limit=100', owner)
    assert sum(len(page['body']['items']) for page in historical_history) == 1, ('historical replay duplicated completion', historical_history)
    # The completion idempotency record survives restore: the same key replays the stored receipt.
    _, replay = ok(201, 'POST', f'{base}/items/{fluid}/completions', {'completedOn': '2025-01-05'}, owner, {'If-Match': before['etag'], 'Idempotency-Key': 'restore-replay-key'})
    assert replay == state['fluidReceipt'], (replay, state['fluidReceipt'])
    hs, item = ok(200, 'GET', f'{base}/items/{fluid}', cookie=owner)
    assert hs['ETag'] == before['etag'] and item == before['body'], ('replay changed the item', item)
    hs, undone = ok(200, 'PATCH', f'{base}/items/{fluid}/completions/{replay["id"]}', {'undone': True}, owner, {'If-Match': hs['ETag']})
    assert undone['undoneAt'] is not None, undone
    _, item = ok(200, 'GET', f'{base}/items/{fluid}', cookie=owner)
    assert item['attentionOn'] == '2025-01-01' and item['lastCompletedOn'] is None, item
    _, subject = ok(201, 'POST', f'{base}/subjects', {'name': 'Garden', 'type': 'home'}, owner, {'Idempotency-Key': 'post-restore-garden'})
    _, created = ok(201, 'POST', f'{base}/items', {'title': 'Trim the hedge, 100%_\\\\', 'notes': 'Zahrada Šťovík', 'subjectId': subject['id']}, owner, {'Idempotency-Key': 'post-restore-item-hedge'})
    assert created['attention'] == 'needs_attention', created
    search_query = 'STOVIK'
    search_list = ok(200, 'GET', f'{base}/items?q={search_query}', cookie=owner)[1]
    search_summary = ok(200, 'GET', f'{base}/items/summary?q={search_query}', cookie=owner)[1]
    assert any(row['id'] == created['id'] for row in search_list['items']) and search_summary['total'] == 1, (search_list, search_summary)
    edited = ok(200, 'PATCH', f'{base}/items/{created["id"]}', {'title': 'Trim hedge literal 100%_\\\\', 'notes': 'rodina'}, owner, {'If-Match': '"1"'})[1]
    assert ok(200, 'GET', f'{base}/items?q=rodina', cookie=owner)[1]['items'][0]['id'] == created['id'], edited
    assert ok(200, 'GET', f'{base}/items?q=STOVIK', cookie=owner)[1]['items'] == [], 'old notes search still matches after notes edit'
    item_count_before_replay = len(all_pages(f'{base}/items?done=false&archived=false&limit=100', owner)[0]['body']['items'])
    _, created_replay = ok(201, 'POST', f'{base}/items', {'title': 'Trim the hedge, 100%_\\\\', 'notes': 'Zahrada Šťovík', 'subjectId': subject['id']}, owner, {'Idempotency-Key': 'post-restore-item-hedge'})
    assert created_replay['id'] == created['id'], created_replay
    item_count_after_replay = len(all_pages(f'{base}/items?done=false&archived=false&limit=100', owner)[0]['body']['items'])
    assert item_count_after_replay == item_count_before_replay, (item_count_before_replay, item_count_after_replay)
    _, members = ok(200, 'GET', f'{base}/members', cookie=owner)
    ok(201, 'POST', '/api/v1/auth/invitations/accept', {'token': state['pendingToken'], 'login': 'late_member', 'password': os.urandom(18).hex()})
    _, grown = ok(200, 'GET', f'{base}/members', cookie=owner)
    assert len(grown['items']) == len(members['items']) + 1 and 'late_member' in {m['login'] for m in grown['items']}, grown
    exercise_v5(state, member)
    print('restored installation accepts sign-in, completion replay, undo, new records, the pending invitation, and keeps v5 grants, removals, deletions and MCP replay detection')

{'populate': populate, 'populate_v5': populate_v5, 'verify': verify, 'exercise': exercise}[phase]()
PY

# Installation A: populate a household through the public API, then back it up.
POSTGRES_PASSWORD=$(openssl rand -hex 32)
TENDO_DATABASE_PASSWORD=$(openssl rand -hex 32)
TENDO_SETUP_TOKEN=$(openssl rand -base64 32)
"${compose_a[@]}" up -d --build --wait --wait-timeout 120
wait_ready
api populate
# Instance-administrator state from the documented recovery command (grant_source cli):
# one grant survives, the other is revoked by the account deletion in populate_v5.
for login in member_backup gone_backup; do
  granted=$("${compose_a[@]}" exec -T app /tendo instance-admin grant --login "$login")
  grep -qx "granted instance administrator to $login" <<<"$granted" || { printf 'instance-admin grant failed for %s: %s\n' "$login" "$granted" >&2; exit 1; }
done
api populate_v5
"${compose_a[@]}" stop app
snapshot_tables "${compose_a[@]}" >"$temp_dir/tables-before.txt"
grep -q '^items=7 md5=' "$temp_dir/tables-before.txt"
# The v5 data classes are really in the backup, as content rather than just tables.
"${compose_a[@]}" exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U postgres -d tendo <<'SQL'
DO $$ BEGIN
  IF (SELECT string_agg(u.login || ':' || g.grant_source, ',' ORDER BY u.login) FROM instance_admins g JOIN user_accounts u ON u.id = g.user_id) IS DISTINCT FROM 'member_backup:cli,owner_backup:setup'
    THEN RAISE EXCEPTION 'unexpected instance administrators'; END IF;
  IF (SELECT count(*) FROM instance_admin_revocations WHERE grant_source = 'cli' AND reason = 'account_deletion') <> 1
    OR (SELECT count(*) FROM account_deletions) <> 1
    OR (SELECT count(*) FROM user_accounts WHERE deleted_at IS NOT NULL AND login LIKE '~deleted-%') <> 1
    THEN RAISE EXCEPTION 'account deletion state missing'; END IF;
  IF NOT EXISTS (SELECT 1 FROM household_member_removals r JOIN user_accounts u ON u.id = r.target_user_id WHERE u.login = 'leaver_backup')
    OR EXISTS (SELECT 1 FROM household_memberships m JOIN user_accounts u ON u.id = m.user_id WHERE u.login = 'leaver_backup')
    THEN RAISE EXCEPTION 'member removal state missing'; END IF;
  IF (SELECT count(*) FROM household_invitations WHERE revoked_at IS NOT NULL AND token_hash IS NULL) <> 1
    OR (SELECT count(*) FROM household_invitations WHERE revoked_at IS NULL AND accepted_at IS NULL AND token_hash IS NOT NULL) <> 1
    THEN RAISE EXCEPTION 'invitation digest state missing'; END IF;
  IF (SELECT string_agg(coalesce(revoke_reason, 'live'), ',' ORDER BY revoke_reason NULLS FIRST) FROM mcp_grants) IS DISTINCT FROM 'live,account_deletion,user'
    THEN RAISE EXCEPTION 'MCP grant states missing'; END IF;
  IF (SELECT count(*) FILTER (WHERE consumed_at IS NOT NULL) || '/' || count(*) FROM mcp_refresh_tokens) <> '1/2'
    OR NOT EXISTS (SELECT 1 FROM mcp_access_tokens a JOIN mcp_grants g ON g.id = a.grant_id WHERE g.revoked_at IS NULL)
    THEN RAISE EXCEPTION 'MCP token digests missing'; END IF;
  IF NOT EXISTS (SELECT 1 FROM mcp_account_policies p JOIN user_accounts u ON u.id = p.user_id WHERE u.login = 'member_backup' AND p.admin_enabled = false AND p.admin_max_scopes = ARRAY['tendo:read'])
    OR NOT EXISTS (SELECT 1 FROM mcp_policy_events WHERE policy = 'account')
    THEN RAISE EXCEPTION 'MCP policy override missing'; END IF;
END $$;
SQL
# Documented backup command (docs/admin/backup-restore.md).
"${compose_a[@]}" exec -T postgres pg_dump -U postgres -d tendo --format=custom >"$temp_dir/tendo-backup.dump"
test -s "$temp_dir/tendo-backup.dump"
"${compose_a[@]}" down --volumes --remove-orphans

# Installation B: new volume and new credentials; the dump carries no role passwords.
POSTGRES_PASSWORD=$(openssl rand -hex 32)
TENDO_DATABASE_PASSWORD=$(openssl rand -hex 32)
TENDO_SETUP_TOKEN=
# Documented restore commands (docs/admin/backup-restore.md).
"${compose_b[@]}" up -d --wait --wait-timeout 90 postgres
tables=$("${compose_b[@]}" exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d tendo -At -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")
if [[ "$tables" != 0 ]]; then printf 'Restore target is not empty: %s tables\n' "$tables" >&2; exit 1; fi
# initdb no longer creates the role, so bootstrap the restricted role before restoring.
"${compose_b[@]}" run -T --rm --no-deps --build app ensure-role
"${compose_b[@]}" exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d tendo -At -c "SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname='tendo'" | grep -qx 0 \
  || { printf 'ensure-role created role tendo with role memberships\n' >&2; exit 1; }
"${compose_b[@]}" exec -T postgres pg_restore --exit-on-error --single-transaction -U postgres -d tendo <"$temp_dir/tendo-backup.dump"
# Compared before the app starts: its startup retention sweeps may legitimately delete
# expired MCP token digests, which is app behavior, not restore fidelity.
snapshot_tables "${compose_b[@]}" >"$temp_dir/tables-after.txt"
if ! diff -u "$temp_dir/tables-before.txt" "$temp_dir/tables-after.txt"; then
  printf 'Restored table contents differ from the backed-up installation\n' >&2
  exit 1
fi
"${compose_b[@]}" up -d --build --wait --wait-timeout 120
wait_ready
api verify
api exercise
"${compose_b[@]}" exec -T postgres psql -X -v ON_ERROR_STOP=1 -U tendo -d tendo <<'SQL'
DO $$ BEGIN
  IF (SELECT count(*) FROM items) <> 8 THEN RAISE EXCEPTION 'runtime role cannot read restored items'; END IF;
  BEGIN
    DELETE FROM items;
    RAISE EXCEPTION 'restored runtime role unexpectedly deleted items';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    TRUNCATE item_completions;
    RAISE EXCEPTION 'restored runtime role unexpectedly truncated completions';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- Migration 033: a raw household delete would cascade into its history and
  -- audits. Permanent deletion goes only through the audited
  -- public.delete_household function (migration 034, ADR 0025), so this refusal
  -- is still the runtime role's own boundary.
  BEGIN
    DELETE FROM households;
    RAISE EXCEPTION 'restored runtime role unexpectedly deleted households';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
-- Restored CHECK and foreign-key constraints still reject invalid runtime writes, and rejected rows do not persist.
DO $$
DECLARE
  template items%ROWTYPE;
BEGIN
  SELECT * INTO STRICT template FROM items ORDER BY id LIMIT 1;
  BEGIN
    INSERT INTO items (household_id, subject_id, title) VALUES (template.household_id, template.subject_id, ' ');
    RAISE EXCEPTION 'restored CHECK constraint accepted a blank title';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO items (household_id, subject_id, title) VALUES (template.household_id, '00000000-0000-7000-8000-000000000000', 'orphan');
    RAISE EXCEPTION 'restored foreign key accepted an unknown subject';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  IF (SELECT count(*) FROM items) <> 8 THEN RAISE EXCEPTION 'rejected item rows persisted'; END IF;
END $$;
SQL
# Restore safety, using the real household dump.
psql_b=("${compose_b[@]}" exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres)
"${psql_b[@]}" -d tendo -At -c "SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication OR rolinherit FROM pg_roles WHERE rolname='tendo'" | grep -qx f \
  || { printf 'Restored runtime role tendo is privileged\n' >&2; exit 1; }
"${psql_b[@]}" -d tendo -At -c "SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname='tendo'" | grep -qx 0 \
  || { printf 'Restored runtime role tendo has role memberships\n' >&2; exit 1; }
# Documented side-by-side backup test (docs/admin/backup-restore.md) succeeds into a new database.
"${compose_b[@]}" exec -T postgres sh -ec 'createdb -U postgres tendo_restore_test && pg_restore --exit-on-error --single-transaction -U postgres -d tendo_restore_test' <"$temp_dir/tendo-backup.dump"
restored_items=$("${psql_b[@]}" -d tendo_restore_test -At -c 'SELECT count(*) FROM items')
[[ "$restored_items" == 7 ]] || { printf 'Side-by-side restore item count is %s, expected 7\n' "$restored_items" >&2; exit 1; }
# The same command refuses an existing database and leaves it unchanged.
"${psql_b[@]}" -d postgres -c 'CREATE DATABASE tendo_existing_restore;' >/dev/null
"${psql_b[@]}" -d tendo_existing_restore -c "CREATE TABLE sentinel (value text); INSERT INTO sentinel VALUES ('preserved');" >/dev/null
if "${compose_b[@]}" exec -T postgres sh -ec 'createdb -U postgres tendo_existing_restore && pg_restore --exit-on-error --single-transaction -U postgres -d tendo_existing_restore' <"$temp_dir/tendo-backup.dump" >"$temp_dir/existing.out" 2>&1; then
  printf 'Restore unexpectedly proceeded against an existing database\n' >&2
  exit 1
fi
"${psql_b[@]}" -d tendo_existing_restore -c "DO \$\$ BEGIN
  IF (SELECT value FROM sentinel) <> 'preserved' THEN RAISE EXCEPTION 'sentinel changed'; END IF;
  IF to_regclass('public.items') IS NOT NULL THEN RAISE EXCEPTION 'refused restore wrote household tables'; END IF;
END \$\$;" >/dev/null
# A truncated archive fails as corrupt and leaves nothing behind.
"${psql_b[@]}" -d postgres -c 'CREATE DATABASE tendo_corrupt_restore;' >/dev/null
dump_size=$(stat -c %s "$temp_dir/tendo-backup.dump")
(( dump_size >= 100 )) || { printf 'Backup archive unexpectedly small: %s bytes\n' "$dump_size" >&2; exit 1; }
head -c "$((dump_size / 2))" "$temp_dir/tendo-backup.dump" >"$temp_dir/corrupt.dump"
if "${compose_b[@]}" exec -T postgres pg_restore --exit-on-error --single-transaction -U postgres -d tendo_corrupt_restore <"$temp_dir/corrupt.dump" >"$temp_dir/corrupt.out" 2>&1; then
  printf 'Truncated archive unexpectedly restored successfully\n' >&2
  exit 1
fi
if ! grep -qiE 'unexpected end|could not read|could not find header|truncated|corrupt' "$temp_dir/corrupt.out"; then
  printf 'Truncated archive failed for an unexpected reason\n' >&2
  exit 1
fi
"${psql_b[@]}" -d tendo_corrupt_restore -c "DO \$\$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname='public') THEN RAISE EXCEPTION 'failed restore left tables'; END IF;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname IN ('unaccent','pg_trgm')) OR to_regprocedure('public.tendo_item_search_normalize(text)') IS NOT NULL OR to_regprocedure('public.tendo_item_search_pattern(text)') IS NOT NULL OR to_regclass('public.items_search_text_trgm_idx') IS NOT NULL THEN RAISE EXCEPTION 'failed restore left search objects'; END IF;
END \$\$;" >/dev/null
printf 'Full household backup/restore smoke passed, including refused existing-target and truncated-archive restores.\n'
