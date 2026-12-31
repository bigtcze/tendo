#!/usr/bin/env bash
set -Eeuo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
project="tendo-setup-smoke-${GITHUB_RUN_ID:-local}-$$-${RANDOM}"
export COMPOSE_PROJECT_NAME=$project POSTGRES_PASSWORD TENDO_DATABASE_PASSWORD
export TENDO_HOST_PORT TENDO_RESTART_POLICY TENDO_DB_TIMEOUT TENDO_SHUTDOWN_TIMEOUT
export TENDO_PUBLIC_URL TENDO_TRUSTED_PROXY_CIDRS TENDO_SETUP_TOKEN
export TENDO_OIDC_ISSUER TENDO_OIDC_CLIENT_ID TENDO_OIDC_CLIENT_SECRET
export TENDO_OIDC_CLIENT_SECRET_FILE TENDO_OIDC_DISPLAY_NAME
export TENDO_SMTP_ENABLED=false TENDO_SMTP_HOST='' TENDO_SMTP_PORT='' TENDO_SMTP_SECURITY='' TENDO_SMTP_FROM_ADDRESS=''
export TENDO_SMTP_USERNAME='' TENDO_SMTP_PASSWORD='' TENDO_SMTP_PASSWORD_FILE=''
export TENDO_REGISTRATION_ENABLED=false
POSTGRES_PASSWORD=$(openssl rand -hex 32)
TENDO_DATABASE_PASSWORD=$(openssl rand -hex 32)
TENDO_SETUP_TOKEN=$(openssl rand -base64 32)
TENDO_OIDC_ISSUER=
TENDO_OIDC_CLIENT_ID=
TENDO_OIDC_CLIENT_SECRET=
TENDO_OIDC_CLIENT_SECRET_FILE=
TENDO_OIDC_DISPLAY_NAME=
TENDO_HOST_PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
TENDO_PUBLIC_URL="http://localhost:${TENDO_HOST_PORT}"
TENDO_TRUSTED_PROXY_CIDRS=
TENDO_RESTART_POLICY=no
TENDO_DB_TIMEOUT=2
TENDO_SHUTDOWN_TIMEOUT=10
compose=(docker compose --project-name "$project" -f "$root/compose.yaml" -f "$root/deploy/compose.build.yaml")
"${compose[@]}" config --format json | python3 -c 'import json,sys; c=json.load(sys.stdin); assert set(c["services"])=={"postgres","app"}, sorted(c["services"]); assert "configs" not in c, sorted(c)'
fixtures=$(mktemp)
session_fixtures=$(mktemp)
item_fixtures=$(mktemp)
temp_dir=$(mktemp -d "${TMPDIR:-/tmp}/tendo-setup-smoke.XXXXXX")
cleanup() {
  local result=$?
  trap - EXIT
  if (( result != 0 )); then
    if ! "${compose[@]}" logs --no-color >"$temp_dir/logs" 2>&1; then
      printf 'Could not collect Compose logs for failed project %s\n' "$project" >&2
    else
      python3 - "$temp_dir/logs" <<'REDACT'
import os, re, sys
text = open(sys.argv[1], encoding="utf-8").read()
for name in ("POSTGRES_PASSWORD", "TENDO_DATABASE_PASSWORD", "TENDO_SETUP_TOKEN"):
    if os.environ.get(name):
        text = text.replace(os.environ[name], "[REDACTED]")
text = re.sub(r"(?i)(POSTGRES_PASSWORD|TENDO_DATABASE_PASSWORD|TENDO_SETUP_TOKEN)(=|%3[dD])[^\s&]+", r"\1\2[REDACTED]", text)
print(text, end="", file=sys.stderr)
REDACT
    fi
  fi
  if ! "${compose[@]}" down --volumes --remove-orphans --rmi local; then
    printf 'Compose cleanup failed\n' >&2
    ((result != 0)) || result=1
  fi
  if ! rm -rf -- "$fixtures" "$session_fixtures" "$item_fixtures" "$temp_dir"; then
    printf 'API fixture cleanup failed\n' >&2
    ((result != 0)) || result=1
  fi
  exit "$result"
}
trap cleanup EXIT
origin=$TENDO_PUBLIC_URL
"${compose[@]}" up -d --build --wait --wait-timeout 120
ready=0
for _ in $(seq 1 60); do
  if curl -fsS --max-time 3 "$origin/health/ready" >/dev/null; then ready=1; break; fi
  sleep 1
done
if (( ready == 0 )); then printf 'App did not become ready: %s/health/ready\n' "$origin" >&2; exit 1; fi
app_health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$("${compose[@]}" ps -q app)")
[[ "$app_health" == healthy ]] || { printf 'App container health is %s, expected healthy\n' "$app_health" >&2; exit 1; }
python3 "$root/scripts/setup_smoke_api_capture.py" initial "$origin" "$TENDO_SETUP_TOKEN" "$fixtures"
API_RESPONSE_FIXTURES="$fixtures" node "$root/api/check-health.mjs"
"${compose[@]}" exec -T postgres psql -U postgres -d tendo \
  -v ON_ERROR_STOP=1 -c "DO \$\$ BEGIN IF (SELECT count(*) FROM user_accounts)=1 AND (SELECT count(*) FROM households)=1 AND (SELECT count(*) FROM household_memberships)=1 AND EXISTS (SELECT 1 FROM user_accounts u JOIN local_credentials c ON c.user_id=u.id JOIN household_memberships m ON m.user_id=u.id JOIN households h ON h.id=m.household_id WHERE u.login='owner_smoke' AND h.name='Veselí 家族' AND h.timezone='Europe/Prague' AND m.role='admin' AND u.default_household_id=h.id AND c.password_hash LIKE '\$argon2%') THEN RETURN; END IF; RAISE EXCEPTION 'first-owner state assertion failed'; END \$\$"
psql_command="${compose[*]} exec -T postgres psql -U postgres -d tendo -v ON_ERROR_STOP=1 -At"
SETUP_SMOKE_ORIGIN="$origin" \
  SETUP_SMOKE_FIXTURES="$session_fixtures" \
  SETUP_SMOKE_ITEM_FIXTURES="$item_fixtures" \
  SETUP_SMOKE_PSQL="$psql_command" python3 - <<'PY'
import base64,datetime,hashlib,json,os,shlex,subprocess,urllib.request,urllib.error
origin=os.environ['SETUP_SMOKE_ORIGIN']
fixtures=[]
item_fixtures=[]
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*a,**k): return None
opener=urllib.request.build_opener(NoRedirect)
def call(method,url,*,template=None,body=None,headers=None,sink=None,ensure_ascii=True):
 request_headers={**(headers or {})}
 data=None
 if body is not None:
  request_headers['Content-Type']='application/json'
  data=json.dumps(body,ensure_ascii=ensure_ascii).encode()
 request=urllib.request.Request(origin+url,data=data,headers=request_headers,method=method)
 try:
  with opener.open(request,timeout=8) as response:
   status,response_headers,raw=response.status,response.headers,response.read()
 except urllib.error.HTTPError as error:
  with error:
   status,response_headers,raw=error.code,error.headers,error.read()
 result=json.loads(raw) if raw else None
 if sink is not None:
  fixture={'path':template or url,'method':method.lower(),'status':status,'headers':{k:response_headers.get_all(k)[0] for k in response_headers.keys()}}
  if raw: fixture['body']=result
  sink.append(fixture)
 return status,response_headers,result,raw
def req(method,body=None,headers=None,record=True):
 return call(method,'/api/v1/session',template='/api/v1/session',body=body,headers=headers,sink=fixtures if record else None)
def psql(sql):
 return subprocess.run(shlex.split(os.environ['SETUP_SMOKE_PSQL'])+['-c',sql],check=True,capture_output=True,text=True).stdout.strip()
login={'login':'owner_smoke','password':'correct horse battery'}
bad,h,b,_=req('POST',{**login,'password':'wrong password value'},{'Origin':origin})
assert bad==401 and b['code']=='invalid_credentials' and 'Set-Cookie' not in h,('wrong password',bad,b)
status,_,unknown,_=req('POST',{'login':'nobody_here','password':'correct horse battery'},{'Origin':origin})
assert status==401 and unknown==b,('unknown login must match wrong password body',status,unknown)
status,_,_,_=req('POST',login,record=False);assert status==403,('login without Origin',status)
status,_,_,_=req('POST',login,{'Origin':'http://foreign.example'},record=False);assert status==403,('login foreign Origin',status)
assert psql('SELECT count(*) FROM user_sessions')=='0','failed logins created sessions'
status,_,b,_=req('GET');assert status==401 and b['code']=='unauthenticated',('anonymous session',status,b)
status,h,b,raw=req('POST',login,{'Origin':origin})
assert status==201 and h['Location']=='/api/v1/session',('login',status,b)
cookie=h['Set-Cookie']
parts=[p.strip() for p in cookie.split(';')]
name,_,token=parts[0].partition('=')
attrs=[p.lower() for p in parts[1:]]
assert name=='tendo_session' and len(token)==43,('cookie name/token',name,len(token))
assert 'httponly' in attrs and 'samesite=lax' in attrs and 'path=/' in attrs and 'max-age=2592000' in attrs,attrs
assert 'secure' not in attrs and not any(a.startswith('domain=') for a in attrs),attrs
assert token.encode() not in raw,'token leaked in body'
household=psql("SELECT default_household_id FROM user_accounts WHERE login='owner_smoke'")
assert b['login']=='owner_smoke' and b['defaultHouseholdId']==household,(b,household)
status,h,b2,_=req('GET',headers={'Cookie':f'tendo_session={token}'})
assert status==200 and b2==b and h['ETag'].startswith('"session-'),('get session',status,b2,dict(h))
digest=hashlib.sha256(token.encode()).hexdigest()
raw_hex=base64.urlsafe_b64decode(token+'=').hex()
assert psql(f"SELECT count(*) FROM user_sessions WHERE token_hash=decode('{digest}','hex')")=='1','session digest not stored'
assert psql(f"SELECT count(*) FROM user_sessions WHERE token_hash=decode('{raw_hex}','hex') OR token_hash=convert_to('{token}','UTF8')")=='0','raw token stored'
cookie_header={'Cookie':f'tendo_session={token}'}
# Self-service password change. The response carries the only copy of the
# replacement session, so the owner cookie is rotated here and the original
# password is restored afterwards to keep the later sign-ins working.
CHANGE='/api/v1/auth/password'
def change_password(current,new,headers,sink=None):
 return call('POST',CHANGE,template=CHANGE,body={'currentPassword':current,'newPassword':new},headers={**headers,'Origin':origin},sink=sink)[:3]
def rotated_session(set_cookie):
 parts=[p.strip() for p in set_cookie.split(';')]
 name,_,value=parts[0].partition('=')
 attrs=[p.lower() for p in parts[1:]]
 assert name=='tendo_session' and len(value)==43,('rotated cookie name/token',name,len(value))
 assert 'httponly' in attrs and 'samesite=lax' in attrs and 'path=/' in attrs and 'max-age=2592000' in attrs,attrs
 assert 'secure' not in attrs and not any(a.startswith('domain=') for a in attrs),attrs
 return value,{'Cookie':f'tendo_session={value}'}
owner_hash=lambda: psql("SELECT c.password_hash FROM local_credentials c JOIN user_accounts u ON u.id=c.user_id WHERE u.login='owner_smoke'")
initial_hash=owner_hash()
status,_,wrong_current=change_password('wrong password value','smoke rotated passphrase',cookie_header,sink=fixtures)
assert status==422 and wrong_current['code']=='incorrect' and wrong_current['field']=='currentPassword',('change password wrong current',status,wrong_current)
assert owner_hash()==initial_hash,'rejected password change rewrote the credential'
status,h,changed=change_password('correct horse battery','smoke rotated passphrase',cookie_header,sink=fixtures)
assert status==200 and changed['login']=='owner_smoke' and changed['userId']==b['userId'] and changed['signInMethod']=='password' and changed['defaultHouseholdId']==household,('change password',status,changed)
assert h['Cache-Control']=='no-store',dict(h)
old_token=token
token,cookie_header=rotated_session(h['Set-Cookie'])
assert owner_hash()!=initial_hash,'accepted password change did not rewrite the credential'
assert psql(f"SELECT count(*) FROM user_sessions WHERE token_hash=decode('{hashlib.sha256(old_token.encode()).hexdigest()}','hex')")=='0','old session survived the password change'
assert psql('SELECT count(*) FROM user_sessions')=='1','password change must leave exactly the replacement session'
status,_,_,_=req('GET',headers={'Cookie':f'tendo_session={old_token}'},record=False);assert status==401,('old cookie after password change',status)
status,_,current,_=req('GET',headers=cookie_header);assert status==200 and current['userId']==changed['userId'] and current['signInMethod']=='password',('session after password change',status,current)
status,_,_,_=req('POST',{'login':'owner_smoke','password':'smoke rotated passphrase'},{'Origin':origin},record=False);assert status==201,('sign in with the changed password',status)
status,h,restored=change_password('smoke rotated passphrase','correct horse battery',cookie_header)
assert status==200 and restored['userId']==changed['userId'] and restored['signInMethod']=='password',('restore password',status,restored)
token,cookie_header=rotated_session(h['Set-Cookie'])
assert owner_hash()!=initial_hash,'restored credential reuses the pre-change hash'
status,h,lh,_=call('GET','/api/v1/households',template='/api/v1/households',headers=cookie_header,sink=fixtures)
assert status==200 and lh['items'][0]['id']==household and lh['items'][0]['viewerRole']=='admin' and lh['items'][0]['viewerMembershipVersion']==1 and lh['nextCursor'] is None and 'ETag' not in h,('list households',status,lh,dict(h))
status,h,patched,_=call('PATCH','/api/v1/session',template='/api/v1/session',body={'defaultHouseholdId':household},headers={**cookie_header,'Origin':origin},sink=fixtures)
assert status==200 and patched['defaultHouseholdId']==household and 'ETag' not in h,('patch session default',status,patched,dict(h))
def hreq(hid,headers=None,record=True):
 return call('GET','/api/v1/households/'+hid,template='/api/v1/households/{householdId}',headers=headers,sink=fixtures if record else None)[:3]
status,h,hb=hreq(household,cookie_header)
assert status==200 and set(hb)=={'id','name','timezone','createdAt','viewerRole','viewerMembershipVersion','deletable','adminCount'} and hb['deletable'] is False and hb['adminCount']==1 and hb['viewerRole']=='admin' and hb['viewerMembershipVersion']==1 and hb['id']==household and hb['name']=='Veselí 家族' and hb['timezone']=='Europe/Prague' and hb['createdAt'].endswith('Z'),('get household',status,hb)
assert h['ETag']=='"1"' and h['Cache-Control']=='no-store' and h['Content-Type'].startswith('application/json'),dict(h)
assert psql(f"SELECT to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS') FROM households WHERE id='{household}'")==hb['createdAt'].rstrip('Z').split('.')[0],('createdAt mismatch',hb)
# The single household cannot be deleted: a correct If-Match reaches the last-household refusal (409), which changes nothing.
status,dh,last_refused,_=call('DELETE','/api/v1/households/'+household,template='/api/v1/households/{householdId}',headers={**cookie_header,'Origin':origin,'If-Match':h['ETag']},sink=fixtures)
assert status==409 and last_refused['code']=='last_household' and dh['Cache-Control']=='no-store',('delete last household',status,last_refused,dict(dh))
status,_,hb_intact=hreq(household,cookie_header,record=False)
assert status==200 and hb_intact==hb,('household intact after refused delete',status,hb_intact)
status,h,b_anon=hreq(household);assert status==401 and b_anon['code']=='unauthenticated' and 'Set-Cookie' not in h,('household without cookie',status,b_anon)
random_id=psql('SELECT uuidv7()')
status,_,b_missing=hreq(random_id,cookie_header);assert status==404 and b_missing['code']=='not_found',('nonexistent household',status,b_missing)
status,_,b_bad=hreq('not-a-uuid',cookie_header);assert status==404 and b_bad==b_missing,('malformed household id',status,b_bad)
status,_,_=hreq(household,{**cookie_header,'Origin':'http://foreign.example'},record=False);assert status==403,('household foreign Origin',status)
other_id=psql("WITH x AS (INSERT INTO households(name,timezone) VALUES ('Other','UTC') RETURNING id) SELECT id FROM x")
assert other_id!=household and psql(f"SELECT count(*) FROM households WHERE id='{other_id}'")=='1' and psql(f"SELECT count(*) FROM household_memberships WHERE household_id='{other_id}'")=='0','other household fixture'
status,h,b_other=hreq(other_id,cookie_header);assert status==404 and b_other==b_missing and 'ETag' not in h,('non-member household must match nonexistent 404',status,b_other,b_missing)
status,_,anon_list,_=call('GET','/api/v1/households',template='/api/v1/households',sink=fixtures)
assert status==401 and anon_list['code']=='unauthenticated',('list households without cookie',status,anon_list)
status,_,bad_cursor,_=call('GET','/api/v1/households?cursor=h1bad',template='/api/v1/households',headers=cookie_header,sink=fixtures)
assert status==400 and bad_cursor['code']=='invalid_query' and bad_cursor['parameter']=='cursor',('list households forged cursor',status,bad_cursor)
status,_,foreign_default,_=call('PATCH','/api/v1/session',template='/api/v1/session',body={'defaultHouseholdId':other_id},headers={**cookie_header,'Origin':origin},sink=fixtures)
assert status==422 and foreign_default['code']=='invalid_reference' and foreign_default['field']=='defaultHouseholdId',('patch session non-member household',status,foreign_default)
assert psql("SELECT default_household_id FROM user_accounts WHERE login='owner_smoke'")==household,'rejected default selection persisted'
status,_,foreign_origin,_=call('PATCH','/api/v1/session',template='/api/v1/session',body={'defaultHouseholdId':household},headers={**cookie_header,'Origin':'http://foreign.example'},sink=fixtures)
assert status==403,('patch session foreign Origin',status,foreign_origin)
# Connected apps (ADR 0023, slice A4b): the signed-in owner has no grants yet, so
# the list is empty, and a revoke of an unknown grant is the non-oracle 404. Both
# answer with MCP disabled, as in production.
status,h,apps=call('GET','/api/v1/mcp/grants',template='/api/v1/mcp/grants',headers=cookie_header,sink=fixtures)[:3]
assert status==200 and apps=={'items':[],'nextCursor':None} and h['Cache-Control']=='no-store',('list connected apps',status,apps,dict(h))
status,_,anon_apps,_=call('GET','/api/v1/mcp/grants',template='/api/v1/mcp/grants',sink=fixtures)
assert status==401 and anon_apps['code']=='unauthenticated',('list connected apps without cookie',status,anon_apps)
random_grant=psql('SELECT uuidv7()')
status,h,revoke_missing,_=call('DELETE','/api/v1/mcp/grants/'+random_grant,template='/api/v1/mcp/grants/{grantId}',headers={**cookie_header,'Origin':origin},sink=fixtures)
assert status==404 and revoke_missing['code']=='mcp_grant_not_found' and h['Cache-Control']=='no-store',('revoke unknown connected app',status,revoke_missing,dict(h))
status,_,_,_=call('DELETE','/api/v1/mcp/grants/'+random_grant,template='/api/v1/mcp/grants/{grantId}',headers={**cookie_header,'Origin':'http://foreign.example'},sink=fixtures)
assert status==403,('revoke connected app foreign Origin',status)
# One real grant, seeded as the superuser because MCP stays disabled here: it is
# listed, disconnected with 204, audited as the owner's own revocation, and gone.
owner_id=psql("SELECT id FROM user_accounts WHERE login='owner_smoke'")
seeded_grant=psql(f"WITH c AS (INSERT INTO mcp_clients(client_id,client_name,redirect_uris,created_at) VALUES ('setupsmokeclient0001','Smoke App',ARRAY['http://127.0.0.1:9/cb'],now()) RETURNING client_id), g AS (INSERT INTO mcp_grants(user_id,client_id,scopes,resource,created_at,expires_at) SELECT '{owner_id}',client_id,ARRAY['tendo:read'],'{origin}/mcp',now(),now()+interval '1 day' FROM c RETURNING id) SELECT id FROM g")
status,h,apps=call('GET','/api/v1/mcp/grants',template='/api/v1/mcp/grants',headers=cookie_header,sink=fixtures)[:3]
assert status==200 and [a['id'] for a in apps['items']]==[seeded_grant] and apps['items'][0]['clientName']=='Smoke App' and apps['items'][0]['clientNameVerified'] is False and apps['nextCursor'] is None,('list seeded connected app',status,apps)
status,h,_,_=call('DELETE','/api/v1/mcp/grants/'+seeded_grant,template='/api/v1/mcp/grants/{grantId}',headers={**cookie_header,'Origin':origin},sink=fixtures)
assert status==204 and h['Cache-Control']=='no-store',('disconnect seeded connected app',status,dict(h))
assert psql(f"SELECT revoke_reason FROM mcp_grants WHERE id='{seeded_grant}' AND revoked_at IS NOT NULL")=='user','seeded grant not revoked as user'
assert psql(f"SELECT count(*) FROM mcp_grant_events WHERE grant_id='{seeded_grant}' AND event='revoked' AND reason='user' AND actor_user_id='{owner_id}'")=='1','user revocation not audited once'
status,_,apps=call('GET','/api/v1/mcp/grants',template='/api/v1/mcp/grants',headers=cookie_header,sink=fixtures)[:3]
assert status==200 and apps=={'items':[],'nextCursor':None},('connected apps after disconnect',status,apps)
# Own MCP settings (ADR 0023, slice B1b1). MCP stays disabled here, so maximumScopes
# and effectiveScopes are empty; the owner's own switch and scopes are still stored
# and each change appends one user audit row with the owner as actor and target.
MCP_SETTINGS='/api/v1/mcp/settings'
def mcp_settings_req(method,headers=None,body=None):
 return call(method,MCP_SETTINGS,template=MCP_SETTINGS,body=body,headers=headers,sink=fixtures)[:3]
