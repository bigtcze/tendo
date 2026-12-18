#!/usr/bin/env bash
# Prove the two-service Compose stack initializes the database from the app container:
# fresh start, no-op restart, concurrent starts, and every startup failure is fail-closed
# and recoverable without losing data.
set -Eeuo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
project="tendo-compose-startup-smoke-${GITHUB_RUN_ID:-local}-$$-${RANDOM}"
export COMPOSE_PROJECT_NAME=$project POSTGRES_PASSWORD TENDO_DATABASE_PASSWORD
export TENDO_HOST_PORT TENDO_RESTART_POLICY TENDO_DB_TIMEOUT TENDO_SHUTDOWN_TIMEOUT
export TENDO_PUBLIC_URL TENDO_TRUSTED_PROXY_CIDRS TENDO_SETUP_TOKEN
export TENDO_OIDC_ISSUER TENDO_OIDC_CLIENT_ID TENDO_OIDC_CLIENT_SECRET
export TENDO_OIDC_CLIENT_SECRET_FILE TENDO_OIDC_DISPLAY_NAME
# The default host address is under test, so an inherited value must not mask it.
unset TENDO_HOST_IP
POSTGRES_PASSWORD=$(openssl rand -hex 32)
TENDO_DATABASE_PASSWORD=$(openssl rand -hex 32)
TENDO_SETUP_TOKEN=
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
# --env-file /dev/null: a developer's $root/.env must not mask the unset-TENDO_HOST_IP default.
compose=(docker compose --env-file /dev/null --project-name "$project" -f "$root/compose.yaml" -f "$root/deploy/compose.build.yaml")
admin_url="postgres://postgres:${POSTGRES_PASSWORD}@postgres:5432/tendo?sslmode=disable"
origin=$TENDO_PUBLIC_URL
temp_dir=$(mktemp -d "${TMPDIR:-/tmp}/tendo-compose-startup-smoke.XXXXXX")
chmod 700 "$temp_dir"
cleanup() {
  local result=$? name
  trap - EXIT
  if (( result != 0 )); then
    if ! "${compose[@]}" logs --no-color >"$temp_dir/logs" 2>&1; then
      printf 'Could not collect Compose logs for failed project %s\n' "$project" >&2
    else
      python3 - "$temp_dir/logs" <<'REDACT'
import os, re, sys
text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
for name in ("POSTGRES_PASSWORD", "TENDO_DATABASE_PASSWORD"):
    if os.environ.get(name):
        text = text.replace(os.environ[name], "[REDACTED]")
# Passwords replaced by the rotation check below stay redacted in failure logs.
for old in os.environ.get("TENDO_REDACT_PREVIOUS", "").splitlines():
    if old:
        text = text.replace(old, "[REDACTED]")
text = re.sub(r"(?i)(POSTGRES_PASSWORD|TENDO_DATABASE_PASSWORD)(=|%3[dD])[^\s&]+", r"\1\2[REDACTED]", text)
print(text, end="", file=sys.stderr)
REDACT
    fi
  fi
  if ! "${compose[@]}" down --volumes --remove-orphans --rmi local; then
    printf 'Compose cleanup failed for project %s\n' "$project" >&2
    (( result != 0 )) || result=1
  fi
  # `compose run` one-off containers are not always removed by `down`.
  mapfile -t leftovers < <(docker ps -aq --filter "label=com.docker.compose.project=$project")
  if (( ${#leftovers[@]} )); then
    if ! docker rm -f "${leftovers[@]}" >/dev/null; then
      printf 'Could not remove leftover containers for project %s\n' "$project" >&2
      (( result != 0 )) || result=1
    fi
  fi
  if ! rm -rf -- "$temp_dir"; then
    printf 'Could not remove private smoke directory\n' >&2
    (( result != 0 )) || result=1
  fi
  exit "$result"
}
trap cleanup EXIT

compose_config() {
  "${compose[@]}" config --format json | python3 -c 'import json,sys; c=json.load(sys.stdin); assert set(c["services"])=={"postgres","app"}, sorted(c["services"]); assert "configs" not in c, sorted(c); assert "migrate" not in c["services"]'
}
compose_config

# The app's published host address: 127.0.0.1 unless TENDO_HOST_IP opts in to another
# address. An installation whose .env predates TENDO_HOST_IP (unset) or leaves it empty
# must stay local-only; PostgreSQL never publishes a port.
published_bind() {
  "${compose[@]}" config --format json | python3 -c 'import json,sys; c=json.load(sys.stdin); assert "ports" not in c["services"]["postgres"], c["services"]["postgres"]["ports"]; p=c["services"]["app"]["ports"]; assert len(p)==1, p; print(p[0]["host_ip"]+"|"+str(p[0]["published"])+"|"+str(p[0]["target"]))'
}
[[ "$(published_bind)" == "127.0.0.1|${TENDO_HOST_PORT}|8080" ]] || { printf 'Unset TENDO_HOST_IP publishes %s, expected 127.0.0.1\n' "$(published_bind)" >&2; exit 1; }
for host_ip in '' 127.0.0.1 0.0.0.0 192.0.2.10; do
  expected=${host_ip:-127.0.0.1}
  actual=$(TENDO_HOST_IP=$host_ip published_bind)
  [[ "$actual" == "${expected}|${TENDO_HOST_PORT}|8080" ]] || { printf 'TENDO_HOST_IP=%q publishes %s, expected %s\n' "$host_ip" "$actual" "$expected" >&2; exit 1; }
done
printf 'Compose host address: local-only by default, explicit TENDO_HOST_IP opt-in honoured.\n'

# TENDO_SECRETS_DIR without the overlay: nothing is mounted, so the app must name the missing *_FILE
# path (not a password conflict), and postgres must not require a file it cannot read.
env -u POSTGRES_PASSWORD -u TENDO_DATABASE_PASSWORD TENDO_SECRETS_DIR=$temp_dir/no-overlay-secrets "${compose[@]}" config --format json | python3 -c '
import json, sys
from urllib.parse import urlsplit
c = json.load(sys.stdin)
app = c["services"]["app"]["environment"]
pg = c["services"]["postgres"]["environment"]
assert urlsplit(app["DATABASE_URL"]).password is None, "DATABASE_URL carries an inline password"
assert urlsplit(app["TENDO_DATABASE_ADMIN_URL"]).password is None, "TENDO_DATABASE_ADMIN_URL carries an inline password"
assert app["TENDO_DATABASE_PASSWORD_FILE"] == "/run/secrets/tendo_database_password", app["TENDO_DATABASE_PASSWORD_FILE"]
assert "POSTGRES_PASSWORD_FILE" not in pg, "postgres would require a file that is not mounted"
' || { printf 'Missing overlay: base config does not name the unmounted *_FILE path\n' >&2; exit 1; }
printf 'Secret-file paths without the overlay: passwordless URL and *_FILE path, postgres starts inline.\n'

# Secret-file overlay (deploy/compose.secrets.yaml): still two services, no root configs, and the
# app environment carries no inline password or setup code: the URLs are passwordless and point at files.
secrets_dir=$temp_dir/secrets
mkdir -m 700 "$secrets_dir"
printf '%s' "$POSTGRES_PASSWORD" >"$secrets_dir/postgres_password"
printf '%s' "$TENDO_DATABASE_PASSWORD" >"$secrets_dir/tendo_database_password"
: >"$secrets_dir/setup_token"
chmod 444 "$secrets_dir/postgres_password" "$secrets_dir/tendo_database_password" "$secrets_dir/setup_token"
secret_compose=(docker compose --env-file /dev/null --project-name "$project" -f "$root/compose.yaml" -f "$root/deploy/compose.build.yaml" -f "$root/deploy/compose.secrets.yaml")
# Inline values are cleared, as in a migrated file-mode .env; a leftover value is refused at startup below.
POSTGRES_PASSWORD='' TENDO_DATABASE_PASSWORD='' TENDO_SECRETS_DIR=$secrets_dir "${secret_compose[@]}" config --format json | python3 -c '
import json, sys
c = json.load(sys.stdin)
assert set(c["services"]) == {"postgres", "app"}, sorted(c["services"])
assert "configs" not in c, sorted(c)
app = c["services"]["app"]["environment"]
for name in ("DATABASE_URL", "TENDO_DATABASE_ADMIN_URL"):
    assert "@" in app[name] and ":" not in app[name].split("//", 1)[1].split("@", 1)[0], name
assert app["TENDO_DATABASE_PASSWORD_FILE"] == "/run/secrets/tendo_database_password", app
assert app["TENDO_DATABASE_ADMIN_PASSWORD_FILE"] == "/run/secrets/postgres_password", app
assert app["TENDO_SETUP_TOKEN_FILE"] == "/run/secrets/setup_token", app
assert c["services"]["postgres"]["environment"]["POSTGRES_PASSWORD_FILE"] == "/run/secrets/postgres_password"
assert c["services"]["postgres"]["environment"]["POSTGRES_PASSWORD"] == "", "inline POSTGRES_PASSWORD must be empty in file mode"
for secret in sys.argv[1:]:
    assert secret not in json.dumps(c), "a credential value appears in the resolved Compose model"
' "$POSTGRES_PASSWORD" "$TENDO_DATABASE_PASSWORD" || { printf 'Secret-file overlay config check failed\n' >&2; exit 1; }
printf 'Secret-file overlay: two services, passwordless URLs and file paths, no inline credential values.\n'

psql_at() {
  "${compose[@]}" exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d tendo -At -c "$1"
}
wait_ready() {
  local _ deadline=$((SECONDS + 180))
  while (( SECONDS < deadline )); do
    if curl -fsS --max-time 3 "$origin/health/ready" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  printf 'App did not become ready: %s/health/ready\n' "$origin" >&2
  return 1
}
app_health() {
  local container
  container=$("${compose[@]}" ps -q app)
  [[ -n "$container" ]] || { printf 'No app container\n' >&2; return 1; }
  docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$container"
}
row_counts() {
  psql_at "SELECT (SELECT count(*) FROM installation_state)||'|'||(SELECT count(*) FROM user_accounts)||'|'||(SELECT count(*) FROM households)||'|'||(SELECT count(*) FROM subjects)||'|'||(SELECT count(*) FROM items)||'|'||(SELECT count(*) FROM item_completions)||'|'||(SELECT count(*) FROM tendo_schema_migrations)"
}
ledger() {
  psql_at "SELECT COALESCE(max(version),0)::text||':'||COALESCE(bool_or(dirty),false)::text FROM tendo_schema_migrations"
}
expect_failure() {
  local label=$1 expected=$2 log status
  shift 2
  log="$temp_dir/failure-$label.log"
  set +e
  "${compose[@]}" run -T --rm --no-deps "$@" app >"$log" 2>&1
  status=$?
  set -e
  (( status != 0 )) || { printf '%s startup unexpectedly exited 0\n' "$label" >&2; cat "$log" >&2; exit 1; }
  grep -Fq -- "$expected" "$log" || {
    printf '%s startup log is missing %s\n' "$label" "$expected" >&2
    cat "$log" >&2
    exit 1
  }
  printf 'Failure case %s refused startup as expected.\n' "$label"
}
wait_app_healthy() {
  # HTTP readiness can precede the first Docker healthcheck after a restart.
  local deadline=$((SECONDS + 180))
  while (( SECONDS < deadline )); do
    [[ "$(app_health)" == healthy ]] && return 0
    sleep 1
  done
  printf 'App container did not report healthy: %s\n' "$(app_health)" >&2
  return 1
}
restart_and_wait() {
  "${compose[@]}" restart app >/dev/null
  wait_ready
  wait_app_healthy
}
wait_oneoff_healthy() {
  local name=$1 deadline=$((SECONDS + 180)) state health
  while (( SECONDS < deadline )); do
    state=$(docker inspect --format '{{.State.Status}}' "$name" 2>/dev/null || true)
    health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$name" 2>/dev/null || true)
    [[ "$health" == healthy ]] && return 0
    if [[ "$state" == exited || "$state" == dead ]]; then
      printf 'One-off app %s exited before becoming healthy\n' "$name" >&2
      docker logs "$name" 2>&1 >&2 || true
      return 1
    fi
    sleep 1
  done
  printf 'One-off app %s did not become healthy\n' "$name" >&2
  docker logs "$name" 2>&1 >&2 || true
  return 1
}

migration_files=$(find "$root/backend/internal/platform/database" -maxdepth 1 -type f -regextype posix-extended -regex '.*/[0-9]+_.*[.]sql' -printf '%f\n')
migration_count=$(printf '%s\n' "$migration_files" | grep -c .)
(( migration_count > 0 )) || { printf 'No embedded migrations found\n' >&2; exit 1; }
# The ledger records each file's numeric prefix, so the newest version is the highest prefix.
migration_latest=$(printf '%s\n' "$migration_files" | sed -E 's/^0*([0-9]+)_.*/\1/' | sort -n | tail -n 1)

# Fresh empty volume: the single app container provisions role and schema, then serves.
"${compose[@]}" up -d --build --wait --wait-timeout 240
wait_ready
[[ "$(app_health)" == healthy ]] || { printf 'Fresh app container is not healthy\n' >&2; exit 1; }
live_bind=$("${compose[@]}" port app 8080)
[[ "$live_bind" == "127.0.0.1:${TENDO_HOST_PORT}" ]] || { printf 'Running app is published on %s, expected 127.0.0.1:%s only\n' "$live_bind" "$TENDO_HOST_PORT" >&2; exit 1; }
[[ "$(ledger)" == "${migration_latest}:false" ]] || { printf 'Fresh ledger is %s, expected %s:false\n' "$(ledger)" "$migration_latest" >&2; exit 1; }
role_flags=$(psql_at "SELECT rolsuper||'|'||rolcreatedb||'|'||rolcreaterole||'|'||rolbypassrls||'|'||rolreplication||'|'||rolinherit FROM pg_roles WHERE rolname='tendo'")
[[ "$role_flags" == 'false|false|false|false|false|false' ]] || { printf 'Role tendo flags are %s\n' "$role_flags" >&2; exit 1; }
[[ "$(psql_at "SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname='tendo'")" == 0 ]] \
  || { printf 'Role tendo has role memberships\n' >&2; exit 1; }
# The serving app keeps no administrator connection open. The app connects over the Compose network, so
# any lingering admin pool has a client_addr. The postgres healthcheck probe never authenticates (no user
# session), and this psql session uses the local socket (client_addr NULL) and is also excluded by pid.
admin_sessions=$(psql_at "SELECT count(*) FROM pg_stat_activity WHERE backend_type='client backend' AND usename=current_user AND client_addr IS NOT NULL AND pid<>pg_backend_pid()")
[[ "$admin_sessions" == 0 ]] || { printf 'Serving app still holds %s administrator connection(s)\n' "$admin_sessions" >&2; exit 1; }
[[ "$(psql_at "SELECT count(*) FROM pg_stat_activity WHERE backend_type='client backend' AND usename='tendo'")" -ge 1 ]] \
  || { printf 'Serving app has no restricted runtime connection\n' >&2; exit 1; }
# Mark data inside the database so recovery checks below prove it survives.
psql_at "UPDATE installation_state SET setup_required=false" >/dev/null
counts_before=$(row_counts)
ledger_before=$(ledger)

# A restart runs the same idempotent bootstrap: no duplicate ledger rows, no data change.
restart_and_wait
[[ "$(app_health)" == healthy ]] || { printf 'Restarted app container is not healthy\n' >&2; exit 1; }
[[ "$(ledger)" == "$ledger_before" ]] || { printf 'Restart changed the ledger: %s -> %s\n' "$ledger_before" "$(ledger)" >&2; exit 1; }
[[ "$(row_counts)" == "$counts_before" ]] || { printf 'Restart changed row counts\n' >&2; exit 1; }
[[ "$(psql_at "SELECT setup_required FROM installation_state")" == f ]] || { printf 'Restart lost database data\n' >&2; exit 1; }
printf 'Fresh start, role flags and no-op restart passed.\n'

# Documented inline rotation (docs/admin/configuration.md "Rotate database passwords") of both roles on
# the existing volume: stop the app, \password inside PostgreSQL, new .env values, start. The data marker,
# counts and ledger must survive, and only the new passwords may authenticate.
old_postgres=$POSTGRES_PASSWORD old_tendo=$TENDO_DATABASE_PASSWORD
new_postgres=$(openssl rand -hex 32) new_tendo=$(openssl rand -hex 32)
TENDO_REDACT_PREVIOUS=$(printf '%s\n%s' "$old_postgres" "$old_tendo")
export TENDO_REDACT_PREVIOUS
"${compose[@]}" stop app >/dev/null
printf '%s\n%s\n' "$new_tendo" "$new_tendo" | "${compose[@]}" exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d tendo -c '\password tendo' >/dev/null
printf '%s\n%s\n' "$new_postgres" "$new_postgres" | "${compose[@]}" exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d tendo -c '\password postgres' >/dev/null
POSTGRES_PASSWORD=$new_postgres TENDO_DATABASE_PASSWORD=$new_tendo
export POSTGRES_PASSWORD TENDO_DATABASE_PASSWORD
"${compose[@]}" up -d --wait --wait-timeout 180 >/dev/null
wait_ready
wait_app_healthy
[[ "$(ledger)" == "$ledger_before" && "$(row_counts)" == "$counts_before" ]] || { printf 'Inline rotation changed the ledger or row counts\n' >&2; exit 1; }
[[ "$(psql_at "SELECT setup_required FROM installation_state")" == f ]] || { printf 'Inline rotation lost the data marker\n' >&2; exit 1; }
# Both roles authenticate with the new passwords over TCP; the old ones are refused.
# The password is forwarded by name (exec -e PGPASSWORD) from this process's environment, not put on argv.
rotated_login() { PGPASSWORD=$2 "${compose[@]}" exec -T -e PGPASSWORD postgres psql -X -h postgres -U "$1" -d tendo -At -c 'SELECT current_user' 2>/dev/null; }
[[ "$(rotated_login tendo "$new_tendo")" == tendo ]] || { printf 'Restricted role does not authenticate with the rotated password\n' >&2; exit 1; }
[[ "$(rotated_login postgres "$new_postgres")" == postgres ]] || { printf 'Superuser does not authenticate with the rotated password\n' >&2; exit 1; }
if rotated_login tendo "$old_tendo" >/dev/null; then printf 'Restricted role still accepts the old password\n' >&2; exit 1; fi
if rotated_login postgres "$old_postgres" >/dev/null; then printf 'Superuser still accepts the old password\n' >&2; exit 1; fi
printf 'Inline rotation of both database passwords kept the data; new passwords authenticate, old ones are refused.\n'
admin_url="postgres://postgres:${POSTGRES_PASSWORD}@postgres:5432/tendo?sslmode=disable"

# Wrong administrator password: the privileged connection fails before serving.
wrong_admin="postgres://postgres:$(openssl rand -hex 32)@postgres:5432/tendo?sslmode=disable"
expect_failure wrong-admin 'database administrator connection failed' -e "TENDO_DATABASE_ADMIN_URL=$wrong_admin"
wrong_secret=${wrong_admin#postgres://postgres:}
wrong_secret=${wrong_secret%%@*}
if grep -Fq -- "$wrong_secret" "$temp_dir/failure-wrong-admin.log"; then
  printf 'Wrong administrator password appeared in startup logs\n' >&2
  exit 1
fi

# Unavailable administrator database: refuse before serving, then recover once PostgreSQL is back.
"${compose[@]}" stop postgres >/dev/null
expect_failure admin-unavailable 'database administrator connection failed'
"${compose[@]}" up -d --wait --wait-timeout 120 postgres >/dev/null
restart_and_wait
[[ "$(ledger)" == "$ledger_before" && "$(row_counts)" == "$counts_before" ]] || { printf 'Database outage recovery lost data\n' >&2; exit 1; }
printf 'Unavailable administrator database refusal and recovery passed.\n'

# A runtime password that no longer matches the stored role is refused, never rewritten.
wrong_runtime="postgres://tendo:$(openssl rand -hex 32)@postgres:5432/tendo?sslmode=disable"
expect_failure wrong-runtime-password 'database serving connection failed' -e "DATABASE_URL=$wrong_runtime"
wrong_secret=${wrong_runtime#postgres://tendo:}
wrong_secret=${wrong_secret%%@*}
if grep -Fq -- "$wrong_secret" "$temp_dir/failure-wrong-runtime-password.log"; then
  printf 'Wrong runtime password appeared in startup logs\n' >&2
  exit 1
fi
restart_and_wait

# Dirty migration: refuse, never repair automatically, then recover after an operator fix.
psql_at "UPDATE tendo_schema_migrations SET dirty=true WHERE version=(SELECT max(version) FROM tendo_schema_migrations)" >/dev/null
expect_failure dirty 'dirty migration'
psql_at "UPDATE tendo_schema_migrations SET dirty=false WHERE version=(SELECT max(version) FROM tendo_schema_migrations)" >/dev/null
restart_and_wait
[[ "$(ledger)" == "$ledger_before" && "$(row_counts)" == "$counts_before" ]] || { printf 'Dirty recovery lost data\n' >&2; exit 1; }
printf 'Dirty schema refusal and recovery passed.\n'

# Newer schema: refuse until the extra ledger row is removed.
newer=$(( ${ledger_before%%:*} + 1 ))
psql_at "INSERT INTO tendo_schema_migrations(version,dirty) VALUES($newer,false)" >/dev/null
expect_failure newer 'database schema is newer than this application'
psql_at "DELETE FROM tendo_schema_migrations WHERE version=$newer" >/dev/null
restart_and_wait
[[ "$(ledger)" == "$ledger_before" ]] || { printf 'Newer-schema recovery did not restore the ledger\n' >&2; exit 1; }
printf 'Newer schema refusal and recovery passed.\n'

# An existing role with elevated attributes is refused, not repaired.
psql_at "ALTER ROLE tendo CREATEROLE" >/dev/null
expect_failure elevated-role 'database runtime role tendo has elevated privileges or role memberships'
psql_at "ALTER ROLE tendo NOCREATEROLE" >/dev/null
restart_and_wait
printf 'Elevated existing role refusal and recovery passed.\n'

# An existing role with any membership is refused (NOINHERIT alone still allows SET ROLE).
psql_at "GRANT pg_write_all_data TO tendo" >/dev/null
expect_failure role-membership 'database runtime role tendo has elevated privileges or role memberships'
psql_at "REVOKE pg_write_all_data FROM tendo" >/dev/null
restart_and_wait
printf 'Existing role membership refusal and recovery passed.\n'

# Serving as the administrator is refused: with both URLs naming the same user configuration
# validation rejects it, and without the admin URL the serving-role check refuses the superuser.
expect_failure admin-same-user 'TENDO_DATABASE_ADMIN_URL must use a different user than DATABASE_URL' -e "DATABASE_URL=$admin_url"
expect_failure admin-serving-role 'database serving role has elevated privileges or role memberships' -e "DATABASE_URL=$admin_url" -e TENDO_DATABASE_ADMIN_URL=

# A missing TENDO_DATABASE_PASSWORD on the existing volume is refused by the app, naming the variable and never the value.
# Compose interpolates DATABASE_URL from the calling environment, so the empty value is set for this one run only.
saved_runtime_password=$TENDO_DATABASE_PASSWORD
TENDO_DATABASE_PASSWORD=
expect_failure missing-runtime-password 'DATABASE_URL has no password: set TENDO_DATABASE_PASSWORD'
TENDO_DATABASE_PASSWORD=$saved_runtime_password
if grep -Fq -- "$saved_runtime_password" "$temp_dir/failure-missing-runtime-password.log"; then
  printf 'Runtime password appeared in the missing-password refusal log\n' >&2
  exit 1
fi
[[ "$(psql_at "SELECT setup_required FROM installation_state")" == f ]] || { printf 'Failure cases lost database data\n' >&2; exit 1; }

# Secret-file mode with a leftover inline value is refused, and the value never reaches the logs.
# expect_failure runs the one-off app through the Compose project; the overlay is selected for it alone.
secret_leftover=$(openssl rand -hex 32)
TENDO_REDACT_PREVIOUS=$TENDO_REDACT_PREVIOUS$'\n'$secret_leftover
export TENDO_REDACT_PREVIOUS
expect_secret_failure() {
  local label=$1 expected=$2
  shift 2
  set +e
  # Inline values are cleared, as in a migrated file-mode .env, so only the leftover value under test conflicts.
  POSTGRES_PASSWORD='' TENDO_DATABASE_PASSWORD='' TENDO_SECRETS_DIR=$secrets_dir "${secret_compose[@]}" run -T --rm --no-deps "$@" app >"$temp_dir/failure-$label.log" 2>&1
  local status=$?
  set -e
  (( status != 0 )) || { printf '%s startup unexpectedly exited 0\n' "$label" >&2; exit 1; }
  grep -Fq -- "$expected" "$temp_dir/failure-$label.log" || { printf '%s startup log is missing %s\n' "$label" "$expected" >&2; cat "$temp_dir/failure-$label.log" >&2; exit 1; }
  if grep -Fq -- "$secret_leftover" "$temp_dir/failure-$label.log"; then printf '%s startup log contains a secret value\n' "$label" >&2; exit 1; fi
  printf 'Secret-file conflict %s refused startup as expected.\n' "$label"
}
expect_secret_failure file-conflict-runtime 'DATABASE_URL must not contain a password when TENDO_DATABASE_PASSWORD_FILE is set' -e "DATABASE_URL=postgres://tendo:${secret_leftover}@postgres:5432/tendo?sslmode=disable"
expect_secret_failure file-conflict-admin 'TENDO_DATABASE_ADMIN_URL must not contain a password when TENDO_DATABASE_ADMIN_PASSWORD_FILE is set' -e "TENDO_DATABASE_ADMIN_URL=postgres://postgres:${secret_leftover}@postgres:5432/tendo?sslmode=disable"
expect_secret_failure file-conflict-setup 'set only one of TENDO_SETUP_TOKEN and TENDO_SETUP_TOKEN_FILE' -e "TENDO_SETUP_TOKEN=$(openssl rand -base64 32)"
# The PostgreSQL image refuses POSTGRES_PASSWORD set together with POSTGRES_PASSWORD_FILE; the same leftover
# value is also what the app would see, so the postgres container must fail before it serves.
POSTGRES_PASSWORD=$secret_leftover TENDO_DATABASE_PASSWORD='' TENDO_SECRETS_DIR=$secrets_dir "${secret_compose[@]}" up -d --no-deps --force-recreate postgres >/dev/null
# The official image exits 1 during initialization when both variables are set. With restart: unless-stopped
# the container cycles through "restarting", so wait for its exact refusal in the log instead of a final state.
postgres_name=$(TENDO_SECRETS_DIR=$secrets_dir "${secret_compose[@]}" ps -aq postgres)
deadline=$((SECONDS + 120))
until docker logs "$postgres_name" >"$temp_dir/postgres-conflict-poll.log" 2>&1 && grep -Fq 'both POSTGRES_PASSWORD and POSTGRES_PASSWORD_FILE are set' "$temp_dir/postgres-conflict-poll.log"; do
  (( SECONDS < deadline )) || { printf 'PostgreSQL did not refuse POSTGRES_PASSWORD together with POSTGRES_PASSWORD_FILE\n' >&2; docker logs "$postgres_name" >&2 2>&1 || true; exit 1; }
  sleep 1
done
docker logs "$postgres_name" >"$temp_dir/failure-postgres-file-conflict.log" 2>&1 || true
if grep -Fq -- "$secret_leftover" "$temp_dir/failure-postgres-file-conflict.log"; then printf 'PostgreSQL conflict logs contain a secret value\n' >&2; exit 1; fi
printf 'Secret-file conflict postgres-file refused startup as expected.\n'
"${compose[@]}" up -d --wait --wait-timeout 180 postgres >/dev/null
restart_and_wait
# The mounted setup code file is read at startup: a malformed one is refused with the canonical-base64 error,
# and its value never reaches the log. (Semantics are unit-tested; this checks the mount and the error path.)
malformed_setup=$(openssl rand -hex 16)
TENDO_REDACT_PREVIOUS=$TENDO_REDACT_PREVIOUS$'\n'$malformed_setup
export TENDO_REDACT_PREVIOUS
chmod 644 "$secrets_dir/setup_token" && printf '%s' "$malformed_setup" >"$secrets_dir/setup_token" && chmod 444 "$secrets_dir/setup_token"
expect_secret_failure file-setup-malformed 'TENDO_SETUP_TOKEN must be canonical standard base64 encoding of 32 bytes' -e "TENDO_SETUP_TOKEN="
if grep -Fq -- "$malformed_setup" "$temp_dir/failure-file-setup-malformed.log"; then printf 'Malformed setup code file value appeared in startup logs\n' >&2; exit 1; fi
chmod 644 "$secrets_dir/setup_token" && : >"$secrets_dir/setup_token" && chmod 444 "$secrets_dir/setup_token"
[[ "$(psql_at "SELECT setup_required FROM installation_state")" == f ]] || { printf 'Secret-file conflicts lost database data\n' >&2; exit 1; }

# Optional HTTPS listener (deploy/compose.tls.yaml): an invalid TLS setting stops startup before any listener
# opens, and the refusal names the variable only. The overlay is selected in a subshell so the rest of this
# script keeps the two-file Compose project. The key is 0600 on the host, so the container user (65532)
# cannot read it; expect_failure asserts the exact refusal, and the checks below assert no key or path leaks.
tls_dir=$temp_dir/tls
mkdir -m 700 "$tls_dir"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -keyout "$tls_dir/tls.key" -out "$tls_dir/tls.crt" -subj '/CN=tendo.test' -addext 'subjectAltName=DNS:tendo.test' >/dev/null 2>&1
chmod 444 "$tls_dir/tls.crt"
chmod 600 "$tls_dir/tls.key"
tls_failure() {
  local label=$1 expected=$2 log saved_compose=()
  shift 2
  log="$temp_dir/failure-$label.log"
  saved_compose=("${compose[@]}")
  export TENDO_TLS_DIR=$tls_dir
  compose=(docker compose --env-file /dev/null --project-name "$project" -f "$root/compose.yaml" -f "$root/deploy/compose.build.yaml" -f "$root/deploy/compose.tls.yaml")
  expect_failure "$label" "$expected" "$@"
  compose=("${saved_compose[@]}")
  unset TENDO_TLS_DIR
  if grep -Eq -- 'PRIVATE KEY|BEGIN CERTIFICATE|'"$tls_dir" "$log"; then
    printf '%s startup log contains key material or a host path\n' "$label" >&2
    exit 1
  fi
}
tls_failure tls-cert-only 'set both TENDO_TLS_CERT_FILE and TENDO_TLS_KEY_FILE or neither' -e TENDO_TLS_KEY_FILE=
tls_failure tls-key-unreadable 'TENDO_TLS_KEY_FILE must be readable'
tls_failure tls-key-missing 'TENDO_TLS_KEY_FILE must be readable' -e TENDO_TLS_KEY_FILE=/run/tendo-tls/absent.key
printf 'TLS refusals (cert-only, unreadable key, missing key) stopped startup with value-free messages.\n'

# Concurrent starts on a fresh volume: the advisory lock serializes the ledger; both serve.
"${compose[@]}" down --volumes --remove-orphans >/dev/null
"${compose[@]}" up -d --build --wait --wait-timeout 120 postgres
name_a="${project}-concurrent-a"
name_b="${project}-concurrent-b"
"${compose[@]}" run -d --no-deps --name "$name_a" app >/dev/null
"${compose[@]}" run -d --no-deps --name "$name_b" app >/dev/null
wait_oneoff_healthy "$name_a"
wait_oneoff_healthy "$name_b"
concurrent_ledger=$(psql_at "SELECT count(*)::text||':'||max(version)::text||':'||COALESCE(bool_or(dirty),false)::text FROM tendo_schema_migrations")
[[ "$concurrent_ledger" == "${migration_count}:${migration_latest}:false" ]] \
  || { printf 'Concurrent ledger is %s, expected %s\n' "$concurrent_ledger" "${migration_count}:${migration_latest}:false" >&2; exit 1; }
for name in "$name_a" "$name_b"; do
  docker logs "$name" >"$temp_dir/$name.log" 2>&1
  if grep -Fq 'runtime failed' "$temp_dir/$name.log"; then
    printf 'Concurrent app %s logged a startup failure\n' "$name" >&2
    cat "$temp_dir/$name.log" >&2
    exit 1
  fi
done
docker rm -f "$name_a" "$name_b" >/dev/null
printf 'Concurrent app starts serialized and both became healthy.\n'
printf 'Two-service database startup smoke passed.\n'
