#!/usr/bin/env bash
set -Eeuo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
project="tendo-oidc-smoke-${GITHUB_RUN_ID:-local}-$$-${RANDOM}"
export COMPOSE_PROJECT_NAME=$project POSTGRES_PASSWORD TENDO_DATABASE_PASSWORD TENDO_HOST_IP TENDO_HOST_PORT TENDO_RESTART_POLICY TENDO_DB_TIMEOUT TENDO_SHUTDOWN_TIMEOUT TENDO_PUBLIC_URL TENDO_TRUSTED_PROXY_CIDRS TENDO_SETUP_TOKEN TENDO_OIDC_HOST_PORT OIDC_SMOKE_BACKEND="$root/backend"
POSTGRES_PASSWORD=$(openssl rand -hex 32)
TENDO_DATABASE_PASSWORD=$(openssl rand -hex 32)
TENDO_SETUP_TOKEN=$(openssl rand -base64 32)
# A non-default host address (TENDO_HOST_IP opt-in): the public origin, Origin checks and
# the OIDC callback must follow TENDO_PUBLIC_URL, not the default 127.0.0.1 bind.
TENDO_HOST_IP=127.0.0.2
TENDO_HOST_PORT=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.2",0));print(s.getsockname()[1]);s.close()')
TENDO_OIDC_HOST_PORT=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()')
TENDO_PUBLIC_URL="http://${TENDO_HOST_IP}:${TENDO_HOST_PORT}"
TENDO_TRUSTED_PROXY_CIDRS=
TENDO_RESTART_POLICY=no
TENDO_DB_TIMEOUT=2
TENDO_SHUTDOWN_TIMEOUT=10
compose=(docker compose --project-name "$project" -f "$root/compose.yaml" -f "$root/deploy/compose.build.yaml" -f "$root/deploy/compose.oidc-test.yaml")
fixtures=$(mktemp)
secrets=$(mktemp)
logs=$(mktemp)
cleanup() {
  local result=$?
  trap - EXIT
  if (( result != 0 )); then
    "${compose[@]}" logs --no-color app >"$logs" 2>/dev/null || true
    redacted_logs=$(mktemp)
    python3 - "$logs" "$secrets" "$redacted_logs" <<'PY'
import pathlib,sys
text=pathlib.Path(sys.argv[1]).read_text(errors='replace')
for secret in pathlib.Path(sys.argv[2]).read_text().splitlines():
 if secret: text=text.replace(secret,'[REDACTED]')
pathlib.Path(sys.argv[3]).write_text(text)
PY
    cat "$redacted_logs" >&2
    rm -f "$redacted_logs"
  fi
  if ! "${compose[@]}" down --volumes --remove-orphans --rmi local; then
    echo 'OIDC Compose cleanup failed' >&2
    (( result != 0 )) || result=1
  fi
  rm -f "$fixtures" "$secrets" "$logs" || { echo 'OIDC smoke temporary cleanup failed' >&2; (( result != 0 )) || result=1; }
  exit "$result"
}
trap cleanup EXIT
"${compose[@]}" up -d --build --wait --wait-timeout 180 postgres oidc-provider
"${compose[@]}" up -d --build --wait --wait-timeout 180
origin=$TENDO_PUBLIC_URL
[[ "$("${compose[@]}" port app 8080)" == "${TENDO_HOST_IP}:${TENDO_HOST_PORT}" ]] || { echo 'OIDC smoke app is not published on its TENDO_HOST_IP' >&2; exit 1; }
ready=0
for _ in $(seq 1 60); do
  if curl -fsS --max-time 3 "$origin/health/ready" >/dev/null; then ready=1; break; fi
  sleep 1