st,h,own_settings=mcp_settings_req('GET',cookie_header)
assert st==200 and own_settings=={'enabled':True,'scopes':['tendo:read','tendo:write'],'maximumScopes':[],'effectiveScopes':[]} and h['ETag']=='"1"' and h['Cache-Control']=='no-store',('own mcp settings',st,own_settings,dict(h))
st,_,anon_settings=mcp_settings_req('GET')
assert st==401 and anon_settings['code']=='unauthenticated',('own mcp settings without cookie',st,anon_settings)
st,_,no_if_match=mcp_settings_req('PUT',{**cookie_header,'Origin':origin},{'enabled':True,'scopes':['tendo:read']})
assert st==428 and no_if_match['code']=='precondition_required',('own mcp settings without If-Match',st,no_if_match)
st,h,put_settings=mcp_settings_req('PUT',{**cookie_header,'Origin':origin,'If-Match':'"1"'},{'enabled':True,'scopes':['tendo:read']})
assert st==200 and put_settings['enabled'] is True and put_settings['scopes']==['tendo:read'] and h['ETag']=='"2"' and h['Cache-Control']=='no-store',('update own mcp settings',st,put_settings,dict(h))
assert psql(f"SELECT count(*)||'|'||COALESCE(min(policy),'')||'|'||COALESCE(min(actor_user_id::text),'')||'|'||COALESCE(min(target_user_id::text),'')||'|'||COALESCE(min(enabled::text),'')||'|'||COALESCE(min(array_to_string(scopes,',')),'') FROM mcp_policy_events WHERE policy='user' AND target_user_id='{owner_id}'")==f'1|user|{owner_id}|{owner_id}|true|tendo:read','own mcp settings audit row'
st,h,replay_settings=mcp_settings_req('PUT',{**cookie_header,'Origin':origin,'If-Match':'"2"'},{'enabled':True,'scopes':['tendo:read']})
assert st==200 and replay_settings==put_settings and h['ETag']=='"2"',('own mcp settings no-op',st,replay_settings,dict(h))
assert psql("SELECT count(*) FROM mcp_policy_events WHERE policy='user'")=='1','own mcp no-op PUT wrote an audit row'
st,_,stale_settings=mcp_settings_req('PUT',{**cookie_header,'Origin':origin,'If-Match':'"1"'},{'enabled':True,'scopes':['tendo:read']})
assert st==412 and stale_settings['code']=='precondition_failed',('own mcp settings stale If-Match',st,stale_settings)
st,_,empty_settings=mcp_settings_req('PUT',{**cookie_header,'Origin':origin,'If-Match':'"2"'},{'enabled':True,'scopes':[]})
assert st==422 and empty_settings['code']=='invalid_value' and empty_settings['field']=='scopes',('own mcp settings empty scopes',st,empty_settings)
st,_,foreign_settings=mcp_settings_req('PUT',{**cookie_header,'Origin':'http://foreign.example','If-Match':'"2"'},{'enabled':True,'scopes':['tendo:read']})
assert st==403,('own mcp settings foreign Origin',st,foreign_settings)
# Own email notification settings (#841). SMTP is off here: preferences are still
# stored, while starting a verification and the test message send and store nothing.
EMAIL_SETTINGS='/api/v1/notifications/email'
def email_req(method,path='',headers=None,body=None):
 return call(method,EMAIL_SETTINGS+path,template=EMAIL_SETTINGS+path,body=body,headers=headers,sink=fixtures)[:3]
email_write={**cookie_header,'Origin':origin}
email_defaults={'available':False,'enabled':False,'advanceReminder':False,'language':'en'}
st,h,email_settings=email_req('GET',headers=cookie_header)
assert st==200 and email_settings==email_defaults and h['ETag']=='"1"' and h['Cache-Control']=='no-store',('email settings defaults',st,email_settings,dict(h))
st,_,email_anon=email_req('GET')
assert st==401 and email_anon['code']=='unauthenticated',('email settings without cookie',st,email_anon)
email_change={'enabled':True,'advanceReminder':True,'language':'cs'}
st,h,email_saved=email_req('PUT',headers={**email_write,'If-Match':'"1"'},body=email_change)
assert st==200 and email_saved=={'available':False,**email_change} and h['ETag']=='"2"',('update email settings',st,email_saved,dict(h))
st,_,email_stale=email_req('PUT',headers={**email_write,'If-Match':'"1"'},body=email_change)
assert st==412 and email_stale['code']=='precondition_failed',('email settings stale If-Match',st,email_stale)
st,_,email_start=email_req('POST','/verification',email_write,{'address':'owner@example.com','language':'en'})
assert st==409 and email_start['code']=='email_unavailable',('email verification with SMTP off',st,email_start)
st,_,email_confirm=email_req('POST','/address',email_write,{'code':'ABCD2345'})
assert st==422 and email_confirm['code']=='invalid_or_expired' and email_confirm['field']=='code',('email confirmation without a challenge',st,email_confirm)
st,_,email_test=email_req('POST','/test-messages',email_write)
assert st==409 and email_test['code']=='email_unavailable',('test email with SMTP off',st,email_test)
st,h,email_after=email_req('GET',headers=cookie_header)
assert st==200 and email_after==email_saved and h['ETag']=='"2"',('email settings kept while SMTP is off',st,email_after,dict(h))
COLL='/api/v1/households/{householdId}/subjects'
ITEM='/api/v1/households/{householdId}/subjects/{subjectId}'
MEMBER_PERSON='/api/v1/households/{householdId}/members/{userId}/person'
def sreq(method,url,template,body=None,headers=None,record=True):
 return call(method,url,template=template,body=body,headers=headers,sink=fixtures if record else None,ensure_ascii=False)[:3]
sbase=f'/api/v1/households/{household}/subjects'
mut={**cookie_header,'Origin':origin}
subject_key='setup-subject-person'
accounts_before=psql('SELECT count(*) FROM user_accounts')
status,h,person=sreq('POST',sbase,COLL,{'name':'  Babička Líba 👵  ','type':'person'},{**mut,'Idempotency-Key':subject_key})
assert status==201 and set(person)=={'id','type','name','linkedUserId','archived','createdAt','updatedAt'} and person['name']=='Babička Líba 👵' and person['type']=='person' and person['linkedUserId'] is None and person['archived'] is False,('create person',status,person)
assert h['Location']==f"{sbase}/{person['id']}" and h['ETag']=='"1"' and h['Cache-Control']=='no-store',dict(h)
assert psql('SELECT count(*) FROM user_accounts')==accounts_before,'person subject must not create an account'
subject_count=psql(f"SELECT count(*) FROM subjects WHERE household_id='{household}'")
status,rh,replay=sreq('POST',sbase,COLL,{'name':'Babička Líba 👵','type':'person'},{**mut,'Idempotency-Key':subject_key})
assert status==201 and replay['id']==person['id'] and rh['ETag']==h['ETag'] and rh['Location']==h['Location'] and psql(f"SELECT count(*) FROM subjects WHERE household_id='{household}'")==subject_count,('subject idempotent replay',status,replay)
status,_,missing=sreq('POST',sbase,COLL,{'name':'missing-key','type':'home'},mut);assert status==400 and missing['code']=='idempotency_key_required',('missing key',status,missing)
status,_,reused=sreq('POST',sbase,COLL,{'name':'Different','type':'person'},{**mut,'Idempotency-Key':subject_key});assert status==422 and reused['code']=='idempotency_key_reused' and 'field' not in reused,('reused key',status,reused)
assert psql(f"SELECT name||'|'||type||'|'||version||'|'||archived FROM subjects WHERE id='{person['id']}' AND household_id='{household}'")=='Babička Líba 👵|person|1|false','stored subject'
status,h,car=sreq('POST',sbase,COLL,{'name':'Octavia','type':'vehicle'},{**mut,'Idempotency-Key':'setup-subject-car'})
assert status==201 and car['type']=='vehicle' and h['ETag']=='"1"',('create vehicle',status,car)
status,_,b=sreq('POST',sbase,COLL,{'name':'   ','type':'vehicle'},{**mut,'Idempotency-Key':'setup-invalid-name'})
assert status==422 and b['field']=='name' and b['code']=='invalid_length',('blank name',status,b)
status,_,b=sreq('POST',sbase,COLL,{'name':'x','type':'robot'},{**mut,'Idempotency-Key':'setup-invalid-type'})
assert status==422 and b['field']=='type' and b['code']=='invalid_type',('bad type',status,b)
status,_,b=sreq('POST',sbase,COLL,{'name':'x','type':'pet','extra':1},{**mut,'Idempotency-Key':'setup-malformed-body'})
assert status==400 and b['code']=='invalid_request',('unknown key',status,b)
owner_person_id=psql(f"SELECT s.id::text FROM subjects s JOIN household_memberships m ON m.user_id=s.linked_user_id AND m.household_id=s.household_id WHERE s.household_id='{household}' AND s.type='person' AND m.role='admin'")
assert owner_person_id, 'setup must provision the owner person'
status,h,lst=sreq('GET',sbase,COLL,headers=cookie_header)
assert status==200 and [i['id'] for i in lst['items']]==[owner_person_id,person['id'],car['id']] and lst['nextCursor'] is None,('list',status,lst)
status,h,p1=sreq('GET',sbase+'?limit=1',COLL,headers=cookie_header)
assert status==200 and [i['id'] for i in p1['items']]==[owner_person_id] and isinstance(p1['nextCursor'],str) and p1['nextCursor'],('page 1',status,p1)
status,h,p2=sreq('GET',sbase+'?limit=1&cursor='+p1['nextCursor'],COLL,headers=cookie_header)
assert status==200 and [i['id'] for i in p2['items']]==[person['id']] and isinstance(p2['nextCursor'],str) and p2['nextCursor'],('page 2',status,p2)
status,h,p3=sreq('GET',sbase+'?limit=1&cursor='+p2['nextCursor'],COLL,headers=cookie_header)
assert status==200 and [i['id'] for i in p3['items']]==[car['id']] and p3['nextCursor'] is None,('page 3',status,p3)
status,_,b=sreq('GET',sbase+'?limit=0',COLL,headers=cookie_header);assert status==400 and b['code']=='invalid_query' and b['parameter']=='limit',('limit',status,b)
status,_,b=sreq('GET',sbase+'?cursor=%2A%2A',COLL,headers=cookie_header);assert status==400 and b['parameter']=='cursor',('cursor',status,b)
status,_,b=sreq('GET',sbase+'?archived=maybe',COLL,headers=cookie_header);assert status==400 and b['parameter']=='archived',('archived',status,b)
status,h,got=sreq('GET',sbase+'/'+car['id'],ITEM,headers=cookie_header)
assert status==200 and got==car and h['ETag']=='"1"',('get',status,got)
spath=sbase+'/'+car['id']
status,h,renamed=sreq('PATCH',spath,ITEM,{'name':'Škoda Octavia'},{**mut,'If-Match':'"1"'})
assert status==200 and renamed['name']=='Škoda Octavia' and renamed['id']==car['id'] and h['ETag']=='"2"',('rename',status,renamed,dict(h))
assert psql(f"SELECT name||'|'||version FROM subjects WHERE id='{car['id']}'")=='Škoda Octavia|2','rename not persisted'
status,_,b=sreq('PATCH',spath,ITEM,{'name':'No precondition'},mut)
assert status==428 and b['code']=='precondition_required',('no If-Match',status,b)
status,_,b=sreq('PATCH',spath,ITEM,{'name':'Stale'},{**mut,'If-Match':'"1"'})
assert status==412 and b['code']=='precondition_failed',('stale',status,b)
status,_,b=sreq('PATCH',spath,ITEM,{'name':'Weak'},{**mut,'If-Match':'W/"2"'})
assert status==412,('weak',status,b)
status,_,b=sreq('PATCH',spath,ITEM,{},{**mut,'If-Match':'"2"'})
assert status==400 and b['code']=='invalid_request',('empty patch',status,b)
assert psql(f"SELECT name||'|'||version FROM subjects WHERE id='{car['id']}'")=='Škoda Octavia|2','failed patches changed the row'
status,h,archived=sreq('PATCH',spath,ITEM,{'archived':True},{**mut,'If-Match':'"2"'})
assert status==200 and archived['archived'] is True and h['ETag']=='"3"',('archive',status,archived)
status,_,lst=sreq('GET',sbase,COLL,headers=cookie_header)
assert [i['id'] for i in lst['items']]==[owner_person_id,person['id']],('default list must exclude archived',lst)
status,_,lst=sreq('GET',sbase+'?archived=true',COLL,headers=cookie_header)
assert [i['id'] for i in lst['items']]==[car['id']] and lst['nextCursor'] is None,('archived list',lst)
status,_,got=sreq('GET',spath,ITEM,headers=cookie_header);assert status==200 and got['archived'] is True,('archived get',status,got)
assert psql(f"SELECT archived||'|'||version FROM subjects WHERE id='{car['id']}'")=='true|3','archive not persisted'
status,rh,car_replay=sreq('POST',sbase,COLL,{'name':'Octavia','type':'vehicle'},{**mut,'Idempotency-Key':'setup-subject-car'})
assert status==201 and car_replay==got and rh['ETag']=='"3"' and rh['Location']==f"{sbase}/{car['id']}",('replay after rename and archive returns current state',status,car_replay,dict(rh))
assert psql(f"SELECT name||'|'||archived||'|'||version FROM subjects WHERE id='{car['id']}'")=='Škoda Octavia|true|3' and psql(f"SELECT count(*) FROM subjects WHERE household_id='{household}'")==str(int(subject_count)+1),'replay after edit wrote'
status,h,back=sreq('PATCH',spath,ITEM,{'archived':False},{**mut,'If-Match':'"3"'});assert status==200 and back['archived'] is False and h['ETag']=='"4"',('unarchive',status,back)
foreign=psql(f"INSERT INTO subjects(household_id,type,name) VALUES ('{other_id}','home','Foreign') RETURNING id").splitlines()[0]
status,_,n1=sreq('GET',sbase+'/'+random_id,ITEM,headers=cookie_header);assert status==404 and n1['code']=='not_found',('unknown subject',status,n1)
status,_,n2=sreq('GET',sbase+'/not-a-uuid',ITEM,headers=cookie_header);assert status==404 and n2==n1,('malformed subject',status,n2)
status,h,n3=sreq('GET',sbase+'/'+foreign,ITEM,headers=cookie_header);assert status==404 and n3==n1 and 'ETag' not in h,('foreign subject via own household',status,n3)
status,_,n4=sreq('GET',f'/api/v1/households/{other_id}/subjects/{foreign}',ITEM,headers=cookie_header);assert status==404 and n4==n1,('non-member household subject',status,n4)
status,_,n5=sreq('GET',f'/api/v1/households/{other_id}/subjects',COLL,headers=cookie_header);assert status==404 and n5==n1,('non-member household list',status,n5)
status,_,n6=sreq('POST',f'/api/v1/households/{other_id}/subjects',COLL,{'name':'x','type':'home'},{**mut,'Idempotency-Key':'nonmember-subject'});assert status==404 and n6==n1,('non-member create',status,n6)
status,_,n7=sreq('PATCH',sbase+'/'+foreign,ITEM,{'name':'Hijack'},{**mut,'If-Match':'"1"'});assert status==404 and n7==n1,('foreign subject patch',status,n7)
status,_,n8=sreq('PATCH',f'/api/v1/households/{other_id}/subjects/{foreign}',ITEM,{'name':'Hijack'},{**mut,'If-Match':'"1"'});assert status==404 and n8==n1,('non-member household subject patch',status,n8)
assert psql(f"SELECT name||'|'||version FROM subjects WHERE id='{foreign}'")=='Foreign|1','foreign subject changed'
assert psql(f"SELECT count(*) FROM subjects WHERE household_id='{other_id}'")=='1','non-member create persisted'
status,_,b=sreq('GET',sbase,COLL);assert status==401 and b['code']=='unauthenticated',('anonymous list',status,b)
status,_,b=sreq('POST',sbase,COLL,{'name':'x','type':'home'},{'Origin':origin,'Idempotency-Key':'setup-anonymous'});assert status==401,('anonymous create',status,b)
status,_,b=sreq('POST',sbase,COLL,{'name':'x','type':'home'},{**cookie_header,'Origin':'http://foreign.example','Idempotency-Key':'setup-foreign-origin'});assert status==403,('foreign Origin POST',status,b)
status,_,b=sreq('POST',sbase,COLL,{'name':'x','type':'home'},{**cookie_header,'Idempotency-Key':'setup-missing-origin'});assert status==403,('missing Origin POST',status,b)
status,_,b=sreq('PATCH',spath,ITEM,{'name':'x'},{**cookie_header,'Origin':'http://foreign.example','If-Match':'"4"'});assert status==403,('foreign Origin PATCH',status,b)
assert psql(f"SELECT count(*) FROM subjects WHERE household_id='{household}'")=='3' and psql(f"SELECT name||'|'||version FROM subjects WHERE id='{car['id']}'")=='Škoda Octavia|4','rejected requests changed subjects'
# Item API smoke: persistence, derived attention, ETags, archive, and boundaries.
ICOLL='/api/v1/households/{householdId}/items'
IITEM='/api/v1/households/{householdId}/items/{itemId}'
CITEM='/api/v1/households/{householdId}/items/{itemId}/completions'
def ireq(method,url,template,body=None,headers=None,record=True):
 return call(method,url,template=template,body=body,headers=headers,sink=item_fixtures if record else None,ensure_ascii=False)[:3]
