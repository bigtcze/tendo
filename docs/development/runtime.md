# Development runtime

This page covers the Compose stack from a contributor's point of view. To install Tendo for a household, follow the [installation guide](../admin/install.md). The stack runs:

- PostgreSQL and health endpoints
- first-owner setup, protected by an operator-generated setup code, used by the browser onboarding screen
- local login sessions (`POST`/`GET`/`DELETE /api/v1/session`)
- optional OIDC account linking and sign-in: API plus the sign-in button and **Your account** screen
- a session-authenticated household read (`GET /api/v1/households/{householdId}`, members only; malformed, nonexistent, and non-member IDs all return the same 404)
- an embedded web UI served by the app: first-run onboarding, a sign-in page, and an empty home screen (see [frontend development](frontend.md))

This runtime includes the household item and invitation flows described in the user guides. PostgreSQL is private to the Compose network and the app port binds to host loopback by default (`TENDO_HOST_IP`).

## Prerequisites

- Docker Engine with the Compose plugin
- Go 1.27.5, Node.js 26.13.0 (22.22.2+ also supported) with npm, Make, Python 3, curl, and OpenSSL for Compose checks
- For the complete native pre-PR suite, also see [development testing](testing.md) for native PostgreSQL 19, sqlc, and Playwright prerequisites
- An unused local TCP port (default `8080`)

## Start and verify

```sh
cp .env.example .env
openssl rand -hex 32
openssl rand -hex 32
```

Set the two generated values independently in `.env`, then build the app from this checkout and start the stack. `deploy/compose.build.yaml` replaces the published image with a local build. There are exactly two services: PostgreSQL and the app. On startup the app creates or validates the restricted `tendo` role, applies embedded migrations over a temporary administrator connection, closes that connection, and only then starts serving:

```sh
docker compose -f compose.yaml -f deploy/compose.build.yaml up -d --build --wait
curl -i http://127.0.0.1:8080/health/live
curl -i http://127.0.0.1:8080/health/ready
```

Both health endpoints return JSON `{"status":"ok"}` with `Cache-Control: no-store` and `X-Request-ID`. Readiness returns HTTP 503 with an RFC 9457 `application/problem+json` response if PostgreSQL cannot be pinged or shutdown is draining; it contains no internal error details. Liveness checks only the HTTP process. `docker compose up -d --wait` waits for the app's own healthcheck, which calls `/health/ready` inside the container and therefore proves role bootstrap and migrations finished. Stop with `docker compose down`. Add `--volumes` only when you intend to delete the development database.

### Build an image with debug symbols

The root `Dockerfile` strips the Go binary by default (`-ldflags='-s -w'`), so the default image is the reproducible production build. For a local diagnostic build, pass `KEEP_DEBUG_SYMBOLS=true` to keep the symbol and DWARF sections (`-trimpath` still applies):

```sh
docker build --build-arg KEEP_DEBUG_SYMBOLS=true -t tendo:debug .
```

Any value other than `true` or `false` fails the build. The image is never published: the release workflow passes no build arguments. To inspect the binary, extract it and list its sections:

```sh
id=$(docker create tendo:debug) && docker cp "$id:/tendo" ./tendo-debug && docker rm "$id"
readelf -S -W ./tendo-debug | grep -E '\.symtab|\.debug_info'
```

A debug build lists `.symtab` and `.debug_info`; a default build lists neither. Remove `./tendo-debug` when finished.

For settings and their constraints, see [runtime configuration](../admin/configuration.md). `TENDO_PUBLIC_URL` must match the selected host port; the setup smoke sets it to `http://localhost:<dynamic-port>`. See [reverse proxy deployment](../admin/reverse-proxy.md) for the separately tested proxy boundary, which also covers the HTTPS session cookie behavior. Set `TENDO_HOST_PORT` in `.env` to an available port if 8080 is occupied. For backup and restore steps, see [back up and restore](../admin/backup-restore.md). From the repository root, `bash scripts/household-backup-smoke.sh` runs a full household backup and restore into a fresh installation, then checks that restore refuses an existing target and rejects a truncated archive.

## Contract and checks