done
(( ready )) || { echo 'OIDC app failed readiness' >&2; exit 1; }
# Another authority on the same published address is not the public origin.
misdirected=$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' -H "Host: localhost:${TENDO_HOST_PORT}" "$origin/api/not-a-route")
[[ "$misdirected" == 421 ]] || { printf 'Host localhost:%s on TENDO_HOST_IP expected HTTP 421, got %s\n' "$TENDO_HOST_PORT" "$misdirected" >&2; exit 1; }
OIDC_SMOKE_ORIGIN="$origin" OIDC_SMOKE_FIXTURES="$fixtures" OIDC_HOST_PORT="$TENDO_OIDC_HOST_PORT" OIDC_SMOKE_PSQL="${compose[*]} exec -T postgres psql -U postgres -d tendo -At" OIDC_SMOKE_SECRETS="$secrets" python3 - <<'PY'
import base64,http.client,json,os,subprocess,urllib.error,urllib.parse,urllib.request
origin=os.environ['OIDC_SMOKE_ORIGIN']; hostport=os.environ['OIDC_HOST_PORT']; fixtures=[]
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*args,**kwargs): return None
opener=urllib.request.build_opener(NoRedirect)
def request(method,path,body=None,headers=None,record=True):
 hs={**(headers or {})}; data=None
 if body is not None: hs['Content-Type']='application/json'; data=json.dumps(body).encode()
 r=urllib.request.Request(origin+path,data=data,headers=hs,method=method)
 try:
  with opener.open(r,timeout=12) as x: status,h,raw=x.status,x.headers,x.read()
 except urllib.error.HTTPError as e: status,h,raw=e.code,e.headers,e.read()
 media=(h.get('Content-Type') or '').split(';',1)[0].strip().lower()
 if media.startswith('image/'): result=raw
 else: result=json.loads(raw) if raw else None
 with open(os.environ['OIDC_SMOKE_SECRETS'],'a',encoding='utf-8') as sf:
  for cookie in h.get_all('Set-Cookie') or []:
   value=cookie.split(';',1)[0].split('=',1)[-1]
   if value: sf.write(value+'\n')
 if record:
  template=path.split('?',1)[0]
  if template.startswith('/api/v1/households/') and not template.startswith('/api/v1/households/{householdId}'):
   parts=template.split('/')
   template='/'.join(['','api','v1','households','{householdId}']+parts[5:])
  if template.startswith('/api/v1/users/') and template.endswith('/photo'):
   template='/api/v1/users/{userId}/photo'
  fixture={'path':template,'method':method.lower(),'status':status,'headers':{k.lower():(h.get_all(k) if k.lower()=='set-cookie' else h.get_all(k)[0]) for k in h.keys()}}
  if raw: fixture['body']=base64.b64encode(raw).decode() if media.startswith('image/') else result
  fixtures.append(fixture)
 return status,h,result,raw
def provider_get(url):
 u=urllib.parse.urlsplit(url); conn=http.client.HTTPConnection('127.0.0.1',hostport,timeout=12)
 path=(u.path or '/')+('?' + u.query if u.query else '')
 conn.request('GET',path,headers={'Host':u.netloc})
 response=conn.getresponse(); headers=response.headers; body=response.read(); conn.close()
 return response.status,headers,body
def session_cookie(headers):
 for value in headers.get_all('Set-Cookie') or []:
  first=value.split(';',1)[0]
  if first.startswith('tendo_session='): return first
 raise AssertionError(('missing session cookie',headers.get_all('Set-Cookie')))
def flow_cookie(headers):
 for value in headers.get_all('Set-Cookie') or []:
  first=value.split(';',1)[0]
  if first.startswith('tendo_oidc='): return first
 raise AssertionError(('missing flow cookie',headers.get_all('Set-Cookie')))
def start(purpose,password=None,origin_header=origin,session=None,invitation=None):
 body={'purpose':purpose}
 if password is not None: body['currentPassword']=password
 if invitation is not None: body['invitationToken']=invitation
 hs={'Origin':origin_header}
 if session: hs['Cookie']=session
 return request('POST','/api/v1/auth/oidc/start',body,hs)
def auth_start(purpose,session=None,sub=None,deny=False,password=None,invitation=None):
 status,h,b,_=start(purpose,password,session=session,invitation=invitation)
 if status!=200: return status,h,b,None,None
 flow=flow_cookie(h); authorization=urllib.parse.urlsplit(b['authorizationUrl'])
 assert authorization.scheme=='http' and authorization.netloc=='oidc.test:8089',b
 q=urllib.parse.parse_qs(authorization.query,strict_parsing=True)
 if sub: q['sub']=[sub]
 if deny: q['deny']=['1']
 code,hdr,body=provider_get('http://oidc.test:8089/authorize?'+urllib.parse.urlencode(q,doseq=True))
 assert code==302,('provider authorize',code,body)
 callback=hdr.get('Location'); parsed=urllib.parse.urlsplit(callback)
 assert parsed.scheme=='http' and parsed.netloc==urllib.parse.urlsplit(origin).netloc,callback
 cb_headers={'Cookie':flow+('; '+session if session else '')}
 with open(os.environ['OIDC_SMOKE_SECRETS'],'a',encoding='utf-8') as sf:
  sf.write(flow.split('=',1)[1]+'\n')
  if session: sf.write(session.split('=',1)[1]+'\n')
  sf.write(q['state'][0]+'\n')
 cb_status,cbh,cbb,raw=request('GET',parsed.path+'?'+parsed.query,headers=cb_headers)
 with open(os.environ['OIDC_SMOKE_SECRETS'],'a',encoding='utf-8') as sf: sf.write(urllib.parse.parse_qs(parsed.query).get('code',[''])[0]+'\n')
 return cb_status,cbh,cbb,(parsed.path+'?'+parsed.query),flow