ibase=f'/api/v1/households/{household}/items'
status,h,immediate=ireq('POST',ibase,ICOLL,{'title':'  Připomenout pojištění 🚗  ','subjectId':person['id'],'notes':'Poznámka 家族'},{**mut,'Idempotency-Key':'setup-item-immediate'})
assert status==201 and immediate['title']=='Připomenout pojištění 🚗' and immediate['attention']=='needs_attention' and h['ETag']=='"1"',('create immediate item',status,immediate)
item_count=psql(f"SELECT count(*) FROM items WHERE household_id='{household}'")
status,rh,item_replay=ireq('POST',ibase,ICOLL,{'title':'  Připomenout pojištění 🚗  ','subjectId':person['id'],'notes':'Poznámka 家族'},{**mut,'Idempotency-Key':'setup-item-immediate'})
assert status==201 and item_replay['id']==immediate['id'] and rh['ETag']==h['ETag'] and rh['Location']==h['Location'] and psql(f"SELECT count(*) FROM items WHERE household_id='{household}'")==item_count,('item idempotent replay',status,item_replay)
status,_,missing_item_key=ireq('POST',ibase,ICOLL,{'title':'missing-key','subjectId':person['id']},mut)
assert status==400 and missing_item_key['code']=='idempotency_key_required',('missing item key',status,missing_item_key)
status,_,reused_item_key=ireq('POST',ibase,ICOLL,{'title':'Different body','subjectId':person['id']},{**mut,'Idempotency-Key':'setup-item-immediate'})
assert status==422 and reused_item_key['code']=='idempotency_key_reused' and 'field' not in reused_item_key,('reused item key',status,reused_item_key)
assert psql(f"SELECT title||'|'||notes||'|'||workflow_state||'|'||archived||'|'||version FROM items WHERE id='{immediate['id']}' AND household_id='{household}'")== 'Připomenout pojištění 🚗|Poznámka 家族|open|false|1','persisted item row'
status,h,future=ireq('POST',ibase,ICOLL,{'title':'Future item','subjectId':person['id'],'attentionOn':'2099-12-31'},{**mut,'Idempotency-Key':'setup-item-future'})
assert status==201 and future['attention']=='upcoming' and future['recurrence'] is None,('future attention',status,future)
status,h,fixed=ireq('POST',ibase,ICOLL,{'title':'Fixed yearly','subjectId':person['id'],'attentionOn':'2030-01-15','recurrence':{'intervalValue':1,'intervalUnit':'year','mode':'fixed'}},{**mut,'Idempotency-Key':'setup-item-fixed'})
assert status==201 and fixed['recurrence']=={'intervalValue':1,'intervalUnit':'year','mode':'fixed'},('fixed recurrence',status,fixed)
status,h,fluid=ireq('POST',ibase,ICOLL,{'title':'Fluid monthly','subjectId':person['id'],'attentionOn':'2030-02-20','recurrence':{'intervalValue':1,'intervalUnit':'month','mode':'after_completion'}},{**mut,'Idempotency-Key':'setup-item-fluid'})
assert status==201 and fluid['recurrence']=={'intervalValue':1,'intervalUnit':'month','mode':'after_completion'},('fluid recurrence',status,fluid)
for rec_item, expected in ((fixed, '1|year|fixed'),(fluid,'1|month|after_completion')):
 row=psql(f"SELECT recurrence_interval_value||'|'||recurrence_interval_unit||'|'||recurrence_mode||'|'||attention_on::text FROM items WHERE id='{rec_item['id']}'")
 assert row==expected+'|'+rec_item['attentionOn'],('persisted recurrence',row,expected)
 rec_path=ibase+'/'+rec_item['id']
 status,h,cleared=ireq('PATCH',rec_path,IITEM,{'recurrence':None},{**mut,'If-Match':'"1"'})
 assert status==200 and cleared['recurrence'] is None and cleared['attentionOn']==rec_item['attentionOn'] and h['ETag']=='"2"',('clear recurrence',status,cleared)
 assert psql(f"SELECT COALESCE(recurrence_interval_value::text||'|'||recurrence_interval_unit||'|'||recurrence_mode,'NULL')||'|'||attention_on::text FROM items WHERE id='{rec_item['id']}'")== 'NULL|'+rec_item['attentionOn'],'recurrence clear modified cycle state'
 status,h,restored=ireq('PATCH',rec_path,IITEM,{'recurrence':rec_item['recurrence']},{**mut,'If-Match':'"2"'})
 assert status==200 and restored['recurrence']==rec_item['recurrence'] and restored['attentionOn']==rec_item['attentionOn'] and h['ETag']=='"3"',('restore recurrence',status,restored)
 assert psql(f"SELECT recurrence_interval_value||'|'||recurrence_interval_unit||'|'||recurrence_mode||'|'||attention_on::text FROM items WHERE id='{rec_item['id']}'")==expected+'|'+rec_item['attentionOn'],'recurrence restore changed cycle state'
ipath=ibase+'/'+immediate['id']
status,h,got=ireq('GET',ipath,IITEM,headers=cookie_header)
assert status==200 and got==immediate and h['ETag']=='"1"',('item get',status,got)
status,_,item_missing=ireq('GET',ibase+'/'+random_id,IITEM,headers=cookie_header);assert status==404 and item_missing['code']=='not_found',('missing item uniform 404',status,item_missing)
status,h,fixed_get=ireq('GET',ibase+'/'+fixed['id'],IITEM,headers=cookie_header)
assert status==200 and fixed_get['recurrence']=={'intervalValue':1,'intervalUnit':'year','mode':'fixed'} and fixed_get['attentionOn']=='2030-01-15',('fixed item get',status,fixed_get)
status,h,patched=ireq('PATCH',ipath,IITEM,{'title':'Insurance follow-up','workflowState':'in_progress','attentionOn':None},{**mut,'If-Match':'"1"'})
assert status==200 and patched['title']=='Insurance follow-up' and patched['workflowState']=='in_progress' and patched['attentionOn'] is None and patched['attention']=='needs_attention' and h['ETag']=='"2"',('item patch',status,patched)
assert psql(f"SELECT title||'|'||workflow_state||'|'||COALESCE(attention_on::text,'NULL')||'|'||version FROM items WHERE id='{immediate['id']}'")== 'Insurance follow-up|in_progress|NULL|2','item patch persisted'
status,_,b=ireq('PATCH',ipath,IITEM,{'title':'missing precondition'},mut);assert status==428 and b['code']=='precondition_required',('item missing If-Match',status,b)
status,_,b=ireq('PATCH',ipath,IITEM,{'title':'stale'},{**mut,'If-Match':'"1"'});assert status==412 and b['code']=='precondition_failed',('item stale If-Match',status,b)
status,_,item_invalid_patch=ireq(
 'PATCH',ipath,IITEM,{'title':'   '},{**mut,'If-Match':'"2"'})
assert status==422 and item_invalid_patch['field']=='title'
assert item_invalid_patch['code']=='invalid_length',('item patch validation',status,item_invalid_patch)
status,h,archived=ireq('PATCH',ipath,IITEM,{'archived':True},{**mut,'If-Match':'"2"'});assert status==200 and archived['archived'] is True and h['ETag']=='"3"',('item archive',status,archived)
status,_,active_items=ireq('GET',ibase,ICOLL,headers=cookie_header);assert status==200 and [x['id'] for x in active_items['items']]==[future['id'],fixed['id'],fluid['id']],('active items',status,active_items)
# The production image's household-local date must match the database's view of the household timezone.
today_local=psql(f"SELECT (now() AT TIME ZONE (SELECT timezone FROM households WHERE id='{household}'::uuid))::date::text")
status,_,guarded=ireq('GET',ibase+'?attentionDate='+today_local+'&limit=1',ICOLL,headers=cookie_header);assert status==200 and len(guarded['items'])==1 and guarded['nextCursor'],('matching guard page',today_local,status,guarded)
status,_,archived_items=ireq('GET',ibase+'?archived=true',ICOLL,headers=cookie_header);assert status==200 and [x['id'] for x in archived_items['items']]==[immediate['id']],('archived items',status,archived_items)
status,_,b=ireq('POST',ibase,ICOLL,{'title':'Foreign subject','subjectId':foreign},{**mut,'Idempotency-Key':'setup-item-foreign-subject'});assert status==422 and b['field']=='subjectId' and b['code']=='invalid_reference',('foreign subject reference',status,b)
status,_,search_list=ireq('GET',ibase+'?archived=true&q='+urllib.parse.quote('poznámka'),ICOLL,headers=cookie_header);assert status==200 and any(x['id']==immediate['id'] for x in search_list['items']) and search_list['nextCursor'] is None,('search list',status,search_list)
status,_,search_summary=ireq('GET',ibase+'/summary?q='+urllib.parse.quote('poznámka'),'/api/v1/households/{householdId}/items/summary',headers=cookie_header);assert status==200 and search_summary['total']==1,('search summary',status,search_summary)

# Historical create, history and a validation problem are captured against the OpenAPI schemas.
historical_policy={'intervalValue':1,'intervalUnit':'month','mode':'fixed'}
historical_body={'title':'Smoke historical create','subjectId':person['id'],'historicalCompletedOn':'2025-10-31','recurrence':historical_policy}
historical_key='setup-item-historical'
status,h,historical=ireq('POST',ibase,ICOLL,historical_body,{**mut,'Idempotency-Key':historical_key})
assert status==201 and h['ETag']=='"2"' and historical['attentionOn']=='2025-11-30' and historical['lastCompletedOn']=='2025-10-31',('historical item create',status,h,historical)
status,rh,historical_replay=ireq('POST',ibase,ICOLL,historical_body,{**mut,'Idempotency-Key':historical_key})
assert status==201 and historical_replay['id']==historical['id'] and rh['ETag']==h['ETag'] and rh['Location']==h['Location'],('historical item replay',status,historical_replay)
status,h,historical_history=ireq('GET',f'{ibase}/{historical["id"]}/completions','/api/v1/households/{householdId}/items/{itemId}/completions',headers=cookie_header)
assert status==200 and len(historical_history['items'])==1 and historical_history['items'][0]['completedOn']=='2025-10-31' and historical_history['items'][0]['cycleAttentionOn'] is None and historical_history['items'][0]['nextAttentionOn']=='2025-11-30',('historical receipt history',status,historical_history)
status,h,historical_invalid=ireq('POST',ibase,ICOLL,{'title':'Smoke invalid historical create','subjectId':person['id'],'historicalCompletedOn':'2025-10-31'},{**mut,'Idempotency-Key':'setup-item-invalid-historical'})
assert status==422 and historical_invalid['field']=='historicalCompletedOn' and historical_invalid['code']=='requires_recurrence',('historical validation',status,historical_invalid)

# Completion vertical slice: fixed/fluid cadence, one-off lifecycle and receipt idempotency.
cpath=lambda x:ibase+'/'+x+'/completions'
fixed_late=ireq('POST',ibase,ICOLL,{'title':'Completion fixed late','subjectId':person['id'],'attentionOn':'2026-09-01','recurrence':{'intervalValue':1,'intervalUnit':'year','mode':'fixed'}},{**mut,'Idempotency-Key':'setup-item-completion-fixed'})[2]
status,receipt_headers,receipt=ireq('POST',cpath(fixed_late['id']),CITEM,{'completedOn':'2026-10-06'},{**mut,'If-Match':'"1"','Idempotency-Key':'fixed-late'})
assert status==201 and receipt['completedOn']=='2026-10-06' and receipt['nextAttentionOn']=='2027-09-01',('fixed completion',status,receipt)
item_fixtures.append({'path':CITEM,'method':'post','status':status,'headers':dict(receipt_headers.items()),'body':receipt})
assert psql(f"SELECT attention_on::text||'|'||version||'|'||done FROM items WHERE id='{fixed_late['id']}'")== '2027-09-01|2|false','fixed completion persistence'
fixed_undo_path=cpath(fixed_late['id'])+'/'+receipt['id']
CUNDO='/api/v1/households/{householdId}/items/{itemId}/completions/{completionId}'
CITEM_PATCH='/api/v1/households/{householdId}/items/{itemId}'
status,undo_headers,undone=ireq('PATCH',fixed_undo_path,CUNDO,{'undone':True},{**mut,'If-Match':'\"2\"'})
assert status==200 and undone['undoneAt'] and undone['undoneByUserId'] and undone['id']==receipt['id'],('undo receipt',status,undone)
item_fixtures.append({'path':CUNDO,'method':'patch','status':status,'headers':dict(undo_headers.items()),'body':undone})
status,_,undo_missing_match=ireq('PATCH',fixed_undo_path,CUNDO,{'undone':True},mut);assert status==428 and undo_missing_match['code']=='precondition_required',('undo missing If-Match',status,undo_missing_match)
status,foreign_undo_headers,foreign_undo=ireq('PATCH',f"/api/v1/households/{other_id}/items/{fixed_late['id']}/completions/{receipt['id']}",CUNDO,{'undone':True},{**mut,'If-Match':'\"2\"'});assert status==404 and foreign_undo['code']=='not_found',('foreign undo uniform 404',status,foreign_undo)
item_fixtures.append({'path':CUNDO,'method':'patch','status':status,'headers':dict(foreign_undo_headers.items()),'body':foreign_undo})
assert psql(f"SELECT attention_on::text||'|'||version||'|'||done FROM items WHERE id='{fixed_late['id']}'")== '2026-09-01|3|false' and psql(f"SELECT undone_at IS NOT NULL FROM item_completions WHERE id='{receipt['id']}'")== 't','undo restored state and receipt'
status,_,item_after_undo=ireq('GET',ibase+'/'+fixed_late['id'],IITEM,headers=cookie_header);assert status==200 and item_after_undo['lastCompletedOn'] is None,('undo lastCompletedOn',status,item_after_undo)
status,_,undo_replay=ireq('PATCH',fixed_undo_path,CUNDO,{'undone':True},{**mut,'If-Match':'\"1\"'},record=False);assert status==200 and undo_replay['id']==undone['id'] and undo_replay['undoneAt']==undone['undoneAt'] and psql(f"SELECT version::text FROM items WHERE id='{fixed_late['id']}'")== '3',('undo replay',status,undo_replay)
status,_,active_one=ireq('POST',cpath(fixed_late['id']),CITEM,{'completedOn':'2026-10-06'},{**mut,'If-Match':'\"3\"','Idempotency-Key':'active-one'});assert status==201,('first active retry completion',status,active_one)
status,_,active_two=ireq('POST',cpath(fixed_late['id']),CITEM,{'completedOn':'2026-10-06'},{**mut,'If-Match':'\"4\"','Idempotency-Key':'active-two'});assert status==201,('second active completion',status,active_two)
status,_,not_latest=ireq('PATCH',cpath(fixed_late['id'])+'/'+active_one['id'],CUNDO,{'undone':True},{**mut,'If-Match':'\"5\"'});assert status==409 and not_latest['code']=='completion_not_latest',('not-latest undo',status,not_latest)
fluid=ireq('POST',ibase,ICOLL,{'title':'Completion fluid late','subjectId':person['id'],'attentionOn':'2026-09-01','recurrence':{'intervalValue':12,'intervalUnit':'month','mode':'after_completion'}},{**mut,'Idempotency-Key':'setup-item-completion-fluid'})[2]
status,_,fluid_receipt=ireq('POST',cpath(fluid['id']),CITEM,{'completedOn':'2026-10-06'},{**mut,'If-Match':'"1"','Idempotency-Key':'fluid-late'})
assert status==201 and fluid_receipt['nextAttentionOn']=='2027-10-06' and psql(f"SELECT attention_on::text FROM items WHERE id='{fluid['id']}'")== '2027-10-06',('fluid completion',status,fluid_receipt)
oneoff=ireq('POST',ibase,ICOLL,{'title':'Completion one off','subjectId':person['id']},{**mut,'Idempotency-Key':'setup-item-completion-oneoff'})[2];complete_headers={**mut,'If-Match':'"1"','Idempotency-Key':'oneoff-key'}
status,ch,one_receipt=ireq('POST',cpath(oneoff['id']),CITEM,{},complete_headers);assert status==201 and 'ETag' not in ch and one_receipt['itemId']==oneoff['id'],('one-off receipt',status,one_receipt)
stored_version=psql(f"SELECT version::text FROM items WHERE id='{oneoff['id']}'");status,_,replay=ireq('POST',cpath(oneoff['id']),CITEM,{},complete_headers);assert status==201 and replay==one_receipt and psql(f"SELECT version::text FROM items WHERE id='{oneoff['id']}'")==stored_version,('idempotent replay',status,replay)
status,_,b=ireq('POST',cpath(oneoff['id']),CITEM,{'completedOn':one_receipt['completedOn']},{**complete_headers,'If-Match':'"2"'});assert status==422 and b['code']=='idempotency_key_reused',('key reused',status,b)
status,_,b=ireq('POST',cpath(oneoff['id']),CITEM,{}, {**mut,'Idempotency-Key':'missing-match'});assert status==428 and b['code']=='precondition_required',('completion missing If-Match',status,b)
status,_,b=ireq('POST',cpath(oneoff['id']),CITEM,{}, {**mut,'If-Match':'"1"'});assert status==400 and b['code']=='idempotency_key_required',('completion missing key',status,b)
status,_,b=ireq('POST',cpath(oneoff['id']),CITEM,{}, {**mut,'If-Match':'"1"','Idempotency-Key':'stale'});assert status==412 and b['code']=='precondition_failed',('completion stale etag',status,b)
status,_,b=ireq('POST',cpath(oneoff['id']),CITEM,{}, {**mut,'If-Match':'"2"','Idempotency-Key':'archived'});assert status==409 and b['code']=='item_done',('done conflict',status,b)
assert psql(f"SELECT done||'|'||version FROM items WHERE id='{oneoff['id']}'")== 'true|2','one-off done state'
status,_,default_items=ireq('GET',ibase,ICOLL,headers=cookie_header);assert oneoff['id'] not in [x['id'] for x in default_items['items']],('done item in default list',default_items)
status,_,done_items=ireq('GET',ibase+'?done=true',ICOLL,headers=cookie_header);assert any(x['id']==oneoff['id'] and x['done'] is True for x in done_items['items']),('done list',done_items)
status,_,bad_done=ireq('GET',ibase+'?done=bad',ICOLL,headers=cookie_header);assert status==400 and bad_done['code']=='invalid_query' and bad_done['parameter']=='done',('invalid done filter',status,bad_done)
status,_,history=ireq('GET',cpath(oneoff['id']),CITEM,headers=cookie_header);assert status==200 and len(history['items'])==1 and history['items'][0]==one_receipt,('completion history',status,history)
status,_,b=ireq('GET',f'/api/v1/households/{other_id}/items/{oneoff["id"]}/completions',CITEM,headers=cookie_header);assert status==404 and b['code']=='not_found',('foreign item completion list',status,b)
status,_,b=ireq('GET',f'/api/v1/households/{other_id}/items',ICOLL,headers=cookie_header);assert status==404 and b['code']=='not_found',('non-member items',status,b)
status,_,b=ireq('GET',ibase,ICOLL);assert status==401 and b['code']=='unauthenticated',('anonymous items',status,b)
status,_,b=ireq('POST',ibase,ICOLL,{'title':'Origin blocked','subjectId':person['id']},{**cookie_header,'Origin':'http://foreign.example','Idempotency-Key':'setup-item-foreign-origin'});assert status==403,('foreign origin items',status,b)
assert psql(f"SELECT count(*) FROM items WHERE household_id='{household}'")== '8' and psql(f"SELECT title||'|'||workflow_state||'|'||version FROM items WHERE id='{immediate['id']}'")== 'Insurance follow-up|in_progress|3','item rejected request or archive persistence'
# Summary smoke: baseline totals, anonymous 401 and uniform non-member 404.
SUMMARY='/api/v1/households/{householdId}/items/summary'
summary_url=ibase+'/summary'
st,_,summary_before=ireq('GET',summary_url,SUMMARY,headers=cookie_header)
assert st==200 and summary_before['total']==8 and sum(summary_before[k] for k in ('needsAttention','inProgress','waiting','upcoming','paused','done','archived'))==summary_before['total'],('baseline summary',st,summary_before)
st,_,anonymous_summary=ireq('GET',summary_url,SUMMARY);assert st==401,('anonymous summary',st,anonymous_summary)
not_member='0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b61'
st,_,hidden_summary=ireq('GET',f'/api/v1/households/{other_id}/items/summary',SUMMARY,headers=cookie_header)
st2,_,missing_summary=ireq('GET',f'/api/v1/households/{not_member}/items/summary',SUMMARY,headers=cookie_header)
assert st==404 and st2==404 and hidden_summary==missing_summary,('summary household concealment',st,hidden_summary,st2,missing_summary)
# Invitation API production-image smoke. The owner cookie remains valid through this block.
INV='/api/v1/households/{householdId}/invitations'
INV_ITEM='/api/v1/households/{householdId}/invitations/{invitationId}'
ACCEPT_NEW='/api/v1/auth/invitations/accept'
ACCEPT_EXISTING='/api/v1/invitations/accept'
MEMBERS='/api/v1/households/{householdId}/members'
def xreq(method,url,template,body=None,headers=None,record=True):
 return call(method,url,template=template,body=body,headers=headers,sink=fixtures if record else None,ensure_ascii=False)
