#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"

stage() {
  echo "==> $1"
  shift
  "$@"
}

stage "Locked engineering contracts" sha256sum -c .agents/LOCKED_SHA256SUMS
stage "Upgrade source policy" bash -c 'set -euo pipefail; python3 scripts/test_upgrade_sources.py; python3 scripts/upgrade-sources.py check'
stage "Workflow lint (actionlint with shellcheck)" actionlint
stage "Go formatting" bash -c 'set -euo pipefail; files=$(find backend -name "*.go" -type f -exec gofmt -l {} +); if [[ -n "$files" ]]; then printf "Go files need formatting:\n%s\n" "$files" >&2; exit 1; fi'
stage "Go lint (go vet, staticcheck, gosec, structure)" bash -c 'cd backend && golangci-lint run ./...'
stage "Go unit tests with race detector" bash -c 'set -euo pipefail; cd backend; packages=$(go list ./... | grep -v -e "/internal/identity/postgres$" -e "/internal/household/postgres$" -e "/internal/subject/postgres$" -e "/internal/item/postgres$"); [[ -n "$packages" ]]; mapfile -t package_list <<< "$packages"; go test -race "${package_list[@]}"'
stage "PostgreSQL integration tests" bash scripts/setup-integration.sh
stage "Go statement coverage" bash scripts/go-coverage.sh
stage "sqlc generated output" bash scripts/check-sqlc.sh
stage "Go build" bash -c 'cd backend && go build ./...'
stage "API checks" bash -c 'cd api && npm ci && npm audit --audit-level=moderate && npm run check'
stage "Frontend checks" bash -c 'cd frontend && npm ci && npm audit --audit-level=moderate && npm run check'
stage "Playwright browsers for the locked @playwright/test" bash -c 'cd frontend && npx --no-install playwright install chromium firefox webkit'
stage "Production E2E" bash scripts/e2e-smoke.sh
stage "Visual regression" env TENDO_VISUAL_MODE=1 bash scripts/e2e-smoke.sh