status,h,b,_=request('PUT','/api/v1/auth/setup',{'login':'oidc_owner','password':'correct horse battery','householdName':'OIDC Smoke','timezone':'UTC'},{'Origin':origin,'X-Tendo-Setup-Token':os.environ['TENDO_SETUP_TOKEN']})
assert status==201,('setup',status,b)
status,h,b,_=request('POST','/api/v1/session',{'login':'oidc_owner','password':'correct horse battery'},{'Origin':origin})
assert status==201,('local login',status,b)
old_session=session_cookie(h)
status,h,b,_=request('GET','/api/v1/auth/oidc')
assert status==200 and b=={'enabled':True,'displayName':'OIDC Smoke Provider'},('status',status,b)
status,h,b,_=request('GET','/api/v1/auth/oidc',headers={'Origin':'http://foreign.invalid'});assert status==403,('status foreign Origin',status,b)
status,h,b,_=request('GET','/api/v1/auth/oidc/identity',headers={'Cookie':'tendo_session=invalid'});assert status==401 and b['code']=='unauthenticated',('identity invalid session',status,b)
status,h,b,_=request('POST','/api/v1/auth/oidc/start',{'purpose':'invalid'},{'Origin':origin});assert status==422 and b['status']==422,('invalid start purpose',status,b)
status,h,b,_=request('GET','/api/v1/auth/oidc/identity',headers={'Cookie':old_session})
assert status==200 and b=={'linked':False},('identity before link',status,b)
status,h,b,_=start('link','wrong password')
assert status==401 and b['code']=='invalid_credentials',('bad link password',status,b)
status,h,b,_,_=auth_start('link',old_session,sub='owner-subject',password='correct horse battery')
assert status == 303 and h['Location'] == '/account#oidc=connected'
assert not b and h['Cache-Control'] == 'no-store'
assert h['Referrer-Policy'] == 'no-referrer', ('link callback', status, dict(h), b)
flow_clears=[x for x in h.get_all('Set-Cookie') if x.startswith('tendo_oidc=')]
assert len(flow_clears)==1 and 'Max-Age=0' in flow_clears[0],flow_clears
new_session=session_cookie(h)
status,_,b,_=request('GET','/api/v1/session',headers={'Cookie':old_session}); assert status==401,('old session should be revoked',status,b)
status,_,b,_=request('GET','/api/v1/session',headers={'Cookie':new_session}); assert status==200 and b['login']=='oidc_owner',('new link session',status,b)
status,_,b,_=request('GET','/api/v1/auth/oidc/identity',headers={'Cookie':new_session}); assert status==200 and b=={'linked':True},('identity linked',status,b)
status,logout_h,logout_b,_=request('DELETE','/api/v1/session',headers={'Origin':origin,'Cookie':new_session})
assert status==204 and logout_h.get('Cache-Control')=='no-store' and not logout_b,('logout',status,dict(logout_h),logout_b)
status,h,b,login_callback,login_flow=auth_start('login',sub='owner-subject')
assert status==303 and h['Location']=='/',('oidc login callback',status,h.get('Location'))
login_session=session_cookie(h)
status,_,session,_=request(
 'GET','/api/v1/session',headers={'Cookie':login_session})
assert status==200 and session['login']=='oidc_owner',('oidc login session',status,session)
assert isinstance(session.get('photoVersion'),str) and len(session['photoVersion'])==32,('photoVersion missing from OIDC session',session)
household=session['defaultHouseholdId']
# The photo is served by the server from the provider picture URL; the response
# body is the image itself, and a request without a session is refused.
status,h,photo,_=request('GET','/api/v1/users/'+session['userId']+'/photo?v='+session['photoVersion'],headers={'Cookie':login_session})
assert status==200 and h.get('Content-Type')=='image/png' and h.get('X-Content-Type-Options')=='nosniff',('photo',status,dict(h))
assert photo.startswith(b'\x89PNG\r\n\x1a\n'),('photo is not the provider PNG',photo[:16])
assert h.get('Cache-Control')=='private, max-age=86400',('photo cache policy',h.get('Cache-Control'))
status,h,b,_=request('GET','/api/v1/users/'+session['userId']+'/photo')
assert status==401,('photo without session',status,b)
status,_,hb,_=request(
 'GET','/api/v1/households/'+household,headers={'Cookie':login_session})