def record_wrong_host():
 code,_,result,_=call('GET','/api/v1/households/'+household+'/invitations',template=INV,headers={**cookie_header,'Host':'attacker.invalid'},sink=fixtures)
 assert code==421,('invitation wrong authority',code,result)
owner_mut={**cookie_header,'Origin':origin}
owner_cookie=cookie_header
INV='/api/v1/households/{householdId}/invitations'
INV_ITEM='/api/v1/households/{householdId}/invitations/{invitationId}'
ACCEPT_NEW='/api/v1/auth/invitations/accept'
ACCEPT_EXISTING='/api/v1/invitations/accept'
MEMBERS='/api/v1/households/{householdId}/members'
invite_base=f'/api/v1/households/{household}/invitations'
record_wrong_host()
st,ih,created,_=xreq('POST',invite_base,INV,{}, {**owner_mut,'Idempotency-Key':'smoke-invite-1'})
assert st==201 and isinstance(created.get('token'),str) and len(created['token'])==43,('invitation create',st,created)
invitation_token=created['token']; invitation_id=created['id']
st,_,retry,_=xreq('POST',invite_base,INV,{}, {**owner_mut,'Idempotency-Key':'smoke-invite-1'})
assert st==200 and retry['id']==invitation_id and 'token' not in retry,('idempotency retry',st,retry)
st,_,missing_key,_,=xreq('POST',invite_base,INV,{},owner_mut)
assert st==400 and missing_key['code']=='idempotency_key_required',('missing invitation key',st,missing_key)
st,_,foreign_origin_problem,_=xreq('POST',invite_base,INV,{}, {**owner_mut,'Origin':'http://foreign.example','Idempotency-Key':'foreign-smoke-origin'})
assert st==403,('foreign origin invitation create',st,foreign_origin_problem)
invitation_digest=hashlib.sha256(invitation_token.encode()).hexdigest()
assert psql(f"SELECT count(*) FROM household_invitations WHERE id='{invitation_id}' AND token_hash=decode('{invitation_digest}','hex')")=='1','invitation token digest not stored'
assert psql(f"SELECT count(*) FROM household_invitations i WHERE i.id='{invitation_id}' AND to_jsonb(i)::text LIKE '%'||'{invitation_token}'||'%'")=='0','raw invitation token appears in database row'
st,_,listed,_=xreq('GET',invite_base+'?limit=10',INV,headers=cookie_header)
assert st==200 and any(item['id']==invitation_id and item['status']=='pending' for item in listed['items']) and all('token' not in item for item in listed['items']),('pending invitation list',st,listed)
st,_,accepted,_=xreq('POST',ACCEPT_NEW,ACCEPT_NEW,{'token':invitation_token,'login':'member_smoke','password':'a sufficiently long member passphrase'},{'Origin':origin})
assert st==201 and accepted['login']=='member_smoke' and accepted['role']=='member',('new account accept',st,accepted)
assert psql(f"SELECT count(*) FROM household_invitations WHERE id='{invitation_id}' AND accepted_at IS NOT NULL AND token_hash IS NULL")=='1','accepted invitation kept its token digest (ADR 0024)'
member_login={'login':'member_smoke','password':'a sufficiently long member passphrase'}
st,mh,member_session,_=req('POST',member_login,{'Origin':origin})
assert st==201 and member_session['login']=='member_smoke','new member login failed'
member_token=mh['Set-Cookie'].split(';',1)[0]
member_cookie={'Cookie':member_token}
st,_,owner_members,_=xreq('GET',f'/api/v1/households/{household}/members',MEMBERS,headers=cookie_header)
assert st==200 and {(m['login'],m['role']) for m in owner_members['items']}=={('owner_smoke','admin'),('member_smoke','member')},('owner member list',st,owner_members)
st,_,joined_members,_=xreq('GET',f'/api/v1/households/{household}/members',MEMBERS,headers=member_cookie)
assert st==200 and {(m['login'],m['role']) for m in joined_members['items']}=={('owner_smoke','admin'),('member_smoke','member')},('member member list',st,joined_members)
assert psql(f"SELECT m.role||'|'||(u.default_household_id=m.household_id)::text FROM household_memberships m JOIN user_accounts u ON u.id=m.user_id WHERE u.login='member_smoke' AND m.household_id='{household}'")=='member|true','membership/default household persistence'
status,_,member_hb=hreq(household,member_cookie,record=False);assert status==200 and member_hb['viewerRole']=='member' and 'adminCount' not in member_hb and 'deletable' not in member_hb and member_hb['viewerMembershipVersion']>=1 and member_hb['id']==household,('member household viewerRole',status,member_hb)
# Admin account directory and role management: directory reads, optimistic concurrency, audit and last-admin guard.
ACC='/api/v1/households/{householdId}/accounts'
ACC_ITEM='/api/v1/households/{householdId}/accounts/{userId}'
def areq(method,url,template,body=None,headers=None):
 return call(method,url,template=template,body=body,headers=headers,sink=fixtures,ensure_ascii=False)[:3]
accounts_base=f'/api/v1/households/{household}/accounts'
owner_account_id=next(m['userId'] for m in owner_members['items'] if m['login']=='owner_smoke')
member_account_id=next(m['userId'] for m in owner_members['items'] if m['login']=='member_smoke')
st,_,directory=areq('GET',accounts_base,ACC,headers=cookie_header)
assert st==200 and directory['nextCursor'] is None and {(a['login'],a['role']) for a in directory['items']}=={('owner_smoke','admin'),('member_smoke','member')},('admin account list',st,directory)
assert all(a['signInMethods']=={'password':True,'oidc':False} for a in directory['items']),('local account sign-in methods',directory)
st,_,member_directory=areq('GET',accounts_base,ACC,headers=member_cookie)
assert st==403 and member_directory['code']=='admin_required',('member account list',st,member_directory)
st,mgh,member_account=areq('GET',accounts_base+'/'+member_account_id,ACC_ITEM,headers=cookie_header)
assert st==200 and member_account['userId']==member_account_id and member_account['login']=='member_smoke' and member_account['role']=='member' and member_account['signInMethods']=={'password':True,'oidc':False},('admin account read',st,member_account)
member_version=int(mgh['ETag'].strip('"'))
st,_,hidden_account=areq('GET',accounts_base+'/'+random_id,ACC_ITEM,headers=cookie_header)
assert st==404 and hidden_account['code']=='not_found',('unknown account read',st,hidden_account)
st,_,missing_match=areq('PATCH',accounts_base+'/'+member_account_id,ACC_ITEM,{'role':'admin'},owner_mut)
assert st==428 and missing_match['code']=='precondition_required',('account role missing If-Match',st,missing_match)
st,_,stale_match=areq('PATCH',accounts_base+'/'+member_account_id,ACC_ITEM,{'role':'admin'},{**owner_mut,'If-Match':'"99"'})
assert st==412 and stale_match['code']=='precondition_failed',('account role stale If-Match',st,stale_match)
st,ph,promoted=areq('PATCH',accounts_base+'/'+member_account_id,ACC_ITEM,{'role':'admin'},{**owner_mut,'If-Match':mgh['ETag']})
assert st==200 and promoted['role']=='admin' and promoted['userId']==member_account_id and ph['ETag']==f'"{member_version+1}"',('promote member',st,promoted,dict(ph))
assert psql(f"SELECT count(*) FROM household_role_changes WHERE household_id='{household}' AND target_user_id='{member_account_id}' AND previous_role='member' AND new_role='admin'")=='1','promote audit row'
st,_,demoted=areq('PATCH',accounts_base+'/'+member_account_id,ACC_ITEM,{'role':'member'},{**owner_mut,'If-Match':ph['ETag']})
assert st==200 and demoted['role']=='member' and demoted['userId']==member_account_id,('demote member',st,demoted)
st,ogh,owner_account=areq('GET',accounts_base+'/'+owner_account_id,ACC_ITEM,headers=cookie_header)
assert st==200 and owner_account['role']=='admin',('owner account read',st,owner_account)
st,_,last_admin=areq('PATCH',accounts_base+'/'+owner_account_id,ACC_ITEM,{'role':'member'},{**owner_mut,'If-Match':ogh['ETag']})
assert st==409 and last_admin['code']=='last_admin',('sole admin self-demotion',st,last_admin)
assert psql(f"SELECT role FROM household_memberships WHERE household_id='{household}' AND user_id='{owner_account_id}'")=='admin','last-admin rejection changed the owner role'
# A real member session must be forbidden on every account route, with valid
# Origin and a valid-looking If-Match, and must change nothing.
member_roles_before=psql(f"SELECT user_id::text||'|'||role||'|'||version FROM household_memberships WHERE household_id='{household}' ORDER BY user_id")
member_audit_before=psql(f"SELECT count(*) FROM household_role_changes WHERE household_id='{household}'")
st,_,member_admin_read=areq('GET',accounts_base+'/'+owner_account_id,ACC_ITEM,headers={**member_cookie,'Origin':origin})
assert st==403 and member_admin_read['code']=='admin_required',('member account read',st,member_admin_read)
st,_,member_self_promote=areq('PATCH',accounts_base+'/'+member_account_id,ACC_ITEM,{'role':'admin'},{**member_cookie,'Origin':origin,'If-Match':'"1"'})
assert st==403 and member_self_promote['code']=='admin_required',('member self-promotion',st,member_self_promote)
st,_,member_owner_patch=areq('PATCH',accounts_base+'/'+owner_account_id,ACC_ITEM,{'role':'member'},{**member_cookie,'Origin':origin,'If-Match':'"1"'})
assert st==403 and member_owner_patch['code']=='admin_required',('member changes owner role',st,member_owner_patch)
assert psql(f"SELECT user_id::text||'|'||role||'|'||version FROM household_memberships WHERE household_id='{household}' ORDER BY user_id")==member_roles_before,'member account writes changed membership roles/versions'
assert psql(f"SELECT count(*) FROM household_role_changes WHERE household_id='{household}'")==member_audit_before,'member account writes added audit rows'
# Canonical member-person smoke: setup provisioned exactly one person for the
# owner; member links are locked, and an existing unlinked person is reassigned
# only through the explicit transfer operation.
owner_user_id=next(m['userId'] for m in owner_members['items'] if m['login']=='owner_smoke')
assert owner_user_id==psql(f"SELECT user_id::text FROM household_memberships WHERE household_id='{household}' AND role='admin'"),'members list userId is the stored admin user id'
owner_person_row=psql(f"SELECT id::text||'|'||version FROM subjects WHERE household_id='{household}' AND linked_user_id='{owner_user_id}'")
assert owner_person_row, 'setup must provision the owner person'
owner_person_id,owner_person_version=owner_person_row.split('|')
assert psql(f"SELECT name||'|'||type FROM subjects WHERE id='{owner_person_id}'")=='owner_smoke|person','owner person name/login'
member_person_url=f'/api/v1/households/{household}/members/{owner_user_id}/person'
st,gh,owner_person_get=sreq('GET',member_person_url,MEMBER_PERSON,headers=cookie_header)
assert st==200 and owner_person_get['id']==owner_person_id and gh['ETag']==('"'+owner_person_version+'"'),('get member person',st,owner_person_get)
st,_,missing_member_person=sreq('GET',f'/api/v1/households/{household}/members/{random_id}/person',MEMBER_PERSON,headers=cookie_header)
assert st==404 and missing_member_person['code']=='not_found',('get member person missing',st,missing_member_person)
st,_,duplicate_member=sreq('POST',sbase,COLL,{'name':'Duplicate member','type':'person','linkedUserId':owner_user_id.upper()},{**mut,'Idempotency-Key':'setup-subject-linked-person'})
assert st==409 and duplicate_member['code']=='member_person_exists',('create member link conflict',st,duplicate_member)
st,_,requires_person_create=sreq('POST',sbase,COLL,{'name':'Invalid linked vehicle','type':'vehicle','linkedUserId':owner_user_id},{**mut,'Idempotency-Key':'setup-subject-linked-vehicle'})
assert st==422 and requires_person_create['field']=='linkedUserId' and requires_person_create['code']=='requires_person',('linked vehicle create rejected',st,requires_person_create)
st,_,transfer_person=sreq('POST',sbase,COLL,{'name':'Tomáš','type':'person'},{**mut,'Idempotency-Key':'setup-subject-transfer-person'})
assert st==201,'create transfer target'
st,_,transferred=sreq('PUT',member_person_url,MEMBER_PERSON,{'subjectId':transfer_person['id'],'subjectVersion':1,'currentSubjectId':owner_person_id,'currentSubjectVersion':int(owner_person_version)},{**mut})
assert st==200 and transferred['person']['id']==transfer_person['id'] and transferred['person']['linkedUserId']==owner_user_id and transferred['person']['name']=='Tomáš',('transfer success',st,transferred)
assert transferred['personVersion']==2 and transferred['previousVersion']==int(owner_person_version)+1,('transfer versions',transferred)
assert transferred['previous']['id']==owner_person_id and transferred['previous']['linkedUserId'] is None and transferred['previous']['archived'] is False,('transfer previous person',transferred)
assert psql(f"SELECT version FROM subjects WHERE id='{transfer_person['id']}'")=='2','new person version'
assert psql(f"SELECT COALESCE(linked_user_id::text,'NULL')||'|'||version FROM subjects WHERE id='{owner_person_id}'")=='NULL|'+str(int(owner_person_version)+1),'previous person unlinked/version'
st,gh,transferred_get=sreq('GET',member_person_url,MEMBER_PERSON,headers=cookie_header)
assert st==200 and transferred_get['id']==transfer_person['id'] and gh['ETag']=='"2"',('get member person after transfer',st,transferred_get)
linked_subject_path=sbase+'/'+transfer_person['id']
st,_,unlinked_person=sreq('PATCH',linked_subject_path,ITEM,{'linkedUserId':None},{**mut,'If-Match':'"2"'})
assert st==409 and unlinked_person['code']=='member_person_locked',('unlink member person rejected',st,unlinked_person)
st,_,retyped_person=sreq('PATCH',linked_subject_path,ITEM,{'type':'vehicle'},{**mut,'If-Match':'"2"'})
assert st==409 and retyped_person['code']=='member_person_locked',('member person type change rejected',st,retyped_person)
st,lh,renamed_person=sreq('PATCH',linked_subject_path,ITEM,{'name':'Tomáš Novák'},{**mut,'If-Match':'"2"'})
assert st==200 and renamed_person['name']=='Tomáš Novák' and lh['ETag']=='"3"',('member person rename allowed',st,renamed_person)
st,_,archived_person=sreq('PATCH',linked_subject_path,ITEM,{'archived':True},{**mut,'If-Match':'"3"'})
assert st==409 and archived_person['code']=='member_person_locked',('member person archive rejected',st,archived_person)
st,_,stale_transfer=sreq('PUT',member_person_url,MEMBER_PERSON,{'subjectId':person['id'],'subjectVersion':1,'currentSubjectId':transfer_person['id'],'currentSubjectVersion':2},{**mut})
assert st==412 and stale_transfer['code']=='precondition_failed',('stale transfer rejected',st,stale_transfer)
# Responsible-member API persistence and membership-validation smoke.
member_user_id=next(m['userId'] for m in owner_members['items'] if m['login']=='member_smoke')
responsible_item={'title':'Responsible member smoke','subjectId':person['id'],'responsibleUserId':member_user_id}
st,rih,responsible=ireq('POST',ibase,ICOLL,responsible_item,{**mut,'Idempotency-Key':'setup-item-responsible'})
assert st==201 and responsible['responsibleUserId']==member_user_id and rih['ETag']=='"1"',('assigned item create',st,responsible)
assert psql(f"SELECT responsible_user_id::text||'|'||version FROM items WHERE id='{responsible['id']}' AND household_id='{household}'")==member_user_id+'|1','assigned create DB column'
responsible_path=ibase+'/'+responsible['id']
st,_,responsible_get=ireq('GET',responsible_path,IITEM,headers=cookie_header)
assert st==200 and responsible_get['responsibleUserId']==member_user_id,('assigned item get',st,responsible_get)
st,_,responsible_list=ireq('GET',ibase,ICOLL,headers=cookie_header)
responsible_list_item=next((x for x in responsible_list['items'] if x['id']==responsible['id']),None)
assert st==200 and responsible_list_item is not None and responsible_list_item['responsibleUserId']==member_user_id,('assigned item list',st,responsible_list_item)
st,rh,assigned_owner=ireq('PATCH',responsible_path,IITEM,{'responsibleUserId':owner_user_id},{**mut,'If-Match':'"1"'})
assert st==200 and assigned_owner['responsibleUserId']==owner_user_id and rh['ETag']=='"2"',('assign owner',st,assigned_owner)
st,rh,title_preserved=ireq('PATCH',responsible_path,IITEM,{'title':'Responsible title changed'},{**mut,'If-Match':'"2"'})
assert st==200 and title_preserved['responsibleUserId']==owner_user_id and rh['ETag']=='"3"',('unrelated patch preserves assignment',st,title_preserved)
st,rh,cleared_responsible=ireq('PATCH',responsible_path,IITEM,{'responsibleUserId':None},{**mut,'If-Match':'"3"'})
assert st==200 and cleared_responsible['responsibleUserId'] is None and rh['ETag']=='"4"',('clear assignment',st,cleared_responsible)
assert psql(f"SELECT COALESCE(responsible_user_id::text,'NULL')||'|'||version FROM items WHERE id='{responsible['id']}'")== 'NULL|4','clear assignment DB NULL/version'
foreign_user=psql(f"INSERT INTO user_accounts(login) VALUES ('other_household_only') RETURNING id").splitlines()[0]
psql(f"INSERT INTO household_memberships(user_id,household_id,role) VALUES ('{foreign_user}','{other_id}','member')")
for invalid_responsible in ('not-a-uuid',random_id,foreign_user):
 st,_,problem=ireq('PATCH',responsible_path,IITEM,{'responsibleUserId':invalid_responsible},{**mut,'If-Match':'"4"'})
 assert st==422 and problem['field']=='responsibleUserId' and problem['code']=='invalid_reference',('invalid responsible user',invalid_responsible,st,problem)
 assert psql(f"SELECT COALESCE(responsible_user_id::text,'NULL')||'|'||version FROM items WHERE id='{responsible['id']}'")== 'NULL|4','invalid assignment changed item/version'