The setup, session, household read, OIDC, and health contract is `api/openapi.yaml` (OpenAPI 3.1). From `api/`, install pinned dependencies with `npm ci`, then run `npm run check`; this validates OpenAPI, contract examples and checker regressions, and drift for the generated Go models and TypeScript definition. The same source schemas generate Go models once in the leaf `platform/httpx/apimodel` package; the frontend API client is typed from the generated `api/generated/api.d.ts`. oapi-codegen v2.8.0 supports OpenAPI 3.1 nullability natively and its 3.1 support is still initial, so keep schemas simple, do not add pointer `x-go-type` hints to nullable response properties, and validate output coverage against the source contract.

From the repository root, run `bash scripts/setup-smoke.sh` to build and exercise an isolated Compose project with generated credentials and a temporary host port. `bash scripts/compose-startup-smoke.sh` focuses on database startup: fresh bootstrap, role flags and memberships, no-op restart, concurrent starts, and refusal plus recovery for wrong administrator credentials, dirty or newer schema, an elevated role and an admin `DATABASE_URL`. It also refuses an incomplete, unreadable or missing TLS key pair without printing values. For reverse-proxy boundary verification, run `bash scripts/proxy-smoke.sh`; it executes Caddy, Nginx, and Traefik against the shared checked-in configs using a temporary local CA, real PostgreSQL, and no published database port. Set `PROXY=caddy`, `PROXY=nginx`, or `PROXY=traefik` to run only one configuration while debugging. It checks mismatched TLS SNI/Host handling, malformed forwarded-chain rejection, schema-valid live and unavailable health responses, media types, request IDs, cache headers, readiness failure/recovery when PostgreSQL stops, and query-secret absence from all three proxy logs during normal requests and upstream transport failures. Each proxy also runs an upstream-TLS phase with the `*.upstream-tls*` configs and `deploy/compose.tls.yaml`, verifying the app certificate against a generated CA under the name `app`. It checks a verified proxy login and origin rejection, plain HTTP refusal on the app port, a direct HTTPS client on the app port with the canonical origin and forged forwarded headers getting 421, and that an untrusted app certificate is refused by the proxy while the app stays healthy. The setup smoke's final runtime phase verifies the health contract, readiness failure/recovery when PostgreSQL stops, container UID/read-only root, no published PostgreSQL port, and clean bounded SIGTERM shutdown. Compose readiness waits have explicit deadlines, and required CI bounds the overall job. Cleanup removes only the uniquely named project, its volume, and a private temporary directory.

Run `gofmt -l .`, `golangci-lint run ./...` (go vet, static analysis and structure checks; see [testing.md](testing.md#maintainability-checks)) and `go build ./...` from `backend/`. The unit-only race suite is `go test -race $(go list ./... | grep -v -e '/internal/identity/postgres$' -e '/internal/household/postgres$' -e '/internal/subject/postgres$' -e '/internal/item/postgres$' -e '/internal/reminder/postgres$')`; the PostgreSQL-dependent integration suite is `bash scripts/setup-integration.sh` from the repository root, which requires a dedicated PostgreSQL 19 service URL and runs identity, household, subject, item, reminder, and database packages with `-race -p 1 -count=1`. The first-owner, session, household read, persistence, and response fixtures are exercised against a disposable Compose stack by `bash scripts/setup-smoke.sh`. `bash scripts/quickstart-smoke.sh` additionally executes the documented installation commands extracted verbatim from the install guide in an empty directory, using the release assets staged from the checkout and an app image built from it. `bash scripts/oidc-smoke.sh` exercises configured OIDC against a test-only provider and real PostgreSQL, including link/login, replay, denial, and unknown-identity admission invariants. This provider proves protocol behavior only; it is not a live Pocket ID compatibility test. `bash scripts/mcp-smoke.sh` enables MCP on a loopback origin and drives every MCP protocol and OAuth operation with a scripted public client (`scripts/mcp_smoke_driver.py`), including the kill switch off and on again; it is not a test with a real AI client.

Frontend checks (`npm run check` in `frontend/`) and the browser end-to-end smoke (`bash scripts/e2e-smoke.sh`) are described in [frontend development](frontend.md).
