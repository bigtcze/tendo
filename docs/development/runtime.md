# Development runtime

This page covers the Compose stack from a contributor's point of view. To install Tendo for a household, follow the [installation guide](../admin/install.md).

The app is one Go binary that serves the JSON API under `/api/v1` and the embedded web UI. It runs with a PostgreSQL database that is private to the Compose network. The app port binds to host loopback by default (`TENDO_HOST_IP`). For the endpoints, see [the API contract](../../api/openapi.yaml). For the screens, see [frontend development](frontend.md).

## Prerequisites

- Docker Engine with the Compose plugin
- Make, Python 3, curl and OpenSSL for the Compose checks. The Go and Node.js versions come from `mise.toml`; see [development testing](testing.md#install-the-pinned-toolchain).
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

The setup, session, household read, OIDC and health contract is `api/openapi.yaml` (OpenAPI 3.1). From `api/`, run `npm run check` after `npm ci`. It validates the contract and checks the generated code (see [testing](testing.md#complete-pre-pr-gate)). Go models are generated once into the leaf `platform/httpx/apimodel` package, and the frontend client is typed from `api/generated/api.d.ts`. The generator version is pinned in `api/Makefile`.

The generator's OpenAPI 3.1 support is still initial. Keep schemas simple. Do not add pointer `x-go-type` hints to nullable response properties, and check the generated output against the source contract.

Run the Go checks from `backend/`: `gofmt -l .`, `golangci-lint run ./...` (see [maintainability checks](testing.md#maintainability-checks)) and `go build ./...`. The PostgreSQL integration suite needs the dedicated service described in [testing](testing.md#set-up-the-dedicated-postgresql-test-service).

The Compose smokes, what each one proves and what it does not prove are listed in the [CI job map](testing.md#ci-job-map). Run one from the repository root with `bash scripts/<name>.sh`.

Frontend checks (`npm run check` in `frontend/`) and the browser end-to-end smoke (`bash scripts/e2e-smoke.sh`) are described in [frontend development](frontend.md).