st,_,reuse,_=xreq('POST',ACCEPT_NEW,ACCEPT_NEW,{'token':invitation_token,'login':'second_smoke','password':'a sufficiently long second passphrase'},{'Origin':origin})
assert st==404 and reuse['code']=='invalid_invitation',('reused invitation',st,reuse)
st,_,malformed,_=xreq('POST',ACCEPT_NEW,ACCEPT_NEW,{'token':'malformed','login':'second_smoke','password':'a sufficiently long second passphrase'},{'Origin':origin})
assert st==404 and malformed==reuse,('malformed token must be indistinguishable',st,malformed,reuse)
st,_,forbidden,_=xreq('POST',invite_base,INV,{}, {**member_cookie,'Origin':origin,'Idempotency-Key':'member-must-not-invite'})
assert st==403 and forbidden['code']=='owner_required',('member create invitation',st,forbidden)
st,_,member_list,_=xreq('GET',invite_base,INV,headers=member_cookie)
assert st==403 and member_list['code']=='owner_required',('member list invitations',st,member_list)
st,_,member_revoke_problem,_=xreq('DELETE',f'/api/v1/households/{household}/invitations/{invitation_id}',INV_ITEM,headers={**member_cookie,'Origin':origin})
assert st==403 and member_revoke_problem['code']=='owner_required',('member revoke invitation',st,member_revoke_problem)
st,_,second,_=xreq('POST',invite_base,INV,{}, {**owner_mut,'Idempotency-Key':'smoke-invite-revoke'})
assert st==201 and len(second['token'])==43,('second invitation',st,second)
revoke_path=f'/api/v1/households/{household}/invitations/{second["id"]}'
st,_,_,_=xreq('DELETE',revoke_path,INV_ITEM,headers=owner_mut)
assert st==204,('revoke invitation',st)
st,_,revoked_accept,_=xreq('POST',ACCEPT_NEW,ACCEPT_NEW,{'token':second['token'],'login':'revoked_smoke','password':'a sufficiently long revoked passphrase'},{'Origin':origin})
assert st==404 and revoked_accept['code']=='invalid_invitation',('accept revoked invitation',st,revoked_accept)
st,_,member_conflict_invite,_=xreq('POST',invite_base,INV,{}, {**owner_mut,'Idempotency-Key':'smoke-member-conflict'})
assert st==201,('member conflict invitation',st,member_conflict_invite)
st,_,new_member_conflict,_=xreq('POST',ACCEPT_EXISTING,ACCEPT_EXISTING,{'token':member_conflict_invite['token']}, {**member_cookie,'Origin':origin})
assert st==409 and new_member_conflict['code']=='already_member',('existing member acceptance conflict',st,new_member_conflict)
st,_,anonymous_existing_accept,_=xreq('POST',ACCEPT_EXISTING,ACCEPT_EXISTING,{'token':'invalid'}, {'Origin':origin});assert st==401 and anonymous_existing_accept['code']=='unauthenticated',('existing acceptance requires session',st,anonymous_existing_accept)
st,_,anonymous_existing_accept,_=xreq('POST',ACCEPT_EXISTING,ACCEPT_EXISTING,{'token':'invalid'}, {'Origin':origin});assert st==401 and anonymous_existing_accept['code']=='unauthenticated',('existing acceptance requires session',st,anonymous_existing_accept)
assert psql(f"SELECT accepted_at IS NULL FROM household_invitations WHERE id='{member_conflict_invite['id']}'")=='t','already member conflict consumed invitation'
# Skip 429 fixture: the limiter shares client-IP budget with the remaining invitation checks.
st,_,_,_=xreq('DELETE',revoke_path,INV_ITEM,headers=owner_mut)
assert st==204,('revoke idempotency',st)
st,_,nonmember_invites,_=xreq('GET',f'/api/v1/households/{other_id}/invitations',INV,headers=cookie_header)
assert st==404 and nonmember_invites['code']=='not_found',('nonmember invitations',st,nonmember_invites)
st,_,nonmember_members,_=xreq('GET',f'/api/v1/households/{other_id}/members',MEMBERS,headers=cookie_header)
assert st==404 and nonmember_members['code']=='not_found',('nonmember members',st,nonmember_members)
st,_,anonymous_invites,_=xreq('GET',invite_base,INV)
assert st==401 and anonymous_invites['code']=='unauthenticated',('anonymous invitations',st,anonymous_invites)
st,_,foreign_origin,_=xreq('POST',invite_base,INV,{}, {**owner_mut,'Origin':'http://foreign.example','Idempotency-Key':'foreign-origin'})
assert st==403,('foreign Origin create invitation',st,foreign_origin)
st,_,expired,_=xreq('POST',invite_base,INV,{}, {**owner_mut,'Idempotency-Key':'smoke-invite-expiry'})
assert st==201 and len(expired['token'])==43,('expiry invitation create',st,expired)
psql(f"UPDATE household_invitations SET created_at=now()-interval '8 days', expires_at=now()-interval '1 second' WHERE id='{expired['id']}'")
assert psql(f"SELECT expires_at<now() FROM household_invitations WHERE id='{expired['id']}'")=='t','could not expire invitation fixture'
st,_,expired_accept,_=xreq('POST',ACCEPT_NEW,ACCEPT_NEW,{'token':expired['token'],'login':'expired_smoke','password':'a sufficiently long expired passphrase'},{'Origin':origin})
assert st==404 and expired_accept['code']=='invalid_invitation',('expired invitation',st,expired_accept)
# The full list (default) keeps the expired row as history; includeExpired=false hides it before paging.
def walk_invitations(query):
 found,cursor=[],None
 while True:
  st,_,page,_=xreq('GET',invite_base+'?limit=1'+query+(f'&cursor={cursor}' if cursor else ''),INV,headers=owner_cookie)
  assert st==200 and len(page['items'])<=1,('invitation walk',query,st,page)
  found.extend(page['items']);cursor=page['nextCursor']
  if not cursor: return found
full_walk=walk_invitations('')
active_walk=walk_invitations('&includeExpired=false')
assert any(x['id']==expired['id'] and x['status']=='expired' for x in full_walk),('expired invitation kept in full list',full_walk)
assert [x for x in full_walk if x['id']!=expired['id']]==active_walk and all(x['status']!='expired' for x in active_walk),('active invitation list',full_walk,active_walk)
assert {'revoked','accepted'}<={x['status'] for x in active_walk},('active list keeps terminal history',active_walk)
st,_,bad_filter,_=xreq('GET',invite_base+'?includeExpired=yes',INV,headers=owner_cookie)
assert st==400 and bad_filter['code']=='invalid_query' and bad_filter['parameter']=='includeExpired',('bad includeExpired',st,bad_filter)
assert psql(f"SELECT count(*) FROM household_invitations WHERE id='{expired['id']}' AND accepted_at IS NULL AND revoked_at IS NULL")=='1','expired invitation row must stay in the database'
# Existing-account acceptance success uses a free account and a fresh invitation.
free_user=psql("INSERT INTO user_accounts(login) VALUES ('free_smoke') RETURNING id").splitlines()[0]
owner_hash=psql("SELECT password_hash FROM local_credentials WHERE user_id=(SELECT id FROM user_accounts WHERE login='owner_smoke')")
psql(f"INSERT INTO local_credentials(user_id,password_hash) VALUES ('{free_user}','{owner_hash}')")
st,_,free_invite,_=xreq('POST',invite_base,INV,{}, {**owner_mut,'Idempotency-Key':'smoke-free-account'})
assert st==201,('free-account invitation',st,free_invite)
st,free_headers,_,_=req('POST',{'login':'free_smoke','password':'correct horse battery'},{'Origin':origin})
assert st==201,('free account login',st)
free_cookie={'Cookie':free_headers['Set-Cookie'].split(';',1)[0]}
st,_,free_accept,_=xreq('POST',ACCEPT_EXISTING,ACCEPT_EXISTING,{'token':free_invite['token']},{**free_cookie,'Origin':origin})
assert st==201 and free_accept['role']=='member',('free existing-account acceptance',st,free_accept)
# Household-admin direct add (ADR 0029) runs while registration is off. A
# second membership-less account is added as a member and marked as added directly.
direct_user=psql("INSERT INTO user_accounts(login) VALUES ('direct_smoke') RETURNING id").splitlines()[0]
psql(f"INSERT INTO local_credentials(user_id,password_hash) VALUES ('{direct_user}','{owner_hash}')")
DIRECT_ACC='/api/v1/households/{householdId}/accounts'
st,dh,direct_added,_=xreq('POST',accounts_base,DIRECT_ACC,{'login':'direct_smoke'},owner_mut)
assert st==201 and direct_added['login']=='direct_smoke' and direct_added['role']=='member' and direct_added['userId']==direct_user,('direct add',st,direct_added)
assert psql(f"SELECT count(*) FROM household_memberships WHERE household_id='{household}' AND user_id='{direct_user}' AND role='member' AND added_directly")=='1','direct add membership marked and member'
assert psql(f"SELECT count(*) FROM household_member_assignments WHERE household_id='{household}' AND target_user_id='{direct_user}' AND actor_authority='household_admin'")=='1','direct add audit row'
st,_,direct_again,_=xreq('POST',accounts_base,DIRECT_ACC,{'login':'direct_smoke'},owner_mut)
assert st==200 and direct_again['userId']==direct_user,('direct add replay',st,direct_again)
st,_,direct_unknown,_=xreq('POST',accounts_base,DIRECT_ACC,{'login':'nobody_here'},owner_mut)
assert st==404 and direct_unknown['code']=='account_not_found',('direct add unknown login',st,direct_unknown)
# Administrator MCP policy of one account (ADR 0023, slice B1b1). The owner is the
# instance administrator; the member account owns its own switch and scopes, which
# stay untouched here. Each administrator change appends one account audit row.
ADM_MCP='/api/v1/admin/accounts/{userId}/mcp-policy'
def amcp_req(method,user_id,headers=None,body=None):
 return call(method,f'/api/v1/admin/accounts/{user_id}/mcp-policy',template=ADM_MCP,body=body,headers=headers,sink=fixtures)[:3]
st,h,member_policy=amcp_req('GET',member_account_id,cookie_header)
assert st==200 and member_policy=={'userId':member_account_id,'enabled':None,'maxScopes':None,'userEnabled':True,'userScopes':['tendo:read','tendo:write'],'effectiveScopes':[]} and h['ETag']=='"1"' and h['Cache-Control']=='no-store',('admin read mcp policy',st,member_policy,dict(h))
st,_,member_forbidden=amcp_req('GET',member_account_id,member_cookie)
assert st==403 and member_forbidden['code']=='instance_admin_required',('member reads admin mcp policy',st,member_forbidden)
st,_,missing_policy=amcp_req('GET',random_id,cookie_header)
assert st==404 and missing_policy['code']=='not_found',('admin mcp policy unknown account',st,missing_policy)
st,h,set_policy=amcp_req('PUT',member_account_id,{**owner_mut,'If-Match':'"1"'},{'enabled':False,'maxScopes':['tendo:read']})
assert st==200 and set_policy['enabled'] is False and set_policy['maxScopes']==['tendo:read'] and h['ETag']=='"2"' and h['Cache-Control']=='no-store',('admin set mcp policy',st,set_policy,dict(h))
assert psql(f"SELECT count(*)||'|'||COALESCE(min(policy),'')||'|'||COALESCE(min(actor_user_id::text),'')||'|'||COALESCE(min(target_user_id::text),'')||'|'||COALESCE(min(enabled::text),'')||'|'||COALESCE(min(array_to_string(scopes,',')),'') FROM mcp_policy_events WHERE policy='account' AND target_user_id='{member_account_id}'")==f'1|account|{owner_account_id}|{member_account_id}|false|tendo:read','admin mcp policy audit row'
st,_,admin_bad_scope=amcp_req('PUT',member_account_id,{**owner_mut,'If-Match':'"2"'},{'enabled':None,'maxScopes':['tendo:admin']})
assert st==422 and admin_bad_scope['code']=='invalid_value' and admin_bad_scope['field']=='maxScopes',('admin mcp policy unknown scope',st,admin_bad_scope)
st,_,admin_no_if_match=amcp_req('PUT',member_account_id,owner_mut,{'enabled':None,'maxScopes':None})
assert st==428 and admin_no_if_match['code']=='precondition_required',('admin mcp policy without If-Match',st,admin_no_if_match)
st,_,admin_stale=amcp_req('PUT',member_account_id,{**owner_mut,'If-Match':'"1"'},{'enabled':None,'maxScopes':None})
assert st==412 and admin_stale['code']=='precondition_failed',('admin mcp policy stale If-Match',st,admin_stale)
st,_,member_put=amcp_req('PUT',member_account_id,{**member_cookie,'Origin':origin,'If-Match':'"2"'},{'enabled':None,'maxScopes':None})
assert st==403 and member_put['code']=='instance_admin_required',('member writes admin mcp policy',st,member_put)
st,h,restored_policy=amcp_req('PUT',member_account_id,{**owner_mut,'If-Match':'"2"'},{'enabled':None,'maxScopes':None})
assert st==200 and restored_policy['enabled'] is None and restored_policy['maxScopes'] is None and h['ETag']=='"3"' and h['Cache-Control']=='no-store',('admin restore mcp policy default',st,restored_policy,dict(h))
assert psql(f"SELECT count(*) FROM mcp_policy_events WHERE policy='account' AND target_user_id='{member_account_id}'")=='2','admin mcp policy restore audit row'
# Installation MCP policy and the policy audit list (ADR 0023, slice B1b2). The
# owner is the instance administrator. These routes answer whether or not
# TENDO_MCP_ENABLED is set, so they run here with MCP disabled. The installation
# switch is restored to its migrated state before the block ends.
ADM_INSTALLATION='/api/v1/admin/mcp-policy'
ADM_EVENTS='/api/v1/admin/mcp-policy-events'
def ainst_req(method,headers=None,body=None):
 return call(method,ADM_INSTALLATION,template=ADM_INSTALLATION,body=body,headers=headers,sink=fixtures)[:3]
st,h,inst=ainst_req('GET',cookie_header)
assert st==200 and inst['enabled'] is True and inst['defaultAccountEnabled'] is True and inst['defaultMaxScopes']==['tendo:read','tendo:write'] and inst['operatorEnabled'] is False and h['ETag']=='"1"' and h['Cache-Control']=='no-store',('read installation mcp policy',st,inst,dict(h))
st,_,inst_no_if_match=ainst_req('PUT',owner_mut,body={'enabled':False,'defaultAccountEnabled':True,'defaultMaxScopes':['tendo:read']})
assert st==428 and inst_no_if_match['code']=='precondition_required',('installation mcp policy without If-Match',st,inst_no_if_match)
st,_,inst_stale=ainst_req('PUT',{**owner_mut,'If-Match':'"9"'},body={'enabled':False,'defaultAccountEnabled':True,'defaultMaxScopes':['tendo:read']})
assert st==412 and inst_stale['code']=='precondition_failed',('installation mcp policy stale If-Match',st,inst_stale)
st,_,inst_operator=ainst_req('PUT',{**owner_mut,'If-Match':'"1"'},body={'enabled':True,'operatorEnabled':False,'defaultAccountEnabled':True,'defaultMaxScopes':['tendo:read']})
assert st==400 and inst_operator['code']=='invalid_request',('installation mcp policy sends operatorEnabled',st,inst_operator)
st,_,inst_bad_scope=ainst_req('PUT',{**owner_mut,'If-Match':'"1"'},body={'enabled':True,'defaultAccountEnabled':True,'defaultMaxScopes':['tendo:admin']})
assert st==422 and inst_bad_scope['code']=='invalid_value' and inst_bad_scope['field']=='defaultMaxScopes',('installation mcp policy unknown scope',st,inst_bad_scope)
st,h,inst_off=ainst_req('PUT',{**owner_mut,'If-Match':'"1"'},body={'enabled':False,'defaultAccountEnabled':True,'defaultMaxScopes':['tendo:read']})
assert st==200 and inst_off['enabled'] is False and inst_off['defaultMaxScopes']==['tendo:read'] and h['ETag']=='"2"' and h['Cache-Control']=='no-store',('switch installation mcp off',st,inst_off,dict(h))
assert psql("SELECT count(*)||'|'||COALESCE(min(policy),'')||'|'||COALESCE(min(enabled::text),'')||'|'||COALESCE(min(default_account_enabled::text),'')||'|'||COALESCE(min(array_to_string(scopes,',')),'') FROM mcp_policy_events WHERE policy='installation'")=='1|installation|false|true|tendo:read','installation mcp policy audit row'
st,h,inst_noop=ainst_req('PUT',{**owner_mut,'If-Match':'"2"'},body={'enabled':False,'defaultAccountEnabled':True,'defaultMaxScopes':['tendo:read']})
assert st==200 and inst_noop['enabled'] is False and h['ETag']=='"2"',('installation mcp no-op PUT',st,inst_noop,dict(h))
assert psql("SELECT count(*) FROM mcp_policy_events WHERE policy='installation'")=='1','installation no-op PUT wrote an audit row'
st,_,events=call('GET',ADM_EVENTS,template=ADM_EVENTS,headers=cookie_header,sink=fixtures)[:3]
assert st==200 and events['items'] and events['items'][0]['policy']=='installation' and events['items'][0]['actorUserId']==owner_account_id and events['items'][0]['actorLogin']=='owner_smoke' and events['items'][0]['targetUserId'] is None and events['items'][0]['targetLogin'] is None and events['items'][0]['defaultAccountEnabled'] is True,('installation mcp policy audit list',st,events)
st,_,bad_cursor=call('GET',ADM_EVENTS+'?cursor=p1-not-a-cursor',template=ADM_EVENTS,headers=cookie_header,sink=fixtures)[:3]
assert st==400 and bad_cursor['code']=='invalid_query' and bad_cursor['parameter']=='cursor',('audit list malformed cursor',st,bad_cursor)
st,_,member_events=call('GET',ADM_EVENTS,template=ADM_EVENTS,headers={'Cookie':member_token},sink=fixtures)[:3]
assert st==403 and member_events['code']=='instance_admin_required',('member reads audit list',st,member_events)
st,h,inst_restored=ainst_req('PUT',{**owner_mut,'If-Match':'"2"'},body={'enabled':True,'defaultAccountEnabled':True,'defaultMaxScopes':['tendo:read','tendo:write']})
assert st==200 and inst_restored['enabled'] is True and inst_restored['defaultMaxScopes']==['tendo:read','tendo:write'] and h['ETag']=='"3"',('restore installation mcp policy',st,inst_restored,dict(h))
# Refusals for the documented 401 and 403 answers of the three B1b2 operations.
st,_,anon_inst=call('GET',ADM_INSTALLATION,template=ADM_INSTALLATION,sink=fixtures)[:3]
assert st==401 and anon_inst['code']=='unauthenticated',('installation mcp policy without cookie',st,anon_inst)
st,_,anon_inst_put=call('PUT',ADM_INSTALLATION,template=ADM_INSTALLATION,headers={'Origin':origin,'If-Match':'"3"'},body={'enabled':True,'defaultAccountEnabled':True,'defaultMaxScopes':['tendo:read']},sink=fixtures)[:3]
assert st==401 and anon_inst_put['code']=='unauthenticated',('installation mcp put without cookie',st,anon_inst_put)
st,_,member_inst=call('GET',ADM_INSTALLATION,template=ADM_INSTALLATION,headers=member_cookie,sink=fixtures)[:3]
assert st==403 and member_inst['code']=='instance_admin_required',('member reads installation mcp policy',st,member_inst)
st,_,member_inst_put=call('PUT',ADM_INSTALLATION,template=ADM_INSTALLATION,headers={**member_cookie,'Origin':origin,'If-Match':'"3"'},body={'enabled':True,'defaultAccountEnabled':True,'defaultMaxScopes':['tendo:read']},sink=fixtures)[:3]
assert st==403 and member_inst_put['code']=='instance_admin_required',('member writes installation mcp policy',st,member_inst_put)
st,_,anon_events=call('GET',ADM_EVENTS,template=ADM_EVENTS,sink=fixtures)[:3]
assert st==401 and anon_events['code']=='unauthenticated',('audit list without cookie',st,anon_events)
assert psql("SELECT count(*) FROM mcp_policy_events WHERE policy='installation'")=='2','refusals must not write audit rows'
# Household and personal MCP permissions (#942 slice 2). Each route has one
# success and one refusal: the household write by its administrator, the
# household read by a member, the personal write with the owner's version, and
# the personal read for a household the owner is not in. The owner's personal
# values are restored to inherit before the block ends.
HOUSEHOLD_PERMS='/api/v1/households/{householdId}/mcp-permissions'
PERSONAL_PERMS='/api/v1/mcp/permissions'
def hperm_req(method,headers=None,body=None):
  return call(method,f'/api/v1/households/{household}/mcp-permissions',template=HOUSEHOLD_PERMS,body=body,headers=headers,sink=fixtures)[:3]
def pperm_req(method,query='',headers=None,body=None):
  return call(method,PERSONAL_PERMS+query,template=PERSONAL_PERMS,body=body,headers=headers,sink=fixtures)[:3]
