#!/usr/bin/env bash
set -Eeuo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
: "${TENDO_TEST_POSTGRES_ADMIN_URL:?Set TENDO_TEST_POSTGRES_ADMIN_URL to the dedicated PostgreSQL 19 service}"
: "${TENDO_TEST_CLOCK_ACK:=isolated-e2e-only}"
if [[ "$TENDO_TEST_CLOCK_ACK" != isolated-e2e-only ]]; then
  printf 'TENDO_TEST_CLOCK_ACK must be isolated-e2e-only\n' >&2
  exit 1
fi
if [[ ! -x "$root/frontend/node_modules/.bin/playwright" ]]; then
  printf 'frontend/node_modules is missing; run npm ci in frontend/ first\n' >&2
  exit 1
fi

mode_count=0
for mode in TENDO_UX_AUDIT_DIR TENDO_SR_AUDIT_DIR TENDO_DESIGN_CAPTURE_DIR TENDO_VISUAL_MODE; do
  [[ -n "${!mode:-}" ]] && ((mode_count+=1))
done
if (( mode_count > 1 )); then
  printf 'TENDO_UX_AUDIT_DIR, TENDO_SR_AUDIT_DIR, TENDO_DESIGN_CAPTURE_DIR and TENDO_VISUAL_MODE are mutually exclusive\n' >&2
  exit 1
fi
# Reject a bad group before the build; the runner validates it again (single source: its GROUPS).
if [[ -n "${TENDO_E2E_GROUP:-}" ]]; then
  if (( mode_count > 0 )); then
    printf 'TENDO_E2E_GROUP selects a required suite group and cannot be combined with an opt-in mode\n' >&2
    exit 1
  fi
  grep -qxF -- "$TENDO_E2E_GROUP" <<<"$(python3 "$root/scripts/e2e-native-runner.py" --root "$root" --list-groups)" || {
    printf 'TENDO_E2E_GROUP=%s is not a required suite group (see scripts/e2e-native-runner.py --list-groups)\n' "$TENDO_E2E_GROUP" >&2
    exit 1
  }
fi

# Fixed, gitignored location: overwritten each run and never left behind by exec below.
tmp="$root/frontend/test-results/e2e-bin"
mkdir -p "$tmp"
(cd "$root/frontend" && npm run build)
[[ -s "$root/backend/internal/platform/webui/dist/index.html" ]] || { printf 'frontend build did not produce embedded dist/index.html\n' >&2; exit 1; }
[[ -n "$(find "$root/backend/internal/platform/webui/dist/assets" -type f -print -quit)" ]] || { printf 'frontend build did not produce hashed embedded assets\n' >&2; exit 1; }
(cd "$root/backend" && go build -trimpath -o "$tmp/tendo" ./cmd/tendo && go build -trimpath -o "$tmp/oidc-provider" ./test/oidc-provider)
[[ -s "$tmp/tendo" && -s "$tmp/oidc-provider" ]] || { printf 'native production binaries were not built\n' >&2; exit 1; }
runner_args=(--root "$root" --app "$tmp/tendo" --provider "$tmp/oidc-provider")
visual_mode=""
if [[ -n "${TENDO_UX_AUDIT_DIR:-}" ]]; then
  audit_path=$(realpath -m -- "$TENDO_UX_AUDIT_DIR")
  mkdir -p "$audit_path"
  runner_args+=(--audit-dir "$audit_path")
elif [[ -n "${TENDO_SR_AUDIT_DIR:-}" ]]; then
  audit_path=$(realpath -m -- "$TENDO_SR_AUDIT_DIR")
  mkdir -p "$audit_path"
  runner_args+=(--sr-audit-dir "$audit_path")
elif [[ -n "${TENDO_DESIGN_CAPTURE_DIR:-}" ]]; then
  design_path=$(realpath -m -- "$TENDO_DESIGN_CAPTURE_DIR")
  mkdir -p "$design_path"
  runner_args+=(--design-capture-dir "$design_path")