assert status==200 and hb['name']=='OIDC Smoke',('OIDC household read',status,hb)
status,h,b,_=request('GET',login_callback,headers={'Cookie':login_flow})
assert status==303 and h['Location']=='/login#oidcError=invalid_flow' and not b

def dbcounts():
 command=os.environ['OIDC_SMOKE_PSQL'].split()+['-c',"SELECT (SELECT count(*) FROM user_accounts)||'|'||(SELECT count(*) FROM household_memberships)||'|'||(SELECT count(*) FROM user_sessions)"]
 return subprocess.check_output(command,text=True).strip().splitlines()[-1]
def counts():
 command=os.environ['OIDC_SMOKE_PSQL'].split()+['-c',"SELECT (SELECT count(*) FROM user_accounts)||'|'||(SELECT count(*) FROM household_memberships)||'|'||(SELECT count(*) FROM user_sessions)"]
 return tuple(int(x) for x in subprocess.check_output(command,text=True).strip().splitlines()[-1].split('|'))
def cookie(headers,name):
 for value in headers.get_all('Set-Cookie') or []:
  first=value.split(';',1)[0]
  if first.startswith(name+'=') and first.split('=',1)[1]: return first
 raise AssertionError(('missing cookie',name,headers.get_all('Set-Cookie')))
def cleared(headers,name):
 return any(value.startswith(name+'=') and 'Max-Age=0' in value for value in headers.get_all('Set-Cookie') or [])
# A second local account (created through an invitation) proves row 7 binding
# without colliding with the owner's later link-purpose identity.
status,h,b,_=request('POST','/api/v1/households/'+household+'/invitations',{}, {'Origin':origin,'Idempotency-Key':'oidc-smoke-second-account','Cookie':login_session})
assert status==201 and b['token'],('second account invitation',status,b)
second_token=b['token']
status,h,b,_=request('POST','/api/v1/auth/invitations/accept',{'token':second_token,'login':'oidc_second','password':'correct horse battery'},{'Origin':origin})
assert status==201,('second account accept',status,b)

before_counts=counts()
status,h,b,_,_=auth_start('login',sub='unknown-subject')
assert status==303 and h['Location']=='/login#oidc=continue',('unknown identity',status,h.get('Location'))
assert cleared(h,'tendo_oidc'),('flow cookie not cleared',h.get_all('Set-Cookie'))
pending=cookie(h,'tendo_oidc_pending')
status,_,pb,_=request('GET','/api/v1/auth/oidc/pending',headers={'Cookie':pending})
assert status==200 and pb['emailVerified'] is False and pb['invitation'] is False,pb
status,_,nb,_=request('GET','/api/v1/auth/oidc/pending'); assert status==404 and nb['code']=='pending_not_found',('absent pending',status,nb)
assert counts()==before_counts,('unknown identity changed admission tables',before_counts,counts())
status,h,b,_=request('DELETE','/api/v1/auth/oidc/pending',headers={'Origin':origin,'Cookie':pending})
assert status==204 and cleared(h,'tendo_oidc_pending'),('cancel pending',status,h.get_all('Set-Cookie'))
status,_,b,_=request('GET','/api/v1/auth/oidc/pending',headers={'Cookie':pending}); assert status==404 and b['code']=='pending_not_found'
status,h,b,_,_=auth_start('login',sub='unknown-subject')
pending=cookie(h,'tendo_oidc_pending')
status,h,b,_=request('POST','/api/v1/auth/oidc/pending/account',{}, {'Origin':origin,'Cookie':pending})
assert status==201 and b['invitation']=='none' and b['session']['login'].startswith('member-'),('pending account',status,b)
jit_session=session_cookie(h)
assert cleared(h,'tendo_oidc_pending'),h.get_all('Set-Cookie')
status,_,user,_=request('GET','/api/v1/session',headers={'Cookie':jit_session})
assert status==200 and 'defaultHouseholdId' not in user,('jit account unexpectedly has a household',user)
jit_counts=counts(); assert jit_counts==(before_counts[0]+1,before_counts[1],before_counts[2]+1),('jit admission count',before_counts,jit_counts)
status,h,b,_=request('POST','/api/v1/auth/oidc/account/discard',{}, {'Origin':origin,'Cookie':jit_session})
assert status==200 and b['invitation'] is False,('discard',status,b)
pending=cookie(h,'tendo_oidc_pending')
assert cleared(h,'tendo_session'),h.get_all('Set-Cookie')
assert counts()==before_counts,('discard left rows',before_counts,counts())
status,h,b,_=request('POST','/api/v1/auth/oidc/pending/link',{'login':'oidc_second','password':'correct horse battery'},{'Origin':origin,'Cookie':pending})
assert status==201 and b['emailSaved'] is False and b['session']['login']=='oidc_second',('pending link',status,b)
assert cleared(h,'tendo_oidc_pending'),h.get_all('Set-Cookie')
linked_session=session_cookie(h)
status,_,session,_=request('GET','/api/v1/session',headers={'Cookie':linked_session}); assert status==200 and session['login']=='oidc_second'
linked_counts=counts(); assert linked_counts==(before_counts[0],before_counts[1],before_counts[2]+1),('link admission count',before_counts,linked_counts)