st,h,hperm=hperm_req('GET',cookie_header)
assert st==200 and h['ETag']=='"1"' and h['Cache-Control']=='no-store' and hperm['read']['value']=='inherit' and hperm['write']['value']=='inherit',('read household mcp permissions',st,hperm,dict(h))
st,_,hperm_member=hperm_req('GET',member_cookie)
assert st==200 and hperm_member['read']['value']=='inherit',('member reads household mcp permissions',st,hperm_member)
st,_,hperm_anon=hperm_req('GET')
assert st==401 and hperm_anon['code']=='unauthenticated',('household mcp permissions without cookie',st,hperm_anon)
st,_,hperm_no_if_match=hperm_req('PUT',owner_mut,{'read':'allow','write':'inherit'})
assert st==428 and hperm_no_if_match['code']=='precondition_required',('household mcp permissions without If-Match',st,hperm_no_if_match)
st,h,hperm_set=hperm_req('PUT',{**owner_mut,'If-Match':'"1"'},{'read':'allow','write':'inherit'})
assert st==200 and hperm_set['read']['value']=='allow' and h['ETag']=='"2"' and h['Cache-Control']=='no-store',('set household mcp permissions',st,hperm_set,dict(h))
assert psql(f"SELECT count(*)||'|'||COALESCE(min(policy),'')||'|'||COALESCE(min(household_id::text),'')||'|'||COALESCE(min(array_to_string(allowed_scopes,',')),'')||'|'||COALESCE(min(array_to_string(denied_scopes,',')),'') FROM mcp_policy_events WHERE policy='household' AND household_id='{household}'")=='1|household|'+household+'|tendo:read|','household mcp permissions audit row'
st,_,hperm_member_put=hperm_req('PUT',{**member_cookie,'Origin':origin,'If-Match':'"2"'},{'read':'inherit','write':'inherit'})
assert st==403 and hperm_member_put['code']=='admin_required',('member writes household mcp permissions',st,hperm_member_put)
st,_,hperm_stale=hperm_req('PUT',{**owner_mut,'If-Match':'"1"'},{'read':'inherit','write':'inherit'})
assert st==412 and hperm_stale['code']=='precondition_failed',('household mcp permissions stale If-Match',st,hperm_stale)
st,h,hperm_restored=hperm_req('PUT',{**owner_mut,'If-Match':'"2"'},{'read':'inherit','write':'inherit'})
assert st==200 and hperm_restored['read']['value']=='inherit' and h['ETag']=='"3"',('restore household mcp permissions',st,hperm_restored,dict(h))
# Instance-administrator household permissions (#943). The owner is the instance
# administrator; the member is refused on the admin route, and an unknown
# household is not found. The owner's PUT changes nothing, so the version stays 3.
ADM_HOUSEHOLD_PERMS='/api/v1/admin/households/{householdId}/mcp-permissions'
def adm_hperm_req(household_id,method,headers=None,body=None):
  return call(method,f'/api/v1/admin/households/{household_id}/mcp-permissions',template=ADM_HOUSEHOLD_PERMS,body=body,headers=headers,sink=fixtures)[:3]
st,h,adm_hperm=adm_hperm_req(household,'GET',cookie_header)
assert st==200 and h['ETag']=='"3"' and h['Cache-Control']=='no-store' and adm_hperm['read']['value']=='inherit',('read admin household mcp permissions',st,adm_hperm,dict(h))
st,_,adm_hperm_member=adm_hperm_req(household,'GET',member_cookie)
assert st==403 and adm_hperm_member['code']=='instance_admin_required',('member reads admin household mcp permissions',st,adm_hperm_member)
st,_,adm_hperm_unknown=adm_hperm_req(random_id,'GET',cookie_header)
assert st==404 and adm_hperm_unknown['code']=='not_found',('unknown household admin mcp permissions',st,adm_hperm_unknown)
st,h,adm_hperm_put=adm_hperm_req(household,'PUT',{**owner_mut,'If-Match':'"3"'},{'read':'inherit','write':'inherit'})
assert st==200 and adm_hperm_put['read']['value']=='inherit' and h['ETag']=='"3"',('no-op admin household mcp permissions write',st,adm_hperm_put,dict(h))
st,_,adm_hperm_member_put=adm_hperm_req(household,'PUT',{**member_cookie,'Origin':origin,'If-Match':'"3"'},{'read':'inherit','write':'inherit'})
assert st==403 and adm_hperm_member_put['code']=='instance_admin_required',('member writes admin household mcp permissions',st,adm_hperm_member_put)
st,_,adm_hperm_unknown_put=adm_hperm_req(random_id,'PUT',{**owner_mut,'If-Match':'"3"'},{'read':'inherit','write':'inherit'})
assert st==404 and adm_hperm_unknown_put['code']=='not_found',('unknown household admin mcp permissions write',st,adm_hperm_unknown_put)
st,h,pperm=pperm_req('GET',f'?householdId={household}',cookie_header)
assert st==200 and pperm['read']['effective'] in ('allow','deny') and pperm['available'] in (True,False) and h['ETag']=='"2"' and h['Cache-Control']=='no-store',('read personal mcp permissions',st,pperm,dict(h))
st,_,pperm_anon=pperm_req('GET',f'?householdId={household}')
assert st==401 and pperm_anon['code']=='unauthenticated',('personal mcp permissions without cookie',st,pperm_anon)
st,_,pperm_stranger=pperm_req('GET',f'?householdId={random_id}',cookie_header)
assert st==404 and pperm_stranger['code']=='not_found',('personal mcp permissions non-member household',st,pperm_stranger)
st,_,pperm_no_if_match=pperm_req('PUT','',{**owner_mut},{'read':'inherit','write':'inherit'})
assert st==428 and pperm_no_if_match['code']=='precondition_required',('personal mcp permissions without If-Match',st,pperm_no_if_match)
st,h,pperm_set=pperm_req('PUT',f'?householdId={household}',{**owner_mut,'If-Match':'"2"'},{'read':'allow','write':'inherit'})
assert st==200 and pperm_set['read']['personal']=='allow' and pperm_set['read']['effective']=='allow' and h['ETag']=='"3"' and h['Cache-Control']=='no-store',('set personal mcp permissions',st,pperm_set,dict(h))
assert psql(f"SELECT count(*)||'|'||COALESCE(min(policy),'')||'|'||COALESCE(min(array_to_string(allowed_scopes,',')),'')||'|'||COALESCE(min(array_to_string(denied_scopes,',')),'') FROM mcp_policy_events WHERE policy='user' AND target_user_id='{owner_id}' AND allowed_scopes IS NOT NULL AND cardinality(allowed_scopes)>0")=='1|user|tendo:read|','personal mcp permissions audit row'
st,_,pperm_stale=pperm_req('PUT',f'?householdId={household}',{**owner_mut,'If-Match':'"2"'},{'read':'inherit','write':'inherit'})
# The set above moved the version to 3, so If-Match "2" is stale.
assert st==412 and pperm_stale['code']=='precondition_failed',('personal mcp permissions stale If-Match',st,pperm_stale)
st,h,pperm_restored=pperm_req('PUT',f'?householdId={household}',{**owner_mut,'If-Match':'"3"'},{'read':'inherit','write':'inherit'})
assert st==200 and pperm_restored['read']['personal']=='inherit' and h['ETag']=='"4"',('restore personal mcp permissions',st,pperm_restored,dict(h))
# Administrator grant list and revocations (ADR 0023, slice B1b3). Two grants of
# the member account use the smoke client seeded above; the owner revokes one,
# then the rest. Each revocation is audited once with reason admin and the owner
# as actor. These routes also answer with TENDO_MCP_ENABLED off.
ADM_GRANTS='/api/v1/admin/accounts/{userId}/mcp-grants'
ADM_GRANT='/api/v1/admin/accounts/{userId}/mcp-grants/{grantId}'
member_grants_url=f'/api/v1/admin/accounts/{member_account_id}/mcp-grants'
def seed_member_grant():
 return psql(f"INSERT INTO mcp_grants(user_id,client_id,scopes,resource,created_at,expires_at) VALUES ('{member_account_id}','setupsmokeclient0001',ARRAY['tendo:read'],'{origin}/mcp',now(),now()+interval '1 day') RETURNING id").splitlines()[0]
admin_grant_one,admin_grant_two=seed_member_grant(),seed_member_grant()
st,h,member_grants=call('GET',member_grants_url+'?limit=1',template=ADM_GRANTS,headers=cookie_header,sink=fixtures)[:3]
assert st==200 and [x['id'] for x in member_grants['items']]==[admin_grant_two] and member_grants['nextCursor'] and h['Cache-Control']=='no-store',('admin lists member grants',st,member_grants,dict(h))
st,_,member_grants_next=call('GET',member_grants_url+'?limit=1&cursor='+member_grants['nextCursor'],template=ADM_GRANTS,headers=cookie_header,sink=fixtures)[:3]
assert st==200 and [x['id'] for x in member_grants_next['items']]==[admin_grant_one] and member_grants_next['nextCursor'] is None,('admin grant list second page',st,member_grants_next)
st,_,grants_bad_cursor=call('GET',member_grants_url+'?cursor=g1-not-a-cursor',template=ADM_GRANTS,headers=cookie_header,sink=fixtures)[:3]
assert st==400 and grants_bad_cursor['code']=='invalid_query' and grants_bad_cursor['parameter']=='cursor',('admin grant list malformed cursor',st,grants_bad_cursor)
st,_,grants_missing=call('GET',f'/api/v1/admin/accounts/{random_id}/mcp-grants',template=ADM_GRANTS,headers=cookie_header,sink=fixtures)[:3]
assert st==404 and grants_missing['code']=='not_found',('admin grant list unknown account',st,grants_missing)
st,_,anon_grants=call('GET',member_grants_url,template=ADM_GRANTS,sink=fixtures)[:3]
assert st==401 and anon_grants['code']=='unauthenticated',('admin grant list without cookie',st,anon_grants)
st,_,member_grants_forbidden=call('GET',member_grants_url,template=ADM_GRANTS,headers=member_cookie,sink=fixtures)[:3]
assert st==403 and member_grants_forbidden['code']=='instance_admin_required',('member lists admin grants',st,member_grants_forbidden)
st,_,member_revoke=call('DELETE',member_grants_url+'/'+admin_grant_one,template=ADM_GRANT,headers={**member_cookie,'Origin':origin},sink=fixtures)[:3]
assert st==403 and member_revoke['code']=='instance_admin_required',('member revokes via admin route',st,member_revoke)
st,_,member_revoke_all=call('DELETE',member_grants_url,template=ADM_GRANTS,headers={**member_cookie,'Origin':origin},sink=fixtures)[:3]
assert st==403 and member_revoke_all['code']=='instance_admin_required',('member revokes all via admin route',st,member_revoke_all)
st,_,foreign_revoke=call('DELETE',member_grants_url+'/'+admin_grant_one,template=ADM_GRANT,headers={**cookie_header,'Origin':'http://foreign.example'},sink=fixtures)[:3]
assert st==403,('admin revoke with a foreign Origin',st,foreign_revoke)
st,_,anon_revoke=call('DELETE',member_grants_url+'/'+admin_grant_one,template=ADM_GRANT,headers={'Origin':origin},sink=fixtures)[:3]
assert st==401 and anon_revoke['code']=='unauthenticated',('admin revoke without cookie',st,anon_revoke)
st,_,anon_revoke_all=call('DELETE',member_grants_url,template=ADM_GRANTS,headers={'Origin':origin},sink=fixtures)[:3]
assert st==401 and anon_revoke_all['code']=='unauthenticated',('admin revoke all without cookie',st,anon_revoke_all)
st,_,wrong_owner=call('DELETE',f'/api/v1/admin/accounts/{owner_account_id}/mcp-grants/{admin_grant_one}',template=ADM_GRANT,headers=owner_mut,sink=fixtures)[:3]
assert st==404 and wrong_owner['code']=='not_found',('admin revoke under another account',st,wrong_owner)
st,_,revoke_all_missing=call('DELETE',f'/api/v1/admin/accounts/{random_id}/mcp-grants',template=ADM_GRANTS,headers=owner_mut,sink=fixtures)[:3]
assert st==404 and revoke_all_missing['code']=='not_found',('admin revoke all unknown account',st,revoke_all_missing)
assert psql(f"SELECT count(*) FROM mcp_grants WHERE id IN ('{admin_grant_one}','{admin_grant_two}') AND revoked_at IS NULL")=='2','refused admin revocations changed a grant'
st,h,_,_=call('DELETE',member_grants_url+'/'+admin_grant_one,template=ADM_GRANT,headers=owner_mut,sink=fixtures)
assert st==204 and h['Cache-Control']=='no-store',('admin revokes one grant',st,dict(h))
assert psql(f"SELECT count(*) FROM mcp_grant_events WHERE grant_id='{admin_grant_one}' AND event='revoked' AND reason='admin' AND actor_user_id='{owner_account_id}'")=='1','admin revocation not audited once'
st,_,revoke_again=call('DELETE',member_grants_url+'/'+admin_grant_one,template=ADM_GRANT,headers=owner_mut,sink=fixtures)[:3]
assert st==404 and revoke_again['code']=='not_found',('admin revokes a revoked grant',st,revoke_again)
st,h,_,_=call('DELETE',member_grants_url,template=ADM_GRANTS,headers=owner_mut,sink=fixtures)
assert st==204 and h['Cache-Control']=='no-store',('admin revokes all grants',st,dict(h))
assert psql(f"SELECT string_agg(grant_id::text||':'||reason||':'||actor_user_id::text,',' ORDER BY grant_id) FROM mcp_grant_events WHERE user_id='{member_account_id}' AND event='revoked'")==f'{admin_grant_one}:admin:{owner_account_id},{admin_grant_two}:admin:{owner_account_id}','admin revoke-all must audit each live grant once'
st,_,member_grants_after=call('GET',member_grants_url,template=ADM_GRANTS,headers=cookie_header,sink=fixtures)[:3]
assert st==200 and member_grants_after=={'items':[],'nextCursor':None},('admin grant list after revoke-all',st,member_grants_after)
# Instance-administrator household account center (ADR 0020). The owner is the
# only instance administrator; other_id has one plain member and no admin, so a
# plain-member assignment is refused and an admin assignment is audited with the
# instance-administrator authority. Runs before the member password reset.
ADM_HOUSEHOLDS='/api/v1/admin/households'
ADM_HOUSEHOLD='/api/v1/admin/households/{householdId}'
ADM_DIRECTORY='/api/v1/admin/accounts'
ADM_RENAME='/api/v1/admin/accounts/{userId}'
ADM_ACCOUNTS='/api/v1/admin/households/{householdId}/accounts'
ADM_ACCOUNT='/api/v1/admin/households/{householdId}/accounts/{userId}'
admin_accounts_other=f'/api/v1/admin/households/{other_id}/accounts'
def admin_account_path(user_id):
 return admin_accounts_other+'/'+user_id
def aareq(method,url,template,body=None,headers=None):
 return call(method,url,template=template,body=body,headers=headers,sink=fixtures,ensure_ascii=False)[:3]
assert psql(f"SELECT count(*)||'|'||count(*) FILTER (WHERE role='admin') FROM household_memberships WHERE household_id='{other_id}'")=='1|0','other household must start with one member and no admin'
st,_,requires_admin=aareq('PUT',admin_account_path(member_account_id),ADM_ACCOUNT,{'role':'member'},owner_mut)
assert st==409 and requires_admin['code']=='household_requires_admin',('plain member into admin-less household',st,requires_admin)
assert psql(f"SELECT count(*) FROM household_memberships WHERE household_id='{other_id}' AND user_id='{member_account_id}'")=='0','refused assignment created a membership'
st,ah,other_assigned=aareq('PUT',admin_account_path(free_user),ADM_ACCOUNT,{'role':'admin'},owner_mut)
assert st==201 and other_assigned['userId']==free_user and other_assigned['login']=='free_smoke' and other_assigned['role']=='admin' and ah['ETag']=='"1"' and ah['Cache-Control']=='no-store',('assign existing account as admin',st,other_assigned,dict(ah))
assert psql(f"SELECT role||'|'||version FROM household_memberships WHERE household_id='{other_id}' AND user_id='{free_user}'")=='admin|1','assignment not persisted'
assert psql(f"SELECT count(*) FROM household_member_assignments WHERE household_id='{other_id}' AND target_user_id='{free_user}' AND actor_user_id='{owner_account_id}' AND role='admin' AND actor_authority='instance_admin'")=='1','assignment audit row'
assert psql(f"SELECT count(*) FROM subjects WHERE household_id='{other_id}' AND linked_user_id='{free_user}' AND type='person'")=='1','assignment member person'
assert psql(f"SELECT default_household_id FROM user_accounts WHERE id='{free_user}'")==household,'assignment must not move an existing default household'
st,rh,other_replay=aareq('PUT',admin_account_path(free_user),ADM_ACCOUNT,{'role':'admin'},owner_mut)
assert st==200 and other_replay==other_assigned and rh['ETag']=='"1"',('assignment replay',st,other_replay,dict(rh))
assert psql(f"SELECT count(*) FROM household_member_assignments WHERE household_id='{other_id}' AND target_user_id='{free_user}'")=='1','assignment replay wrote an audit row'
assert psql(f"SELECT version FROM household_memberships WHERE household_id='{other_id}' AND user_id='{free_user}'")=='1','assignment replay bumped the version'
st,_,other_already_member=aareq('PUT',admin_account_path(free_user),ADM_ACCOUNT,{'role':'member'},owner_mut)
assert st==409 and other_already_member['code']=='already_member',('assign another role to an existing member',st,other_already_member)
st,_,admin_households=aareq('GET',ADM_HOUSEHOLDS,ADM_HOUSEHOLDS,headers=cookie_header)
assert st==200 and admin_households['nextCursor'] is None and {h['id'] for h in admin_households['items']}=={household,other_id},('admin household list',st,admin_households)
assert all({'id','name','timezone','createdAt'}<=set(h) and 'viewerRole' not in h and 'items' not in h for h in admin_households['items']),('admin household items carry no household content',admin_households)
assert any(h['id']==other_id and h['name']=='Other' and h['timezone']=='UTC' for h in admin_households['items']),('admin household list content',admin_households)
st,_,admin_directory=aareq('GET',ADM_DIRECTORY+'?q=free',ADM_DIRECTORY,headers=cookie_header)
def utc_time(value):
  return isinstance(value,str) and value.endswith('Z') and datetime.datetime.fromisoformat(value).utcoffset()==datetime.timedelta(0)
