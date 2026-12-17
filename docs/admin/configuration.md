# Runtime configuration

This is the reference for every setting. For step-by-step installation, see [install](install.md). The Compose stack provides PostgreSQL, health/readiness, browser first-run onboarding protected by an operator setup code, local login sessions, household/member/invitation APIs, subjects, and the household backlog UI. Administrators create invite links from **Members** (the **Household members** screen); no email is sent. Invitation tokens are bearer secrets: share them only with the intended person over a private channel, and protect database backups because they contain invitation token digests. See the [household invitations and members guide](../user/household-members.md). When OIDC is configured, the sign-in screen and invite pages offer it; on first use people confirm their existing account or create a new one; see the [OIDC guide](oidc.md). PostgreSQL has no host-published port. The app's HTTP port is published on `127.0.0.1` only, unless you opt in with [`TENDO_HOST_IP`](#make-the-app-port-reachable-from-other-devices).

Settings live in `.env` next to `compose.yaml`; the release's `example.env` is the template (`.env.example` in the repository). Generate two independent hexadecimal database passwords:

```sh
openssl rand -hex 32
openssl rand -hex 32
```

Set them in their respective variables, then start the two services. The app creates or validates the restricted database role and applies migrations before it serves HTTP:

```sh
docker compose up -d --wait
```

Never commit `.env` or reuse development credentials elsewhere. Generate an independent setup token only when ready to initialize the first administrator:

```sh
openssl rand -base64 32
```

