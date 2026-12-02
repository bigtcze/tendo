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
export POSTGRES_PASSWORD TENDO_DATABASE_PASSWORD TENDO_HOST_PORT TENDO_RESTART_POLICY TENDO_DB_TIMEOUT TENDO_SHUTDOWN_TIMEOUT TENDO_PUBLIC_URL TENDO_TRUSTED_PROXY_CIDRS TENDO_SETUP_TOKEN TENDO_OIDC_ISSUER TENDO_OIDC_CLIENT_ID TENDO_OIDC_CLIENT_SECRET TENDO_OIDC_CLIENT_SECRET_FILE TENDO_OIDC_DISPLAY_NAME
TENDO_OIDC_ISSUER=
TENDO_OIDC_CLIENT_ID=
TENDO_OIDC_CLIENT_SECRET=
TENDO_OIDC_CLIENT_SECRET_FILE=
TENDO_OIDC_DISPLAY_NAME=
TENDO_TRUSTED_PROXY_CIDRS=
TENDO_RESTART_POLICY=no
TENDO_DB_TIMEOUT=2
TENDO_SHUTDOWN_TIMEOUT=10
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

# Exact row counts for every base table in schema public, plus the migration ledger.
snapshot_counts() {
  "$@" exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d tendo -At <<'SQL'
SELECT table_name || '=' || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', table_schema, table_name), false, true, '')))[1]::text
FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name;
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
import json, os, sys, urllib.error, urllib.parse, urllib.request

origin = os.environ['HOUSEHOLD_SMOKE_ORIGIN']
state_path = os.environ['HOUSEHOLD_SMOKE_STATE']
phase = sys.argv[1]

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None
opener = urllib.request.build_opener(NoRedirect)

def req(method, path, body=None, cookie=None, headers=None):
    path = urllib.parse.quote(path, safe='/:?=&%')
    h = dict(headers or {})
    data = None
    if cookie:
        h['Cookie'] = f'tendo_session={cookie}'
    if method != 'GET':
        h['Origin'] = origin
    if body is not None:
        h['Content-Type'] = 'application/json'
        data = json.dumps(body, ensure_ascii=False).encode()
    r = urllib.request.Request(origin + path, data=data, headers=h, method=method)
    try:
        with opener.open(r, timeout=10) as x:
            status, hs, raw = x.status, x.headers, x.read()
    except urllib.error.HTTPError as e:
        status, hs, raw = e.code, e.headers, e.read()
    return status, hs, (json.loads(raw) if raw else None)

def ok(expected, method, path, body=None, cookie=None, headers=None):
    status, hs, b = req(method, path, body, cookie, headers)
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
        cursor = b['nextCursor']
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
    return snap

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
    _, members = ok(200, 'GET', f'{base}/members', cookie=owner)
    member_id = next(m['userId'] for m in members['items'] if m['login'] == 'member_backup')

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
             'personId': person['id'], 'subjectKey': person_key, 'items': items, 'itemKeys': item_keys, 'fluidReceipt': fluid_receipt, 'pendingToken': pending['token']}
    state['before'] = capture(state)
    attention = {i['attention'] for p in state['before']['items done=false archived=false'] for i in p['body']['items']}
    assert 'needs_attention' in attention, attention
    with open(state_path, 'w', encoding='utf-8') as f:
        json.dump(state, f, ensure_ascii=False)

def verify():
    with open(state_path, encoding='utf-8') as f:
        state = json.load(f)
    after = capture(state)
    assert after.keys() == state['before'].keys(), (sorted(after), sorted(state['before']))
    for key in state['before']:
        assert after[key] == state['before'][key], ('restored response differs', key, state['before'][key], after[key])
    print(f'{len(after)} captured responses identical after restore (bodies and ETags)')

def exercise():
    with open(state_path, encoding='utf-8') as f:
        state = json.load(f)
    login('member_backup', state['memberPassword'])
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
    print('restored installation accepts sign-in, completion replay, undo, new records, and the pending invitation')

{'populate': populate, 'verify': verify, 'exercise': exercise}[phase]()
PY

# Installation A: populate a household through the public API, then back it up.
POSTGRES_PASSWORD=$(openssl rand -hex 32)
TENDO_DATABASE_PASSWORD=$(openssl rand -hex 32)
TENDO_SETUP_TOKEN=$(openssl rand -base64 32)
"${compose_a[@]}" up -d --build --wait --wait-timeout 120
wait_ready
api populate
"${compose_a[@]}" stop app
snapshot_counts "${compose_a[@]}" >"$temp_dir/counts-before.txt"
grep -qx 'items=7' "$temp_dir/counts-before.txt"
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
"${compose_b[@]}" up -d --build --wait --wait-timeout 120
wait_ready
snapshot_counts "${compose_b[@]}" >"$temp_dir/counts-after.txt"
if ! diff -u "$temp_dir/counts-before.txt" "$temp_dir/counts-after.txt"; then
  printf 'Restored row counts differ from the backed-up installation\n' >&2
  exit 1
fi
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
  -- Migration 033: a household delete would cascade into its history and audits.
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