# free_smoke has made an authenticated request, so its last activity is a time (ADR 0030).
free_seen=admin_directory['items'][0].get('lastActivityAt') if st==200 and admin_directory['items'] else None
assert st==200 and utc_time(free_seen) and admin_directory['items']==[{'userId':free_user,'login':'free_smoke','loginRenameable':False,'instanceAdmin':False,'lastActivityAt':free_seen}] and admin_directory['nextCursor'] is None,('admin account directory search',st,admin_directory)
st,_,all_directory=aareq('GET',ADM_DIRECTORY,ADM_DIRECTORY,headers=cookie_header)
assert st==200 and {'owner_smoke','member_smoke','free_smoke'}<={a['login'] for a in all_directory['items']} and all(set(a)=={'userId','login','loginRenameable','instanceAdmin','lastActivityAt'} and isinstance(a['loginRenameable'],bool) and a['instanceAdmin'] is (a['login']=='owner_smoke') and (a['lastActivityAt'] is None or utc_time(a['lastActivityAt'])) for a in all_directory['items']),('admin account directory',st,all_directory)
seen={a['login']:a['lastActivityAt'] for a in all_directory['items']}
# The caller has a time; direct_smoke never signed in, so its activity is unknown.
assert utc_time(seen['owner_smoke']) and seen['direct_smoke'] is None,('admin account directory activity',seen)
# Login rename (ADR 0028): an SSO-only account (no local credential) is renamed through the real route. The first answer
# is 200 and the stored row and audit row prove it; a replay of the same request is an idempotent 200 with no new audit
# row; a stale currentLogin is 409 login_changed and changes nothing. Only the owner's grant is exercised here.
sso_user=psql("INSERT INTO user_accounts(login) VALUES ('sso_smoke') RETURNING id").splitlines()[0]
st,rh,renamed=aareq('PATCH',f'/api/v1/admin/accounts/{sso_user}',ADM_RENAME,{'login':'sso_renamed','currentLogin':'sso_smoke'},owner_mut)
assert st==200 and renamed=={'userId':sso_user,'login':'sso_renamed'} and rh['Cache-Control']=='no-store',('rename SSO-only account',st,renamed,dict(rh))
assert psql(f"SELECT login FROM user_accounts WHERE id='{sso_user}'")=='sso_renamed','rename did not persist the login'
assert psql(f"SELECT count(*) FROM login_renames WHERE user_id='{sso_user}'")=='1','rename did not write exactly one audit row'
st,_,replayed=aareq('PATCH',f'/api/v1/admin/accounts/{sso_user}',ADM_RENAME,{'login':'sso_renamed','currentLogin':'sso_renamed'},owner_mut)
assert st==200 and replayed=={'userId':sso_user,'login':'sso_renamed'},('rename replay is idempotent',st,replayed)
assert psql(f"SELECT count(*) FROM login_renames WHERE user_id='{sso_user}'")=='1','an idempotent replay wrote an audit row'
st,_,stale=aareq('PATCH',f'/api/v1/admin/accounts/{sso_user}',ADM_RENAME,{'login':'sso_other','currentLogin':'sso_smoke'},owner_mut)
assert st==409 and stale['code']=='login_changed',('stale rename precondition',st,stale)
assert psql(f"SELECT login FROM user_accounts WHERE id='{sso_user}'")=='sso_renamed','a stale rename changed the login'
st,_,other_accounts=aareq('GET',admin_accounts_other,ADM_ACCOUNTS,headers=cookie_header)
assert st==200 and other_accounts['nextCursor'] is None and {(a['login'],a['role']) for a in other_accounts['items']}=={('other_household_only','member'),('free_smoke','admin')},('admin household accounts',st,other_accounts)
assert all({'userId','login','role','signInMethods'}<=set(a) for a in other_accounts['items']),('admin account items omit reset facts',other_accounts)
st,gh,other_account=aareq('GET',admin_account_path(free_user),ADM_ACCOUNT,headers=cookie_header)
assert st==200 and other_account['userId']==free_user and other_account['login']=='free_smoke' and other_account['role']=='admin' and gh['ETag']=='"1"' and gh['Cache-Control']=='no-store',('admin account read',st,other_account,dict(gh))
st,_,missing_admin_household=aareq('GET',f'/api/v1/admin/households/{random_id}/accounts',ADM_ACCOUNTS,headers=cookie_header)
assert st==404 and missing_admin_household['code']=='not_found',('unknown admin household',st,missing_admin_household)
st,_,missing_admin_account=aareq('GET',f'/api/v1/admin/households/{other_id}/accounts/{random_id}',ADM_ACCOUNT,headers=cookie_header)
assert st==404 and missing_admin_account['code']=='not_found',('unknown admin account',st,missing_admin_account)
# Instance-admin household creation with its first admin (ADR 0021). A fresh
# account becomes the admin of a brand-new household; the create is idempotent
# per actor and key, and a malformed or unknown administrator account never
# answers 404. A dedicated account keeps the later whole-account password-reset
# authority scenario intact.
created_admin=psql("INSERT INTO user_accounts(login) VALUES ('created_admin_smoke') RETURNING id").splitlines()[0]
created_body={'name':'Admin Created','timezone':'Europe/Prague','adminUserId':created_admin}
created_headers={**owner_mut,'Idempotency-Key':'smoke-admin-create'}
st,ch,created_household=aareq('POST',ADM_HOUSEHOLDS,ADM_HOUSEHOLDS,created_body,created_headers)
assert st==201 and created_household['name']=='Admin Created' and created_household['timezone']=='Europe/Prague' and ch['ETag']=='"1"' and ch['Location']==f"/api/v1/admin/households/{created_household['id']}" and ch['Cache-Control']=='no-store',('create admin household',st,created_household,dict(ch))
assert psql(f"SELECT count(*)||'|'||COALESCE(min(role),'') FROM household_memberships WHERE household_id='{created_household['id']}' AND user_id='{created_admin}'")=='1|admin','created household must have its first admin'
assert psql(f"SELECT count(*) FROM household_creations WHERE household_id='{created_household['id']}' AND actor_user_id='{owner_account_id}' AND creation_key='smoke-admin-create' AND octet_length(request_fingerprint)=32")=='1','household creation record'
st,ch_replay,replayed_household=aareq('POST',ADM_HOUSEHOLDS,ADM_HOUSEHOLDS,created_body,created_headers)
assert st==201 and replayed_household==created_household and ch_replay['ETag']=='"1"' and ch_replay['Location']==ch['Location'],('admin household replay',st,replayed_household,dict(ch_replay))
assert psql(f"SELECT count(*) FROM household_creations WHERE actor_user_id='{owner_account_id}' AND creation_key='smoke-admin-create'")=='1','replay created a second household'
st,_,reused_intent=aareq('POST',ADM_HOUSEHOLDS,ADM_HOUSEHOLDS,{**created_body,'name':'Different intent'},created_headers)
assert st==422 and reused_intent['code']=='idempotency_key_reused' and 'field' not in reused_intent,('idempotency key reuse',st,reused_intent)
st,_,unknown_admin=aareq('POST',ADM_HOUSEHOLDS,ADM_HOUSEHOLDS,{'name':'No Admin','timezone':'UTC','adminUserId':random_id},{**owner_mut,'Idempotency-Key':'smoke-admin-create-missing'})
assert st==503 and unknown_admin['code']=='unavailable',('unknown administrator account is not 404',st,unknown_admin)
assert psql(f"SELECT count(*) FROM households WHERE name='No Admin'")=='0','unknown administrator created a household'
st,gh_created,read_household=aareq('GET',f"/api/v1/admin/households/{created_household['id']}",ADM_HOUSEHOLD,headers=cookie_header)
assert st==200 and 'deletable' in read_household and read_household['deletable'] is True and read_household.get('adminCount')==1 and {k:v for k,v in read_household.items() if k not in ('deletable','adminCount')}==created_household and gh_created['ETag']=='"1"' and gh_created['Cache-Control']=='no-store',('read admin household',st,read_household,dict(gh_created))
st,_,missing_household=aareq('GET',f'/api/v1/admin/households/{random_id}',ADM_HOUSEHOLD,headers=cookie_header)
assert st==404 and missing_household['code']=='not_found',('unknown admin household',st,missing_household)
# Household rename and deletion (ADR 0025): throwaway households owned by the owner capture the
# success and refusal responses that the API coverage gate requires, without touching the
# households later steps use. Each is created with the owner as its administrator.
LIFE_ADMIN='/api/v1/admin/households/{householdId}'
LIFE='/api/v1/households/{householdId}'
def life_create(key,name):
 st,lc_headers,lc_body=aareq('POST',ADM_HOUSEHOLDS,ADM_HOUSEHOLDS,{'name':name,'timezone':'UTC','adminUserId':owner_account_id},{**owner_mut,'Idempotency-Key':key})
 assert st==201,('lifecycle household create',st,lc_body)
 return lc_body['id'],lc_headers['ETag']
life_admin,life_admin_etag=life_create('smoke-lifecycle-admin','Lifecycle Admin')
st,rn_headers,rn_body=aareq('PATCH',f'/api/v1/admin/households/{life_admin}',LIFE_ADMIN,{'name':'Lifecycle Admin renamed'},{**owner_mut,'If-Match':life_admin_etag})
assert st==200 and rn_body['name']=='Lifecycle Admin renamed' and rn_headers['ETag']=='"2"',('rename lifecycle household as instance administrator',st,rn_body,dict(rn_headers))
st,_,stale_rename=aareq('PATCH',f'/api/v1/admin/households/{life_admin}',LIFE_ADMIN,{'name':'Stale'},{**owner_mut,'If-Match':life_admin_etag})
assert st==412 and stale_rename['code']=='precondition_failed',('stale instance administrator rename',st,stale_rename)
st,_,unknown_delete=aareq('DELETE',f'/api/v1/admin/households/{random_id}',LIFE_ADMIN,headers={**owner_mut,'If-Match':'"1"'})
assert st==404 and unknown_delete['code']=='not_found',('unknown admin household delete',st,unknown_delete)
st,_,admin_deleted=aareq('DELETE',f'/api/v1/admin/households/{life_admin}',LIFE_ADMIN,headers={**owner_mut,'If-Match':rn_headers['ETag']})
assert st==204 and admin_deleted is None,('delete lifecycle household as instance administrator',st,admin_deleted)
life_owner,life_owner_etag=life_create('smoke-lifecycle-owner','Lifecycle Owner')
st,ro_headers,ro_body,_=call('PATCH','/api/v1/households/'+life_owner,template=LIFE,body={'name':'Lifecycle Owner renamed'},headers={**owner_mut,'If-Match':life_owner_etag},sink=fixtures)
assert st==200 and ro_body['name']=='Lifecycle Owner renamed' and ro_body['deletable'] is True and ro_body.get('adminCount')==1 and ro_headers['ETag']=='"2"',('rename lifecycle household as household administrator',st,ro_body,dict(ro_headers))
st,_,stale_owner_rename,_=call('PATCH','/api/v1/households/'+life_owner,template=LIFE,body={'name':'Stale'},headers={**owner_mut,'If-Match':life_owner_etag},sink=fixtures)
assert st==412 and stale_owner_rename['code']=='precondition_failed',('stale household administrator rename',st,stale_owner_rename)
st,_,owner_deleted,_=call('DELETE','/api/v1/households/'+life_owner,template=LIFE,headers={**owner_mut,'If-Match':ro_headers['ETag']},sink=fixtures)
assert st==204 and owner_deleted is None,('delete lifecycle household as household administrator',st,owner_deleted)
st,_,other_last_admin=aareq('PATCH',admin_account_path(free_user),ADM_ACCOUNT,{'role':'member'},{**owner_mut,'If-Match':'"1"'})
assert st==409 and other_last_admin['code']=='last_admin',('sole admin of the other household',st,other_last_admin)
assert psql(f"SELECT role FROM household_memberships WHERE household_id='{other_id}' AND user_id='{free_user}'")=='admin','last-admin rejection changed the other household role'
st,oh,self_assigned=aareq('PUT',admin_account_path(owner_account_id),ADM_ACCOUNT,{'role':'admin'},owner_mut)
assert st==201 and oh['ETag']=='"1"' and self_assigned['userId']==owner_account_id and self_assigned['role']=='admin',('instance administrator self-assignment',st,self_assigned,dict(oh))
assert psql(f"SELECT count(*) FROM household_member_assignments WHERE household_id='{other_id}' AND target_user_id='{owner_account_id}' AND actor_user_id='{owner_account_id}' AND actor_authority='instance_admin'")=='1','self-assignment audit row'
st,dh,other_demoted=aareq('PATCH',admin_account_path(free_user),ADM_ACCOUNT,{'role':'member'},{**owner_mut,'If-Match':gh['ETag']})
assert st==200 and other_demoted['role']=='member' and dh['ETag']=='"2"',('instance administrator demotes a household admin',st,other_demoted,dict(dh))
assert psql(f"SELECT count(*)||'|'||COALESCE(min(previous_role),'')||'|'||COALESCE(min(new_role),'')||'|'||COALESCE(min(actor_authority),'') FROM household_role_changes WHERE household_id='{other_id}' AND target_user_id='{free_user}' AND actor_user_id='{owner_account_id}'")=='1|admin|member|instance_admin','instance-administrator role change audit row'
st,_,other_removed=aareq('DELETE',admin_account_path(free_user),ADM_ACCOUNT,headers={**owner_mut,'If-Match':dh['ETag']})
assert st==204 and other_removed is None,('instance administrator removes a membership',st,other_removed)
assert psql(f"SELECT count(*) FROM household_memberships WHERE household_id='{other_id}' AND user_id='{free_user}'")=='0','instance-admin removal left the membership'
assert psql(f"SELECT count(*)||'|'||COALESCE(min(previous_role),'')||'|'||COALESCE(min(actor_authority),'') FROM household_member_removals WHERE household_id='{other_id}' AND target_user_id='{free_user}' AND actor_user_id='{owner_account_id}'")=='1|member|instance_admin','instance-administrator removal audit row'
assert psql(f"SELECT count(*) FROM user_sessions WHERE user_id='{free_user}'")=='1','instance-admin removal must not revoke sessions'
assert psql(f"SELECT default_household_id FROM user_accounts WHERE id='{free_user}'")==household,'instance-admin removal must keep an unrelated default household'
other_roles_before=psql(f"SELECT string_agg(user_id::text||'|'||role||'|'||version,',' ORDER BY user_id) FROM household_memberships WHERE household_id='{other_id}'")
other_assignments_before=psql(f"SELECT count(*) FROM household_member_assignments WHERE household_id='{other_id}'")
member_admin_routes=(
 ('GET',ADM_HOUSEHOLDS,ADM_HOUSEHOLDS,None,None),
 ('POST',ADM_HOUSEHOLDS,ADM_HOUSEHOLDS,{'name':'Denied','timezone':'UTC','adminUserId':member_account_id},None),
 ('GET',f'/api/v1/admin/households/{other_id}',ADM_HOUSEHOLD,None,None),
 ('GET',ADM_DIRECTORY+'?q=free',ADM_DIRECTORY,None,None),
 ('GET',admin_accounts_other,ADM_ACCOUNTS,None,None),
 ('GET',admin_account_path(owner_account_id),ADM_ACCOUNT,None,None),
 ('PUT',admin_account_path(free_user),ADM_ACCOUNT,{'role':'admin'},None),
 ('PATCH',admin_account_path(owner_account_id),ADM_ACCOUNT,{'role':'member'},{'If-Match':'"1"'}),
 ('DELETE',admin_account_path(owner_account_id),ADM_ACCOUNT,None,{'If-Match':'"1"'}),
 ('PATCH',f'/api/v1/admin/accounts/{owner_account_id}','/api/v1/admin/accounts/{userId}',{'login':'owner_smoke','currentLogin':'owner_smoke'},None),
)
for method,url,template,body,extra in member_admin_routes:
 st,_,member_admin_problem=aareq(method,url,template,body,{**member_cookie,'Origin':origin,**(extra or {})})
 assert st==403 and member_admin_problem['code']=='instance_admin_required',('member on instance-admin route',method,url,st,member_admin_problem)
st,_,member_deletion=aareq('POST','/api/v1/admin/account-deletions','/api/v1/admin/account-deletions',{'userId':owner_account_id,'confirmLogin':'owner_smoke'},{**member_cookie,'Origin':origin})
assert st==403 and member_deletion['code']=='instance_admin_required',('member on account deletion',st,member_deletion)
assert len(member_admin_routes)==10 and psql(f"SELECT string_agg(user_id::text||'|'||role||'|'||version,',' ORDER BY user_id) FROM household_memberships WHERE household_id='{other_id}'")==other_roles_before and psql(f"SELECT count(*) FROM household_member_assignments WHERE household_id='{other_id}'")==other_assignments_before,'member requests changed instance-admin state'
# Global account deletion (ADR 0022). A dedicated account with a password,
# a session and a membership is anonymized in place; every refusal comes first
# and changes nothing. The created household's sole admin cannot be deleted.
ADM_DELETE='/api/v1/admin/account-deletions'
doomed=psql("INSERT INTO user_accounts(login) VALUES ('doomed_smoke') RETURNING id").splitlines()[0]
psql(f"INSERT INTO local_credentials(user_id,password_hash) VALUES ('{doomed}','{owner_hash}')")
st,_,doomed_assigned=aareq('PUT',f"/api/v1/admin/households/{created_household['id']}/accounts/{doomed}",ADM_ACCOUNT,{'role':'member'},owner_mut)
assert st==201,('assign doomed account',st,doomed_assigned)
# The session is seeded directly: the per-client sign-in limit is budgeted for
# the later owner re-logins.
doomed_token=base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip('=')
psql(f"INSERT INTO user_sessions(user_id,token_hash,created_at,expires_at,sign_in_method) VALUES ('{doomed}',decode('{hashlib.sha256(doomed_token.encode()).hexdigest()}','hex'),now(),now()+interval '1 day','password')")
doomed_cookie={'Cookie':f'tendo_session={doomed_token}'}
st,_,doomed_live,_=req('GET',headers=doomed_cookie,record=False)
assert st==200 and doomed_live['login']=='doomed_smoke',('doomed account session before deletion',st,doomed_live)
for body,status,code in (
 ({'userId':'not-a-uuid','confirmLogin':'doomed_smoke'},422,'invalid_reference'),
 ({'userId':owner_account_id,'confirmLogin':'owner_smoke'},409,'cannot_delete_self'),
 ({'userId':random_id,'confirmLogin':'doomed_smoke'},404,'not_found'),
 ({'userId':doomed,'confirmLogin':'Doomed_smoke'},422,'mismatch'),
 ({'userId':created_admin,'confirmLogin':'created_admin_smoke'},409,'last_admin'),
):
 st,dh_refused,refused=aareq('POST',ADM_DELETE,ADM_DELETE,body,owner_mut)
 assert st==status and refused['code']==code and dh_refused['Cache-Control']=='no-store',('account deletion refusal',body,st,refused)