The output is 44-character standard base64 ending in `=`. Set it as the existing `TENDO_SETUP_TOKEN` key in `.env` (replace its value; do not add duplicate keys), ensure `.env` is mode `0600` (`chmod 600 .env`), and recreate the app with `docker compose up -d --force-recreate app`; restarting an existing container does not load changed Compose environment. Empty configuration disables setup; `.env.example` intentionally leaves setup disabled. Malformed nonempty tokens fail startup. The token is a bootstrap secret, not a visitor-registration credential; only perform setup over the canonical origin, with the token kept private. Never export it to logs or commit it. The onboarding screen calls this code the "setup code"; paste it there together with the household name, administrator login, password, and time zone (see [install](install.md#4-create-your-household)). Clear it after setup.

| Variable | Required/default | Meaning and security |
| --- | --- | --- |
| `TENDO_VERSION` | `latest` | Tag of `ghcr.io/bigtcze/tendo` to run: `latest`, a major version such as `v2`, or an exact release such as `v5.0.0`. See the [update tag table](update.md#update). An exact release may be pinned to a checked image digest, such as `v5.0.0@sha256:...`; see [check that a release is genuine](update.md#check-that-a-release-is-genuine). |
| `POSTGRES_PASSWORD` | Required; no default | PostgreSQL bootstrap superuser password; independent random hexadecimal value. |
| `TENDO_DATABASE_PASSWORD` | Required; no default | Restricted web-role password; independent random hexadecimal value. |
| `TENDO_SETUP_TOKEN` | Empty; first-run setup disabled (the onboarding screen says so) | Standard base64 of exactly 32 random bytes; generate using `openssl rand -base64 32`. Never place it in URLs or logs. |
| `TENDO_HOST_IP` | `127.0.0.1`; this machine only | Host address on which Compose publishes the app's plain-HTTP port. Empty or unset also means `127.0.0.1`. `0.0.0.0` (all interfaces) or one interface address is an explicit opt-in; see [below](#make-the-app-port-reachable-from-other-devices). |
| `TENDO_HOST_PORT` | `8080` | Host port for the app's HTTP port, on `TENDO_HOST_IP`. Match `TENDO_PUBLIC_URL`. |
| `TENDO_PUBLIC_URL` | Required; example `http://localhost:8080` | Canonical external origin with scheme, host, optional port, and no path except `/`, query, or fragment. Use HTTPS for internet-facing deployments. |
| `TENDO_TRUSTED_PROXY_CIDRS` | Empty; trusts no proxy | CIDRs for the immediate, controlled proxy peer only. |
| `TENDO_DB_TIMEOUT` | `2` seconds | PostgreSQL readiness ping bound, 1–10 seconds. |
| `TENDO_SHUTDOWN_TIMEOUT` | `10` seconds | HTTP drain and pool cleanup bound, 1–60 seconds. Compose allows 70 seconds. |
| `TENDO_RESTART_POLICY` | `unless-stopped` | App Compose restart policy. |
| `TENDO_OIDC_ISSUER` | Empty; OIDC disabled | Provider issuer URL. Set with client ID and exactly one secret source; see [OIDC setup](oidc.md). |
| `TENDO_OIDC_CLIENT_ID` | Required when OIDC enabled | Confidential client identifier. |
| `TENDO_OIDC_CLIENT_SECRET` | Required when OIDC enabled unless file is configured | Confidential secret; protect `.env` and never log or commit it. |
| `TENDO_OIDC_CLIENT_SECRET_FILE` | Optional alternative to client secret | Secret-file path, normally supplied through a user Compose override mounting a read-only secret; also set `TENDO_OIDC_CLIENT_SECRET` empty when using the override. |
| `TENDO_OIDC_DISPLAY_NAME` | `OpenID Connect` | Optional printable status label; max 80 bytes. |
| `TENDO_MCP_ENABLED` | `false`; MCP off | Exactly `true` or `false`; empty means `false`, any other value stops startup. `true` serves the MCP endpoint `/mcp` and its OAuth routes, and requires an HTTPS `TENDO_PUBLIC_URL` or a loopback HTTP origin. See [AI apps (MCP)](#ai-apps-mcp) below. Setting it back to `false` hides the MCP endpoint and its OAuth and consent routes at once (404) without deleting grants; unexpired grants work again if it is re-enabled. Users can still see and disconnect their apps under **Connected apps** in **Account settings** while it is `false`. |
| `DATABASE_URL` | Compose constructs it | Restricted runtime connection as role `tendo`; used for normal requests. Compose uses `sslmode=disable` on its private bridge. |
| `TENDO_DATABASE_ADMIN_URL` | Compose constructs it from `POSTGRES_PASSWORD`; not an `.env` setting | Privileged connection used only during startup to create or validate the restricted role and apply migrations. Compose sets it automatically; do not add it to `.env`. It must name the same host, port and database as `DATABASE_URL` with a different user, so an override pointing Tendo at another PostgreSQL server must change both URLs. The app closes this connection before serving, but the password stays in the container environment for its lifetime (see the security note below). |
| `TENDO_LISTEN_ADDR` | Compose sets `0.0.0.0:8080` | Container HTTP bind address; process defaults to `:8080` outside Compose. |

## Make the app port reachable from other devices

By default Compose publishes the app on `127.0.0.1` only, so it answers on this machine and nowhere else. To reach Tendo from other devices, the recommended way is an HTTPS [reverse proxy](reverse-proxy.md) on the same machine or on the app's Docker network; keep `TENDO_HOST_IP=127.0.0.1` then.

If the proxy runs on another host, or you accept plain HTTP on a trusted home network, publish the port deliberately in `.env`:

```text
TENDO_HOST_IP=0.0.0.0
TENDO_PUBLIC_URL=http://192.168.1.20:8080
```

`0.0.0.0` listens on every interface of the host; a single address such as `192.168.1.20` listens only on that interface. Set `TENDO_PUBLIC_URL` to the exact address people open; any other address is refused with 421 (health checks excepted). Then recreate the app with `docker compose up -d --wait`.

- Plain HTTP sends passwords and session cookies unencrypted. Use it only on a network you trust, never on the internet.
- Docker's published ports bypass many host firewall rules (for example `ufw`). Opening the port in `.env` makes it reachable even when your firewall seems to block it.
- Leave `TENDO_TRUSTED_PROXY_CIDRS` empty unless a proxy connects from a known address; never add the client network there. Through a published port the app may see Docker's gateway address instead of the real peer (always for connections from this machine; for all clients under rootless Docker or Docker Desktop). Never put that gateway address in `TENDO_TRUSTED_PROXY_CIDRS`.
- `TENDO_MCP_ENABLED=true` needs an HTTPS `TENDO_PUBLIC_URL` on such an address.

Updating never changes this setting. An `.env` from an earlier release has no `TENDO_HOST_IP` line and stays on `127.0.0.1`.

## AI apps (MCP)

With `TENDO_MCP_ENABLED=true`, people can connect AI apps that support the Model Context Protocol (MCP) to their own Tendo account. Each person approves each app in the browser, and each connection is theirs alone: there is no shared key and no administrator access through MCP.

- **What to give the app:** the MCP server address `<TENDO_PUBLIC_URL>/mcp`, for example `https://tendo.example.com/mcp`. The app finds everything else itself: Tendo publishes OAuth discovery documents at `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server`, and apps register themselves with no secret. Nothing needs to be created in Tendo first.
- **Approving:** the app opens a Tendo page in the browser that names the app and what it may do. The person signs in if needed, with a password or **Sign in with …**, and selects **Allow** or **Deny**. Setup is described for users in [Your account and sign-in](../user/account.md#connect-an-ai-app).
- **What an app can do:** with read access (`tendo:read`) it can list the person's households and their role in each, list and search a household's items, read one item and its completion history, and list and read a household's subjects. With change access (`tendo:write`) it can create an item, change an item (including its schedule and repeat rule), mark an item done, undo a completion and create a subject; each change is recorded as made by that person, exactly as in the browser. Change access does not include read access. An app sees only the households the person currently belongs to, and loses access to a household as soon as the person leaves it. No tool manages members, invitations, roles, accounts, MCP settings or the installation. An app connected with read access only that calls a change tool, while the person's MCP settings allow changes, gets 403 `insufficient_scope` naming the access it needs, so it can ask the person to connect it again.
- **How long access lasts:** an app's access token lasts 10 minutes and is renewed with a refresh token that expires after 30 days without use. Every connection ends 90 days after it was approved at the latest; the person then approves the app again. People see and disconnect their apps under **Connected apps** in **Account settings**. Changing an account's password, resetting it, or deleting the account also ends that account's connections.
- **Reverse proxy:** the published Caddy, Nginx and Traefik examples forward every path, including `/mcp`, `/oauth/` and `/.well-known/`, so they need no change. A proxy must pass the `Authorization` header through unchanged. The app must reach Tendo at exactly `TENDO_PUBLIC_URL`; another address is refused with 421.
- **Installation settings:** an installation administrator can switch AI apps off for the whole installation, choose whether accounts may use them, and choose what apps may do by default under **AI apps** in the Admin center (see [AI apps](../user/household-members.md#ai-apps-installation-administrators)). Switching them off there pauses connected apps without disconnecting them. `TENDO_MCP_ENABLED` still decides first: while it is unset or false, no app connects whatever the Admin center says, and the screen says so.
- **Limits:** connecting, signing in and using MCP are rate limited per address, per account, per app and overall. An app that hits a limit is told to wait and try again.

What has been tested: a scripted MCP client runs the whole connection against the shipped `compose.yaml` (app image built from source, on `http://localhost`, without a reverse proxy) on every pull request and on `main` (register, approve, exchange, refresh, call `/mcp`, revoke and disconnect, and switching MCP off and on again), and a browser test approves one real request on the consent page, uses its token, disconnects the app in **Account settings**, then denies a second request. No particular AI app product is part of these tests; if one does not connect, see [troubleshooting](troubleshooting.md#an-ai-app-cannot-connect).

## Reserved for automated tests

`TENDO_TEST_CLOCK_NOW` and `TENDO_TEST_CLOCK_ACK` are reserved for isolated automated tests. Leave both unset for real time; the normal `compose.yaml` does not pass them to the app. Setting only one, or setting either to an empty value, stops startup. Set both together; the instant must be whole-second UTC RFC3339 ending in `Z`, and the acknowledgement must be exactly `isolated-e2e-only`. When enabled, `TENDO_PUBLIC_URL` must use HTTP with `localhost` or a literal loopback IP, and `TENDO_TRUSTED_PROXY_CIDRS` must be empty. The clock affects item business dates only; sessions and runtime timeouts remain real-time. A changed value takes effect only when the app container is recreated, not restarted. Never set these variables in a real install.

On startup the app connects once with the PostgreSQL administrator password in `TENDO_DATABASE_ADMIN_URL`, creates the restricted `tendo` role if it is absent (or validates it and refuses to run if it has elevated attributes or role memberships), applies pending migrations, and closes that privileged connection before opening HTTP. The role is created with a SCRAM-SHA-256 verifier computed by the app, so the `tendo` password itself is never sent to PostgreSQL and cannot appear in its server log; creating the role therefore needs an ASCII password, which the documented hexadecimal value is. Normal requests use the restricted `DATABASE_URL` role only. **Security tradeoff:** because the same long-lived app container performs this startup work, it holds the PostgreSQL administrator password in its environment even after the privileged connection closes. The value is visible through `docker inspect` and to any code running in the container. This is a deliberate reduction in isolation compared with the separate, short-lived `migrate` container used before 4.0; never treat it as equivalent. Protect access to the Docker daemon and the app container accordingly. Changing `POSTGRES_PASSWORD` or `TENDO_DATABASE_PASSWORD` after the data volume exists does not rotate either database password. On upgrades with an existing volume, migrations do not reset data or automatically repair old grants: follow the documented upgrade path and grant migration deliberately with administrator access if needed. See [reverse proxy deployment](reverse-proxy.md) before exposing HTTP behind TLS and [back up and restore](backup-restore.md) for data recovery. Setup creates the first administrator and household only. OIDC sign-in and account linking are optional; see the [OIDC guide](oidc.md). Household editing is not implemented.

## Login sessions

`POST /api/v1/session` creates a server-side session stored in PostgreSQL (only a SHA-256 digest of the cookie value is stored) and sets an `HttpOnly`, `SameSite=Lax`, `Path=/` cookie with no `Domain` that lasts 30 days from login; it is not renewed. The cookie policy follows the scheme of `TENDO_PUBLIC_URL`, not the scheme the app listens on: an `https://` URL uses the name `__Host-tendo_session` with `Secure`; an `http://` URL uses `tendo_session` without `Secure`. Plain HTTP is for trusted local development only; use an HTTPS public URL (through a TLS-terminating reverse proxy) for any other deployment. Login is limited to 10 attempts per client address per minute and 2 concurrent attempts, returning 429 with `Retry-After: 60`. No new environment variable is required. The migration adds the `user_sessions` table; the runtime role may select, insert, and delete sessions but not update them.