elif [[ -n "${TENDO_VISUAL_MODE:-}" ]]; then
  if [[ "${TENDO_VISUAL_MODE}" != 1 ]]; then printf 'TENDO_VISUAL_MODE must be 1\n' >&2; exit 1; fi
  if [[ "${TENDO_VISUAL_UPDATE:-0}" != 0 && "${TENDO_VISUAL_UPDATE}" != 1 ]]; then printf 'TENDO_VISUAL_UPDATE must be 0 or 1\n' >&2; exit 1; fi
  if [[ "${TENDO_VISUAL_UPDATE:-0}" == 1 && -n "${CI:-}" ]]; then printf 'visual snapshots are never updated in CI\n' >&2; exit 1; fi
  visual_mode=1
fi
if [[ -n "${TENDO_E2E_GROUP:-}" ]]; then
  # CI runs one group per leg: exec keeps signals and exit status exactly as the single-run path always had.
  exec python3 "$root/scripts/postgres-test-service.py" python3 "$root/scripts/e2e-native-runner.py" "${runner_args[@]}" --group "$TENDO_E2E_GROUP"
fi
if (( mode_count > 0 )) && [[ -z "$visual_mode" ]]; then
  exec python3 "$root/scripts/postgres-test-service.py" python3 "$root/scripts/e2e-native-runner.py" "${runner_args[@]}"
fi
# Each step is one runner invocation on its own PostgreSQL database, one after another. The first failure stops the run;
# a signal stops the step in progress and no later step starts. Steps are the required groups by default, or the
# visual suite followed by the README image check (onboarding is single-shot, so the README check needs a fresh database).
if [[ -n "$visual_mode" ]]; then
  steps=(visual readme)
else
  python3 "$root/scripts/e2e-native-runner.py" --root "$root" --check-groups
  mapfile -t steps < <(python3 "$root/scripts/e2e-native-runner.py" --root "$root" --list-groups)
  (( ${#steps[@]} > 0 )) || { printf 'no required E2E groups listed\n' >&2; exit 1; }
fi
cancelled=""
child=""
stop_group() {
  # The first signal is forwarded once; a second one must not cut the child's cleanup short.
  if [[ -z "$cancelled" ]]; then
    cancelled=$1
    if [[ -n "$child" ]]; then kill -TERM "$child" 2>/dev/null || true; fi
  fi
}
trap 'stop_group 15' TERM
trap 'stop_group 2' INT
for step in "${steps[@]}"; do
  # A signal that arrived before this iteration started has set `cancelled`; no new step may start.
  [[ -z "$cancelled" ]] || exit $((128 + cancelled))
  label="E2E group $step"
  step_flags=(--group "$step")
  if [[ -n "$visual_mode" ]]; then
    label="E2E $step"
    step_flags=("--$step")
  fi
  python3 "$root/scripts/postgres-test-service.py" python3 "$root/scripts/e2e-native-runner.py" "${runner_args[@]}" "${step_flags[@]}" </dev/null &
  child=$!
  # A signal that landed between the trap and `child=$!` set `cancelled` without a child to signal, so forward it now.
  [[ -z "$cancelled" ]] || kill -TERM "$child" 2>/dev/null || true
  status=0
  wait "$child" || status=$?
  # A trapped signal ends wait while the child may still be cleaning up. Keep waiting until the child has exited.
  while [[ -n "$cancelled" ]] && kill -0 "$child" 2>/dev/null; do
    status=0
    wait "$child" || status=$?
  done
  child=""
  if [[ -n "$cancelled" ]]; then
    (( status != 0 )) || status=$((128 + cancelled))
    printf '%s was cancelled (exit %s)\n' "$label" "$status" >&2
    exit "$status"
  fi
  if (( status != 0 )); then
    printf '%s failed with exit %s\n' "$label" "$status" >&2
    exit "$status"
  fi
  printf '%s passed\n' "$label"
done
if [[ -n "$visual_mode" ]]; then
  printf 'Visual regression and README image checks passed.\n'
else
  printf 'All required E2E groups passed.\n'
fi