assert psql("SELECT count(*) FROM user_accounts WHERE deleted_at IS NOT NULL")=='0' and psql("SELECT count(*) FROM account_deletions")=='0','a refused deletion changed state'
st,dh_deleted,deleted=aareq('POST',ADM_DELETE,ADM_DELETE,{'userId':doomed,'confirmLogin':'doomed_smoke'},owner_mut)
assert st==204 and deleted is None and dh_deleted['Cache-Control']=='no-store',('delete account',st,deleted,dict(dh_deleted))
assert psql(f"SELECT login||'|'||(deleted_at IS NOT NULL)||'|'||(email IS NULL)||'|'||(default_household_id IS NULL) FROM user_accounts WHERE id='{doomed}'")=='~deleted-'+doomed.replace('-','')+'|true|true|true','account must be anonymized in place'
assert psql(f"SELECT (SELECT count(*) FROM local_credentials WHERE user_id='{doomed}')||'|'||(SELECT count(*) FROM user_sessions WHERE user_id='{doomed}')||'|'||(SELECT count(*) FROM household_memberships WHERE user_id='{doomed}')")=='0|0|0','deletion left credentials, sessions or memberships'
assert psql(f"SELECT count(*) FROM account_deletions WHERE user_id='{doomed}' AND actor_user_id='{owner_account_id}'")=='1','account deletion record'
assert psql(f"SELECT count(*) FROM household_member_removals WHERE target_user_id='{doomed}' AND actor_user_id='{owner_account_id}' AND actor_authority='instance_admin'")=='1','deletion removal audit row'
st,_,doomed_session,_=req('GET',headers=doomed_cookie,record=False)
assert st==401,('deleted account session',st,doomed_session)
assert psql("SELECT count(*) FROM user_accounts WHERE login='doomed_smoke' AND deleted_at IS NULL")=='0','deleted login must not resolve to a live account'
st,_,deleted_again=aareq('POST',ADM_DELETE,ADM_DELETE,{'userId':doomed,'confirmLogin':'doomed_smoke'},owner_mut)
assert st==404 and deleted_again['code']=='not_found',('repeat deletion',st,deleted_again)
st,_,directory_after=aareq('GET',ADM_DIRECTORY+'?q=doomed',ADM_DIRECTORY,headers=cookie_header)
assert st==200 and directory_after['items']==[],('deleted account in directory',st,directory_after)
# The owner already belongs to this household; acceptance must be refused without consuming a fresh invitation.
st,_,own_invite,_=xreq('POST',invite_base,INV,{}, {**owner_mut,'Idempotency-Key':'smoke-owner-conflict'})
assert st==201,('owner conflict invitation',st,own_invite)
st,_,owner_conflict,_=xreq('POST',ACCEPT_EXISTING,ACCEPT_EXISTING,{'token':own_invite['token']},owner_mut)
assert st==409 and owner_conflict['code']=='already_member',('owner already belongs to target household',st,owner_conflict)
assert psql(f"SELECT accepted_at IS NULL AND revoked_at IS NULL FROM household_invitations WHERE id='{own_invite['id']}'")=='t','already-member failure consumed invitation'
# Admin-issued local-password reset: token returned once, stored only as a
# digest, superseded by a re-issue, cancellable idempotently, and redeemable
# exactly once. Redemption replaces the hash and deletes the member's sessions.
RESET='/api/v1/households/{householdId}/accounts/{userId}/password-reset'
reset_base=f'{accounts_base}/{member_account_id}/password-reset'
st,_,reset_self=areq('POST',accounts_base+'/'+owner_account_id+'/password-reset',RESET,{},owner_mut)
assert st==409 and reset_self['code']=='cannot_reset_self',('self password reset',st,reset_self)
st,_,reset_issued=areq('POST',reset_base,RESET,{},owner_mut)
assert st==201 and len(reset_issued['token'])==43 and reset_issued['expiresAt']>reset_issued['createdAt'],('issue password reset',st,reset_issued)
reset_digest=hashlib.sha256(reset_issued['token'].encode()).hexdigest()
assert psql(f"SELECT count(*) FROM password_reset_tokens WHERE target_user_id='{member_account_id}' AND token_hash=decode('{reset_digest}','hex') AND used_at IS NULL AND revoked_at IS NULL")=='1','password reset digest not stored'
assert psql(f"SELECT count(*) FROM password_reset_tokens prt WHERE prt.target_user_id='{member_account_id}' AND to_jsonb(prt)::text LIKE '%'||'{reset_issued['token']}'||'%'")=='0','raw password reset token appears in database row'
st,_,reset_cancel_self=areq('DELETE',accounts_base+'/'+owner_account_id+'/password-reset',RESET,headers=owner_mut)
assert st==409 and reset_cancel_self['code']=='cannot_reset_self',('self password reset cancel',st,reset_cancel_self)
st,_,reset_cancelled=areq('DELETE',reset_base,RESET,headers=owner_mut)
assert st==204,('cancel password reset',st)
st,_,reset_cancelled_again=areq('DELETE',reset_base,RESET,headers=owner_mut)
assert st==204,('idempotent cancel password reset',st)
st,_,reset_issued=areq('POST',reset_base,RESET,{},owner_mut)
assert st==201,('re-issue password reset',st)
st,_,reset_replay=areq('POST','/api/v1/auth/password-reset','/api/v1/auth/password-reset',{'token':'short','password':'a sufficiently long reset passphrase'},{'Origin':origin})
assert st==404 and reset_replay['code']=='invalid_password_reset',('malformed reset token',st,reset_replay)
reset_password='a sufficiently long reset passphrase'
st,_,reset_redeemed=areq('POST','/api/v1/auth/password-reset','/api/v1/auth/password-reset',{'token':reset_issued['token'],'password':reset_password},{'Origin':origin})
assert st==200 and reset_redeemed=={'login':'member_smoke'},('redeem password reset',st,reset_redeemed)
st,_,reset_used=areq('GET',accounts_base,ACC,headers=member_cookie)
assert st==401 and reset_used['code']=='unauthenticated',('reset must delete target sessions',st,reset_used)
st,_,old_password,_=req('POST',member_login,{'Origin':origin},record=False)
assert st==401 and old_password['code']=='invalid_credentials',('old password after reset',st,old_password)
st,member_login_headers,_,_=req('POST',{'login':'member_smoke','password':reset_password},{'Origin':origin},record=False)
assert st==201,('new password after reset',st)
# Membership removal: an admin removes another member. The membership and its
# effects disappear, an audit row records who removed whom, and the removed
# account's sessions are not revoked.
st,freegh,free_account=areq('GET',accounts_base+'/'+free_user,ACC_ITEM,headers=cookie_header)
assert st==200 and free_account['role']=='member',('free account read',st,free_account)
st,_,removed_member=areq('DELETE',accounts_base+'/'+free_user,ACC_ITEM,headers={**owner_mut,'If-Match':freegh['ETag']})
assert st==204 and removed_member is None,('remove member',st,removed_member)
assert psql(f"SELECT count(*) FROM household_memberships WHERE household_id='{household}' AND user_id='{free_user}'")=='0','removal left the membership'
assert psql(f"SELECT count(*) FROM household_member_removals WHERE household_id='{household}' AND target_user_id='{free_user}' AND actor_user_id='{owner_account_id}' AND previous_role='member'")=='1','removal audit row'
assert psql(f"SELECT count(*) FROM user_sessions WHERE user_id='{free_user}'")=='1','removal must not revoke sessions'
# A plain member leaves on their own: the household read carries the caller's
# membership version, which the member quotes as If-Match. The account route is
# admin-only and is never needed. After 204 the household is no longer visible.
leaver_cookie={'Cookie':member_login_headers['Set-Cookie'].split(';',1)[0]}
st,_,leaver_hb=hreq(household,leaver_cookie,record=False)
assert st==200 and leaver_hb['viewerRole']=='member' and isinstance(leaver_hb['viewerMembershipVersion'],int) and leaver_hb['viewerMembershipVersion']>=1,('member household for leave',st,leaver_hb)
leaver_version=psql(f"SELECT version::text FROM household_memberships WHERE household_id='{household}' AND user_id='{member_account_id}'")
assert leaver_version and str(leaver_hb['viewerMembershipVersion'])==leaver_version,('viewerMembershipVersion must equal the stored membership version',leaver_hb,leaver_version)
st,_,member_account_read=areq('GET',accounts_base+'/'+member_account_id,ACC_ITEM,headers=leaver_cookie)
assert st==403 and member_account_read['code']=='admin_required',('plain member account read stays admin-only',st,member_account_read)
leaver_tag='"' + str(leaver_hb['viewerMembershipVersion']) + '"'
# A plain member may only leave. Removing an admin, or a target that does not
# belong to this household, is the same 403 admin_required and reveals nothing.
st,_,member_removes_admin=areq('DELETE',accounts_base+'/'+owner_account_id,ACC_ITEM,headers={**leaver_cookie,'Origin':origin,'If-Match':leaver_tag})
assert st==403 and member_removes_admin['code']=='admin_required',('plain member may not remove another member',st,member_removes_admin)
st,_,member_removes_unknown=areq('DELETE',accounts_base+'/0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b61',ACC_ITEM,headers={**leaver_cookie,'Origin':origin,'If-Match':leaver_tag})
assert st==403 and member_removes_unknown['code']=='admin_required',('plain member refusal must not depend on target existence',st,member_removes_unknown)
st,_,left=areq('DELETE',accounts_base+'/'+member_account_id,ACC_ITEM,headers={**leaver_cookie,'Origin':origin,'If-Match':leaver_tag})
assert st==204 and left is None,('member leaves with its own version',st,left)
st,_,left_gone=hreq(household,leaver_cookie,record=False)
assert st==404 and left_gone['code']=='not_found',('left household is no longer visible',st,left_gone)
assert psql(f"SELECT count(*) FROM household_memberships WHERE household_id='{household}' AND user_id='{member_account_id}'")=='0','self-leave left the membership'
assert psql(f"SELECT count(*) FROM household_member_removals WHERE household_id='{household}' AND target_user_id='{member_account_id}' AND actor_user_id='{member_account_id}'")=='1','self-leave audit row'
assert psql(f"SELECT default_household_id IS NULL FROM user_accounts WHERE id='{member_account_id}'")=='t','self-leave must clear the last default household'
status,h,_,_=req('DELETE',headers={'Origin':origin,'Cookie':f'tendo_session={token}'})
assert status==204,('logout',status)
fixtures.append({'path':'/api/v1/session','method':'delete','status':status,'headers':dict(h.items())})

st,stale_headers,stale_problem,_=xreq('GET',invite_base,INV,headers={'Cookie':f'tendo_session={token}'})
assert st==401 and stale_problem['code']=='unauthenticated' and 'Set-Cookie' in stale_headers,('stale session invitation 401',st,stale_problem,dict(stale_headers))
cleared=[p.strip().lower() for p in h['Set-Cookie'].split(';')]
assert cleared[0]=='tendo_session=' and 'max-age=0' in cleared and 'httponly' in cleared and 'samesite=lax' in cleared and 'path=/' in cleared,cleared
status,_,logout_origin_error,_=req('DELETE',headers={'Cookie':f'tendo_session={token}'});assert status==403,('logout without Origin',status)
status,_,b,_=req('GET',headers={'Cookie':f'tendo_session={token}'});assert status==401 and b['code']=='unauthenticated',('revoked cookie',status,b)
status,_,b=ireq('PATCH',fixed_undo_path,CUNDO,{'undone':True},{'Origin':origin,'Cookie':f'tendo_session={token}','If-Match':'"3"'});assert status==401 and b['code']=='unauthenticated',('undo with revoked cookie',status,b)
status,h,b_revoked=hreq(household,cookie_header);assert status==401 and b_revoked['code']=='unauthenticated',('household with revoked cookie',status,b_revoked)
st,stale_summary_headers,stale_summary=ireq(
 'GET',summary_url,SUMMARY,headers=cookie_header)
assert st==401 and stale_summary['code']=='unauthenticated'
assert 'Set-Cookie' in stale_summary_headers,('stale session summary 401',st,stale_summary,dict(stale_summary_headers))
stale_summary_cookie=[p.strip().lower() for p in stale_summary_headers['Set-Cookie'].split(';')]
assert stale_summary_cookie[0]=='tendo_session=' and 'max-age=0' in stale_summary_cookie,stale_summary_cookie
status,login_response_headers,_,_=call('POST','/api/v1/session',body={'login':'owner_smoke','password':'correct horse battery'},headers={'Origin':origin})
assert status==201,('owner re-login',status)
login_cookie=login_response_headers.get_all('Set-Cookie')[0].split(';',1)[0]
new_token=login_cookie.split('=',1)[1]
replay_version=psql(f"SELECT version::text FROM items WHERE id='{fixed_late['id']}'")
status,_,undone_retry=ireq('POST',cpath(fixed_late['id']),CITEM,{'completedOn':'2026-10-06'},{'Origin':origin,'Cookie':login_cookie,'If-Match':'"3"','Idempotency-Key':'fixed-late'});assert status==201 and undone_retry['id']==receipt['id'] and undone_retry['undoneAt']==undone['undoneAt'] and undone_retry['undoneByUserId']==undone['undoneByUserId'] and psql(f"SELECT version::text FROM items WHERE id='{fixed_late['id']}'")== replay_version,('undone completion-key replay',status,undone_retry)
stale=[p.strip().lower() for p in h['Set-Cookie'].split(';')]
assert stale[0]=='tendo_session=' and 'max-age=0' in stale and 'httponly' in stale and 'samesite=lax' in stale and 'path=/' in stale,stale
assert psql(f"SELECT count(*) FROM user_sessions WHERE token_hash=decode('{__import__('hashlib').sha256(new_token.encode()).hexdigest()}','hex')")== '1','new session row should remain'
with open(os.environ['SETUP_SMOKE_FIXTURES'],'w',encoding='utf-8') as f:json.dump(fixtures,f)
with open(os.environ['SETUP_SMOKE_ITEM_FIXTURES'],'w',encoding='utf-8') as f:json.dump(item_fixtures,f)
PY
# Email phase (#841): the same installation with SMTP on. The mail server is a minimal sink on the private Compose
# network, run by the Perl of the running postgres container. It relays nothing and writes each message to a private file.
"${compose[@]}" exec -T postgres perl -MIO::Socket::INET -e '
$| = 1;
my $server = IO::Socket::INET->new(LocalAddr => "0.0.0.0", LocalPort => 2525, Listen => 5, ReuseAddr => 1) or die "listen: $!";
print "READY\n";
while (my $client = $server->accept) {
  $client->autoflush(1);
  print $client "220 sink ESMTP\r\n";
  my $data = 0;
  while (my $line = <$client>) {
    $line =~ s/\r?\n$//;
    if ($data) {
      if ($line eq ".") { $data = 0; print "END\n"; print $client "250 accepted\r\n"; next; }
      $line =~ s/^\.//;
      print "$line\n";
    }
    elsif ($line =~ /^DATA$/i) { $data = 1; print $client "354 go ahead\r\n"; }
    elsif ($line =~ /^QUIT$/i) { print $client "221 bye\r\n"; last; }
    else { print "RCPT $1\n" if $line =~ /^RCPT TO:<([^>]+)>/i; print $client "250 ok\r\n"; }
  }
  close $client;
}' </dev/null >"$temp_dir/mail" 2>"$temp_dir/mail-errors" &
for _ in $(seq 1 30); do
  if grep -qx READY "$temp_dir/mail"; then break; fi
  sleep 1
done
grep -qx READY "$temp_dir/mail" || { printf 'Local SMTP sink did not start\n' >&2; cat "$temp_dir/mail-errors" >&2; exit 1; }
TENDO_SMTP_ENABLED=true TENDO_SMTP_HOST=postgres TENDO_SMTP_PORT=2525 TENDO_SMTP_SECURITY=none TENDO_SMTP_FROM_ADDRESS=tendo@example.com
TENDO_REGISTRATION_ENABLED=true
"${compose[@]}" up -d --wait --wait-timeout 90 app
python3 "$root/scripts/setup_smoke_api_capture.py" email "$origin" "$temp_dir/mail" "$session_fixtures"
python3 "$root/scripts/setup_smoke_api_capture.py" registration "$origin" "$session_fixtures"
API_RESPONSE_FIXTURES="$session_fixtures" node "$root/api/check-health.mjs"
API_RESPONSE_FIXTURES="$fixtures" node "$root/api/check-health.mjs"
API_RESPONSE_FIXTURES="$item_fixtures" node "$root/api/check-health.mjs"
all_fixtures=$(mktemp)
python3 "$root/scripts/setup_smoke_api_capture.py" validate "$root" \
  "$session_fixtures" "$fixtures" "$item_fixtures" "$all_fixtures"
rm -f "$all_fixtures"
rm -f "$session_fixtures"
"${compose[@]}" restart app >/dev/null
persisted=0
for _ in $(seq 1 60); do
  if python3 - "$origin/api/v1/auth/setup" 2>/dev/null <<'PY'; then persisted=1; break; fi
import json, signal, sys, urllib.request
# urllib's timeout applies to each socket operation, so a trickling response could outlast it.
# The alarm is the total 3-second deadline; its default action ends the process as a failed attempt.
signal.alarm(3)
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*a,**k): return None
opener=urllib.request.build_opener(NoRedirect)
with opener.open(sys.argv[1],timeout=3) as response:
 assert response.status==200
 body=json.load(response)
assert type(body) is dict and len(body)==1 and body.get('required') is False
PY
  sleep 1
done
if (( persisted == 0 )); then printf 'First-owner setup state did not persist across app restart\n' >&2; exit 1; fi
python3 "$root/scripts/setup_smoke_api_capture.py" duplicate-setup "$origin" "$TENDO_SETUP_TOKEN"

# Runtime phase: health contract, database outage/recovery, container hardening and graceful shutdown.
poll_status() {
  local path=$1 expected=$2 deadline=$((SECONDS + 60)) status
  while (( SECONDS < deadline )); do
    if status=$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 2 "$origin$path"); then
      if [[ "$status" == "$expected" ]]; then return 0; fi
    else
      status=connection-failed
    fi
    sleep 1
  done
  printf 'Timed out waiting for %s HTTP %s; last status=%s\n' "$path" "$expected" "$status" >&2
  return 1
}

poll_status /health/live 200
poll_status /health/ready 200
RUNTIME_HEALTH_ORIGIN="$origin" \
  node "$root/api/check-health.mjs"
python3 - "$temp_dir/health-fixtures.json" "$origin" <<'PY'
import json, sys, urllib.request
fixtures=[]
for path in ('/health/live','/health/ready'):
    with urllib.request.urlopen(sys.argv[2]+path, timeout=3) as response:
        fixtures.append({
        'path': path, 'method': 'get', 'status': response.status,
        'headers': dict(response.headers.items()),
        'body': json.loads(response.read()),
    })
with open(sys.argv[1],'w') as output: json.dump(fixtures,output)
PY
curl --silent --show-error --max-time 5 -D "$temp_dir/headers" -o "$temp_dir/body" \
  -H 'X-Request-ID: smoke_assertion-01' "$origin/health/ready"
python3 - "$temp_dir/headers" "$temp_dir/body" <<'PY'
import json, re, sys
with open(sys.argv[1], encoding="utf-8") as source:
    headers = source.read().lower()
with open(sys.argv[2], encoding="utf-8") as source:
    body = json.load(source)
assert re.search(r"^x-request-id: [a-z0-9._-]{1,64}\r?$", headers, re.M), headers
assert re.search(r"^cache-control: no-store\r?$", headers, re.M), headers
assert body == {"status": "ok"}, body
PY
"${compose[@]}" stop postgres
poll_status /health/ready 503
poll_status /health/live 200
RUNTIME_HEALTH_ORIGIN="$origin" \
  RUNTIME_HEALTH_EXPECT=unavailable node "$root/api/check-health.mjs"
python3 - "$temp_dir/health-fixtures.json" "$origin" <<'PY'
import json, sys, urllib.request, urllib.error
with open(sys.argv[1]) as source: fixtures=json.load(source)
for path in ('/health/live','/health/ready'):
    try:
        response=urllib.request.urlopen(sys.argv[2]+path, timeout=3)
    except urllib.error.HTTPError as error:
        response=error
    raw=response.read()
    fixtures.append({
        'path': path, 'method': 'get', 'status': response.status,
        'headers': dict(response.headers.items()),
        'body': json.loads(raw) if raw else None,
    })
with open(sys.argv[1],'w') as output: json.dump(fixtures,output)
PY
API_RESPONSE_FIXTURES="$temp_dir/health-fixtures.json" \
  API_REQUIRE_OPERATION_COVERAGE=1 API_OPERATION_COVERAGE_SCOPE=getLiveness,getReadiness \
  node "$root/api/check-health.mjs"
"${compose[@]}" start postgres
"${compose[@]}" up -d --wait --wait-timeout 90 postgres
poll_status /health/ready 200

container=$("${compose[@]}" ps -q app)
[[ $(docker inspect --format '{{.Config.User}}' "$container") == 65532:65532 ]]
[[ $(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}' "$container") == true ]]
[[ $(docker inspect --format '{{json .HostConfig.CapDrop}}' "$container") == '["ALL"]' ]]
[[ $(docker inspect --format '{{json .HostConfig.SecurityOpt}}' "$container") == '["no-new-privileges:true"]' ]]
[[ $(docker inspect --format '{{json .NetworkSettings.Ports}}' "$("${compose[@]}" ps -q postgres)") == *'null'* ]]
# The static binary runs on distroless static: CA certificates and tzdata, but no C library or OpenSSL to patch.
app_files=$(docker export "$container" | tar -t)
grep -qx 'etc/ssl/certs/ca-certificates.crt' <<<"$app_files"
grep -qx 'tendo' <<<"$app_files"
if grep -Eq '(^|/)(libc\.so\.6|libssl\.so\.3|libcrypto\.so\.3)$' <<<"$app_files"; then
  echo "app image ships a C library or OpenSSL; the runtime base must stay distroless static" >&2
  exit 1
fi

"${compose[@]}" stop app >/dev/null
"${compose[@]}" start app >/dev/null
"${compose[@]}" up -d --wait --wait-timeout 90 app
container=$("${compose[@]}" ps -q app)
started=$SECONDS
docker kill --signal=TERM "$container" >/dev/null
deadline=$((SECONDS + 15))
while [[ $(docker inspect --format '{{.State.Running}}' "$container") == true ]]; do
  if (( SECONDS >= deadline )); then
    printf 'app did not exit within 15 seconds after SIGTERM (elapsed %d seconds)\n' "$((SECONDS - started))" >&2
    exit 1
  fi
  sleep 1
done
exit_code=$(docker inspect --format '{{.State.ExitCode}}' "$container")
[[ "$exit_code" == 0 ]] || { printf 'app exited with code %s after SIGTERM\n' "$exit_code" >&2; exit 1; }
printf 'First-owner setup, session API and runtime smoke passed.\n'