# Invitation carry-over: the token is stored server-side across the provider
# round trip and accepted in the JIT account transaction.
status,h,b,_=request('POST','/api/v1/households/'+household+'/invitations',{}, {'Origin':origin,'Idempotency-Key':'oidc-smoke-invite-carry','Cookie':login_session})
assert status==201 and b['token'],('invite carry invitation',status,b)
invite_token=b['token']
status,h,b,_,_=auth_start('login',sub='invite-subject',invitation=invite_token)
assert status==303 and h['Location']=='/login#oidc=continue',('invite carry callback',status,h.get('Location'))
invite_pending=cookie(h,'tendo_oidc_pending')
status,h,b,_=request('POST','/api/v1/auth/oidc/pending/account',{}, {'Origin':origin,'Cookie':invite_pending})
assert status==201 and b['invitation']=='accepted',('invite carry account',status,b)
assert b['session']['defaultHouseholdId']==household,('invited account household',b)
invite_session=session_cookie(h)
status,_,households,_=request('GET','/api/v1/households/'+household,headers={'Cookie':invite_session})
assert status==200 and households['name']=='OIDC Smoke',('invited membership',status,households)
status,h,b,_,_=auth_start('login',deny=True); assert status==303 and h['Location']=='/login#oidcError=cancelled' and not b,('provider denied',status,h.get('Location'))
status,h,b,_=start('login',origin_header='http://foreign.invalid'); assert status==403,('foreign Origin',status,b)
status,h,b,_=request(
 'GET','/api/v1/auth/oidc/callback',headers={'Origin':'http://foreign.invalid'})
assert status==403,('callback foreign Origin',status,b)
for method,path,body in [('DELETE','/api/v1/auth/oidc/pending',None),
 ('POST','/api/v1/auth/oidc/pending/account',{}),
 ('POST','/api/v1/auth/oidc/pending/link',{'login':'oidc_owner','password':'correct horse battery'})]:
 status,h,b,_=request(method,path,body,{'Origin':'http://foreign.invalid'})
 assert status==403,('pending foreign Origin',method,path,status,b)
status,h,b,_=request('POST','/api/v1/auth/oidc/account/discard',{},{'Origin':origin})
assert status==401,('discard without session',status,b)
for fixture in fixtures:
 if fixture['status']==303:
  assert fixture['headers'].get('cache-control') == 'no-store' \
   and fixture['headers'].get('referrer-policy') == 'no-referrer', fixture
  assert 'body' not in fixture, fixture
with open(os.environ['OIDC_SMOKE_FIXTURES'],'w',encoding='utf-8') as f: json.dump(fixtures,f)
PY
API_REQUIRE_OPERATION_COVERAGE=1 \
  API_OPERATION_COVERAGE_SCOPE=completeOidcCallback,startOidc,\
getOidcStatus,getOidcIdentity,getOidcPending,cancelOidcPending,\
createOidcPendingAccount,confirmOidcPendingLink,discardOidcAccount,getUserPhoto \
  node "$root/api/check-health.mjs" "$fixtures"
# shellcheck source=scripts/smoke-log-search.sh
source "$root/scripts/smoke-log-search.sh"
log_search_self_check
"${compose[@]}" logs --no-color app >"$logs"
while IFS= read -r secret; do
  [[ -z "$secret" ]] && continue
  if log_contains "$secret" "$logs"; then echo 'OIDC code, state, or cookie value appeared in app logs' >&2; exit 1; fi
done <"$secrets"
if log_matches 'code=' "$logs"; then echo 'OIDC callback query marker found in app logs' >&2; exit 1; fi
printf 'OIDC API, PostgreSQL, provider, replay, denial, and log-privacy smoke passed.\n'
