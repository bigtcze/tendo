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

The output is 44-character standard base64 ending in `=`. Set it as the existing `TENDO_SETUP_TOKEN` key in `.env` (replace its value; do not add duplicate keys), ensure `.env` is mode `0600` (`chmod 600 .env`), and recreate the app with `docker compose up -d --force-recreate app`; restarting an existing container does not load changed Compose environment. Empty configuration disables setup; `.env.example` intentionally leaves setup disabled. Malformed nonempty tokens fail startup. The token is a bootstrap secret, not a visitor-registration credential; only perform setup over the canonical origin, with the token kept private. Never export it to logs or commit it. The onboarding screen calls this code the "setup code"; paste it there together with the household name, administrator login, password, and time zone (see [install](install.md#4-create-your-household)). Clear it after setup. In secret-file mode, the setup code lives in `secrets/setup_token` instead of `.env`; see [setup code in a file](#rotate-the-setup-code).

| Variable | Required/default | Meaning and security |
| --- | --- | --- |
| `TENDO_VERSION` | `latest` | Tag of `ghcr.io/bigtcze/tendo` to run: `latest`, a major version such as `v2`, or an exact release such as `v5.0.0`. See the [update tag table](update.md#update). An exact release may be pinned to a checked image digest, such as `v5.0.0@sha256:...`; see [check that a release is genuine](update.md#check-that-a-release-is-genuine). |
| `POSTGRES_PASSWORD` | Required in inline mode (a new volume refuses to start without it); no default | PostgreSQL bootstrap superuser password; independent random hexadecimal value. Read by PostgreSQL only when the data volume is first created; changing it later does not change the stored password (see [rotation](#rotate-database-passwords)). Keep `.env` mode `0600`. |
| `TENDO_DATABASE_PASSWORD` | Required in inline mode (the app refuses to start without it); no default | Restricted web-role password; independent random hexadecimal value. Stored in PostgreSQL when the role is created; rotate it with the [rotation procedure](#rotate-database-passwords). |
| `TENDO_SECRETS_DIR` | Empty; inline `.env` mode | Opt-in secret-file mode. Directory holding `postgres_password`, `tendo_database_password` and `setup_token`, used with `COMPOSE_FILE=compose.yaml:compose.secrets.yaml`. Relative paths resolve against the directory with `compose.yaml`. Files are mounted read-only into the containers; passwords then never appear in the container environment or `docker inspect`. See [separate credential files](#keep-credentials-in-separate-files). |
| `TENDO_DATABASE_PASSWORD_FILE` | Set by `compose.yaml` when `TENDO_SECRETS_DIR` is set; not an `.env` setting | Path of the restricted role's password inside the app container (`/run/secrets/tendo_database_password`). Conflicts with a password in `DATABASE_URL`, which fails startup without revealing either value. |
| `TENDO_DATABASE_ADMIN_PASSWORD_FILE` | Set by `compose.yaml` when `TENDO_SECRETS_DIR` is set; not an `.env` setting | Path of the PostgreSQL administrator password inside the app container (`/run/secrets/postgres_password`). Requires `TENDO_DATABASE_ADMIN_URL`; conflicts with a password in that URL. |
| `TENDO_SETUP_TOKEN_FILE` | Set by `compose.yaml` when `TENDO_SECRETS_DIR` is set; not an `.env` setting | Path of the setup code file inside the app container. An empty file disables setup, like an empty `TENDO_SETUP_TOKEN`. Setting both `TENDO_SETUP_TOKEN` and this file fails startup. |
| `TENDO_SETUP_TOKEN` | Empty; first-run setup disabled (the onboarding screen says so) | Standard base64 of exactly 32 random bytes; generate using `openssl rand -base64 32`. Never place it in URLs or logs. |
| `TENDO_TLS_DIR` | Empty; inline plain-HTTP mode | Opt-in HTTPS directory holding `tls.crt` (PEM chain, leaf first) and `tls.key`, used with `COMPOSE_FILE=compose.yaml:compose.tls.yaml`. Relative paths resolve against the directory with `compose.yaml`. Required by that overlay: unset fails with a clear message. See [HTTPS between the proxy and Tendo](#serve-https-between-the-proxy-and-tendo-optional). |
| `TENDO_TLS_CERT_FILE` | Set by `compose.tls.yaml`; not an `.env` setting | Path of the certificate chain inside the app container (`/run/tendo-tls/tls.crt`). Set together with `TENDO_TLS_KEY_FILE` or not at all; setting only one fails startup. |
| `TENDO_TLS_KEY_FILE` | Set by `compose.tls.yaml`; not an `.env` setting | Path of the private key inside the app container (`/run/tendo-tls/tls.key`). Must be readable by the container user (65532) and match the certificate. |
| `TENDO_HOST_IP` | `127.0.0.1`; this machine only | Host address on which Compose publishes the app's plain-HTTP port (HTTPS instead when `compose.tls.yaml` is enabled). Empty or unset also means `127.0.0.1`. `0.0.0.0` (all interfaces) or one interface address is an explicit opt-in; see [below](#make-the-app-port-reachable-from-other-devices). |
| `TENDO_HOST_PORT` | `8080` | Host port for the app's HTTP port (HTTPS instead when `compose.tls.yaml` is enabled), on `TENDO_HOST_IP`. Match `TENDO_PUBLIC_URL`. |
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
| `TENDO_SMTP_ENABLED` | `false` | Exactly `true` or `false`; empty means `false`, any other value stops startup. When `false`, the other `TENDO_SMTP_*` settings are not read. See [Email (SMTP)](#email-smtp). |
| `TENDO_SMTP_HOST` | Required when SMTP enabled | Mail server host name or IP literal, without scheme, port or credentials. |
| `TENDO_SMTP_PORT` | `587` | Mail server port, 1–65535. |
| `TENDO_SMTP_SECURITY` | `starttls` | `starttls`, `tls` (implicit TLS, usually port 465) or `none` (unencrypted, for a trusted internal relay only). See [Email (SMTP)](#email-smtp). |
| `TENDO_SMTP_USERNAME` | Empty; no authentication | Login name for `AUTH PLAIN`. Set together with exactly one password source. Refused with `none`. |
| `TENDO_SMTP_PASSWORD` | Empty | Password for `TENDO_SMTP_USERNAME`. Keep it in a `0600` `.env` or use the file variable instead. Never log or commit it. |
| `TENDO_SMTP_PASSWORD_FILE` | Empty | Path of a readable, nonempty secret file holding the password, mounted read-only into the app container (for example `/run/secrets/smtp_password`), like [`TENDO_OIDC_CLIENT_SECRET_FILE`](oidc.md). Mutually exclusive with `TENDO_SMTP_PASSWORD`. |
| `TENDO_SMTP_FROM_ADDRESS` | Required when SMTP enabled | Plain ASCII sender address of at most 254 bytes, for example `tendo@example.com`. No display name. |
| `TENDO_SMTP_FROM_NAME` | `Tendo` | Display name for the sender: printable, at most 80 bytes. |
| `TENDO_TOKEN_DIGEST` | Empty; `sha256` | Digest algorithm for stored application tokens: empty or `sha256`, or `sha3-256`. Any other value stops startup without echoing it. While it is changed, tokens stored under the other algorithm do not work; see [Switch the token digest algorithm](#switch-the-token-digest-algorithm). |
| `TENDO_MCP_ENABLED` | `false`; MCP off | Exactly `true` or `false`; empty means `false`, any other value stops startup. `true` serves the MCP endpoint `/mcp` and its OAuth routes, and requires an HTTPS `TENDO_PUBLIC_URL` or a loopback HTTP origin. See [AI apps (MCP)](#ai-apps-mcp) below. Setting it back to `false` hides the MCP endpoint and its OAuth and consent routes at once (404) without deleting grants; unexpired grants work again if it is re-enabled. Users can still see and disconnect their apps under **Connected apps** in **Account settings** while it is `false`. |
| `DATABASE_URL` | Compose constructs it | Restricted runtime connection as role `tendo`; used for normal requests. Compose uses `sslmode=disable` on its private bridge. |
| `TENDO_DATABASE_ADMIN_URL` | Compose constructs it from `POSTGRES_PASSWORD`; not an `.env` setting | Privileged connection used only during startup to create or validate the restricted role and apply migrations. Compose sets it automatically; do not add it to `.env`. It must name the same host, port and database as `DATABASE_URL` with a different user, so an override pointing Tendo at another PostgreSQL server must change both URLs. The app closes this connection before serving; in inline `.env` mode the password stays in the container environment for its lifetime, and in secret-file mode it stays in the mounted admin password file (see the security note below). |
| `TENDO_LISTEN_ADDR` | Compose sets `0.0.0.0:8080` | Container HTTP bind address; process defaults to `:8080` outside Compose. |

## Keep credentials in separate files

Compose can read the database passwords and the setup code from files instead of `.env`. Use this when `.env` should not hold live secrets, for example when it is copied around or shown on screen. The overlay `deploy/compose.secrets.yaml` keeps exactly two services. Download it from the same release tag as your `compose.yaml`, next to it:

```sh
curl -fsSLO https://raw.githubusercontent.com/bigtcze/tendo/vX.Y.Z/deploy/compose.secrets.yaml
```

Replace `vX.Y.Z` with your `TENDO_VERSION` tag (use `main` only for a development checkout). Create the secrets directory with mode `0700` and the files:

```sh
mkdir -m 700 secrets
openssl rand -hex 32 > secrets/postgres_password
openssl rand -hex 32 > secrets/tendo_database_password
: > secrets/setup_token
chmod 444 secrets/postgres_password secrets/tendo_database_password secrets/setup_token
```

The app runs as a non-root user inside its container, so the files are mode `0444` and the directory `0700` keeps them private on the host. The setup code file may be empty (setup disabled) and each file must exist. Each password file's content is used without its final newline.

Files stay `0444`, so the owner cannot write to them directly. To change any file, use this pattern: `chmod 644 FILE && printf '%s' "$VALUE" > FILE && chmod 444 FILE`. The same pattern sets the setup code, and emptying it afterwards is `chmod 644 secrets/setup_token && : > secrets/setup_token && chmod 444 secrets/setup_token`.

Then point `.env` at the files and clear the inline values:

```text
COMPOSE_FILE=compose.yaml:compose.secrets.yaml
TENDO_SECRETS_DIR=./secrets
POSTGRES_PASSWORD=
TENDO_DATABASE_PASSWORD=
TENDO_SETUP_TOKEN=
```

Compose reads `COMPOSE_FILE` from `.env`, so every later `docker compose` command in that directory uses the overlay. Apply it with `docker compose up -d --wait`. The data volume is unchanged: this only changes where the same passwords come from. To migrate an installation that already runs, first copy the current values of `POSTGRES_PASSWORD` and `TENDO_DATABASE_PASSWORD` into the files unchanged, then clear them in `.env` as above. Do not rotate a password while moving it.

Keep both inline values empty. If one is still set together with its file, Tendo refuses to start and names the variable, never the value; the PostgreSQL image refuses the same conflict for `POSTGRES_PASSWORD`. To go back to inline `.env` mode, remove the `COMPOSE_FILE` line, write the values back into `.env`, and run `docker compose up -d --wait`.

## Rotate credentials

A password is changed in two places: inside PostgreSQL, where the role's stored password lives, and in `.env` or its secret file, where the next start reads it. Tendo never rewrites a role password, and PostgreSQL reads `POSTGRES_PASSWORD` only when the data volume is first created. Changing the value alone therefore locks the app out with `database serving connection failed` or `database administrator connection failed`. Rotation keeps all data, leaves the roles' privileges unchanged, and is done by an operator in this order.

### Rotate database passwords

Rotate `TENDO_DATABASE_PASSWORD` (the restricted `tendo` role) and `POSTGRES_PASSWORD` (the `postgres` superuser) separately or together. Run every command from the directory with `compose.yaml` and `.env`. The commands below print nothing secret, and the new password passes to PostgreSQL through stdin, never through a process argument or the server log.

1. Create the new values, for example `NEW_TENDO=$(openssl rand -hex 32)` and `NEW_POSTGRES=$(openssl rand -hex 32)`, and keep them in a private place until the last step.
2. Stop the app so nothing connects during the change: `docker compose stop app`.
3. Change the role password inside PostgreSQL over the container's local socket. For the restricted role:

   ```sh
   printf '%s\n%s\n' "$NEW_TENDO" "$NEW_TENDO" | docker compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d tendo -c '\password tendo'
   ```

   For the superuser, use `\password postgres` and `NEW_POSTGRES` instead. `\password` asks for the password twice on standard input and sends only its hash, so the plaintext never reaches the server log.
4. Write the new values where Compose reads them: in `.env` (`TENDO_DATABASE_PASSWORD=` and `POSTGRES_PASSWORD=`), or in the secret files with the [file-change pattern](#keep-credentials-in-separate-files): `chmod 644 secrets/tendo_database_password && printf '%s' "$NEW_TENDO" > secrets/tendo_database_password && chmod 444 secrets/tendo_database_password`, and the same for `secrets/postgres_password` with `$NEW_POSTGRES`.
5. Start again: `docker compose up -d --wait`. Compose starts (or recreates) the app, and recreates the postgres container too if its environment changed. Then check `curl --fail --show-error http://localhost:8080/health/ready`.

The data, the role's privileges and the migration ledger do not change. If a step fails after step 3, the database already has the new password and `.env` still has the old one: write the new value to `.env` or the file, then run step 5. If you stop before step 3, nothing has changed. Keep the old values until the app is healthy again, then discard them.

### Rotate the setup code

The setup code only matters before the first administrator exists; after setup, leave it empty. To replace a code that has not been used, change `TENDO_SETUP_TOKEN` in `.env` (for example `sed -i "s|^TENDO_SETUP_TOKEN=.*|TENDO_SETUP_TOKEN=$(openssl rand -base64 32)|" .env`) or, in secret-file mode, write a new value to `secrets/setup_token` with the [file-change pattern](#keep-credentials-in-separate-files) (`chmod 644 secrets/setup_token && printf '%s' "$NEW" > secrets/setup_token && chmod 444 secrets/setup_token`). Then recreate the app with `docker compose up -d --force-recreate --wait app`. A restart alone does not read changed `.env` or file content. Do not rotate database passwords for this.

### Rotate the OIDC client secret

Create a new client secret at the identity provider, then update `TENDO_OIDC_CLIENT_SECRET` in `.env` (or the secret file from the [OIDC guide](oidc.md)) and run `docker compose up -d --force-recreate --wait app`. Revoke the old secret at the provider once Tendo is healthy again.

## Serve HTTPS between the proxy and Tendo (optional)

By default Tendo serves plain HTTP, and the reverse proxy terminates TLS for clients. This optional mode also encrypts the hop from the proxy to Tendo. It is off unless you enable it; the base `compose.yaml` is unchanged.

1. Put a certificate chain and its private key in one directory, for example `./tls`: `tls.crt` (PEM chain, leaf first) and `tls.key` (PEM private key matching the leaf).
2. The leaf must be valid now, allow server authentication (its extended key usage, if present, must include `serverAuth` or `anyExtendedKeyUsage`), and carry a DNS or IP subject alternative name; the health probe verifies by its first DNS name, or its first IP when it has no DNS name. The shipped upstream-TLS proxy configs verify the leaf against the name `app`, so use `DNS:app` for them.
3. Download the overlay from the same release tag as your `compose.yaml`, next to it, then set it in `.env`. Releases before the first one that includes it do not have it (use `main` only for a development checkout):

   ```sh
   curl -fsSLO https://raw.githubusercontent.com/bigtcze/tendo/vX.Y.Z/deploy/compose.tls.yaml
   ```

   Then set `COMPOSE_FILE=compose.yaml:compose.tls.yaml` and `TENDO_TLS_DIR=./tls` in `.env`.
4. Make the key readable by the container user (UID 65532) and no broader: for example `chmod 0444 tls/tls.key` on a directory only you can read, or a key owned by that UID with mode `0400`. Keep the directory itself private.
5. Recreate the app: `docker compose up -d --wait app`. Compose mounts `tls.crt` and `tls.key` read-only, one file each, so the rest of the directory stays out of the container.

Behavior:

- **Fail closed.** Setting only one of `TENDO_TLS_CERT_FILE` and `TENDO_TLS_KEY_FILE`, an unreadable or missing file, a mismatched pair, an expired leaf, or a leaf without a DNS or IP name stops startup before any listener opens. Error messages name the variables, never paths, PEM content or key material.
- **Missing files.** The overlay mounts each file with `create_host_path: false`, so Compose refuses to start when `tls.crt` or `tls.key` is missing from `TENDO_TLS_DIR` (`bind source path does not exist`) instead of creating an empty root-owned directory there. Compose stops before the app starts.
- **Published port speaks HTTPS.** The app's published port (`TENDO_HOST_IP` and `TENDO_HOST_PORT`) serves only TLS once enabled, so the proxy must connect with HTTPS. Plain HTTP to that port gets Go's fixed "Client sent an HTTP request to an HTTPS server" refusal, never a Tendo response.
- **Healthcheck.** The Compose healthcheck probes `/health/ready` over HTTPS and verifies the certificate chain against the configured certificate itself, under the leaf's name. An untrusted or mismatched certificate fails the probe.
- **Unchanged settings.** `TENDO_PUBLIC_URL` stays the external origin the browser uses, and `TENDO_TRUSTED_PROXY_CIDRS` stays the proxy peer list. Enabling HTTPS changes neither. With an https `TENDO_PUBLIC_URL`, a direct client on the app port gets 421 for the canonical origin, over HTTPS too: TLS on that port only protects the transport, and the public origin comes only from a trusted proxy's forwarded headers.
- **Rotation.** Overwrite `tls.crt` and `tls.key` in `TENDO_TLS_DIR` together, then recreate the app (`docker compose up -d --wait --force-recreate app`). The app reads both files only at startup, and each is a single bind mount, so recreating the container is the step that reloads the new pair. Rotation has not been exercised by a smoke check yet.

Proxy configuration for this mode is in [reverse proxy](reverse-proxy.md#verify-the-app-over-https-upstream-tls).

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

On startup the app connects once with the PostgreSQL administrator password in `TENDO_DATABASE_ADMIN_URL`, creates the restricted `tendo` role if it is absent (or validates it and refuses to run if it has elevated attributes or role memberships), applies pending migrations, and closes that privileged connection before opening HTTP. The role is created with a SCRAM-SHA-256 verifier computed by the app, so the `tendo` password itself is never sent to PostgreSQL and cannot appear in its server log; creating the role therefore needs an ASCII password, which the documented hexadecimal value is. Normal requests use the restricted `DATABASE_URL` role only. **Security tradeoff:** because the same long-lived app container performs this startup work, it holds the PostgreSQL administrator password even after the privileged connection closes. In inline `.env` mode the value is in the container environment and visible through `docker inspect`. In [secret-file mode](#keep-credentials-in-separate-files) it is no longer in the environment or `docker inspect`, but the admin password file stays mounted in the app container for its whole lifetime, and any code running in that container can read it. Both modes are a disclosed reduction in isolation; secret-file mode removes only the `docker inspect` exposure. This is a deliberate reduction in isolation compared with the separate, short-lived `migrate` container used before 4.0; never treat it as equivalent. Protect access to the Docker daemon and the app container accordingly. Changing `POSTGRES_PASSWORD` or `TENDO_DATABASE_PASSWORD` in `.env` or in a secret file does not by itself change the password PostgreSQL stores; follow [rotate database passwords](#rotate-database-passwords). On upgrades with an existing volume, migrations do not reset data or automatically repair old grants: follow the documented upgrade path and grant migration deliberately with administrator access if needed. See [reverse proxy deployment](reverse-proxy.md) before exposing HTTP behind TLS and [back up and restore](backup-restore.md) for data recovery. Setup creates the first administrator and household only. OIDC sign-in and account linking are optional; see the [OIDC guide](oidc.md). Household editing is not implemented.

## Email (SMTP)

The SMTP settings are validated at startup when `TENDO_SMTP_ENABLED=true`, and an invalid value stops startup and names only the variable. Tendo does not connect to the mail server while starting, and an unreachable or failing mail server does not affect startup, readiness or other requests. With email on, each person can confirm an address and send themselves a test email in [**Account settings**](../user/account.md#email-notifications). **Reminders are sent as daily digests**; see [Daily digests](#daily-digests). Invitations and password resets are still shared by link. When you switch email off, nothing is sent and saved choices are kept.

- **`starttls` (default)** connects on the port you set, usually 587, and upgrades the connection with STARTTLS. Tendo refuses to continue if the server does not offer STARTTLS, so it never sends credentials or messages in plaintext.
- **`tls`** connects with implicit TLS, usually to port 465.
- **`none`** sends without encryption and without authentication. Use it only for a relay on a network you trust completely, such as an internal mail gateway that is not reachable from outside. Credentials are refused with `none`.

TLS verifies the server certificate chain and the host name against `TENDO_SMTP_HOST`, with TLS 1.2 or newer. A failed verification is an error; Tendo never falls back to plaintext. Connections and each delivery have fixed time limits. Authentication uses `AUTH PLAIN`, which is sent only over an encrypted connection.

Give the password through a secret file, as in this example for Compose. The app runs as a non-root user (UID 65532), so make the file mode `0444` inside a `0700` directory, mount it read-only, and point `TENDO_SMTP_PASSWORD_FILE` at the container path:

```yaml
# compose.override.yaml, next to compose.yaml
services:
  app:
    volumes:
      - ./secrets/smtp_password:/run/secrets/smtp_password:ro
```

```text
TENDO_SMTP_ENABLED=true
TENDO_SMTP_HOST=smtp.example.com
TENDO_SMTP_USERNAME=tendo@example.com
TENDO_SMTP_PASSWORD_FILE=/run/secrets/smtp_password
TENDO_SMTP_FROM_ADDRESS=tendo@example.com
```

Compose loads `compose.override.yaml` automatically only when `COMPOSE_FILE` is unset. If your `.env` sets `COMPOSE_FILE` (secret-file or HTTPS mode), append `:compose.override.yaml` to it.

Recreate the app after changing these values: `docker compose up -d --force-recreate --wait app`. Error messages and logs never include the password, the file path or message content.

## Daily digests

With email on, Tendo sends each person who turned on reminders at most one digest per household per day, at 08:00 in the household's time zone. The job runs inside the app: it checks every minute and needs no extra service, cron job or queue. A household created today gets its first run the next morning.

- A digest is sent only if it has at least one item. Items, members and preferences are read again just before each send, so a removed member, a deleted account or a turned-off preference is respected.
- A temporary failure (network, TLS, authentication, a 4xx reply or a mail-stage error) is retried the same local day after 5, 15, 60 and 180 minutes, at most 5 attempts in total. A permanent rejection (a 5xx reply at recipient or data stage, or an address the mail layer refuses locally) ends that day for that person. The next day's digest is sent normally.
- Each reminder is recorded as sent so it is not repeated. Those records are kept for 30 days after their last send and then deleted.
- A missed day is never sent late. A 3-day notice whose day has passed is not sent late either.
- Delivery is at least once, not exactly once. If the mail server accepts a digest and Tendo then fails to record it (a crash, a timeout or a database failure), the digest can be sent again once its lease expires. A later scan retries only while the same household-local day is still open, with at most five attempts in total that day; each retry rechecks eligibility and what is still due, and sends nothing if nothing qualifies. After the household-local day ends, the leftover digest is closed without a send, and because the accepted send was never recorded, its attention reminders can still be due and appear again in the next day's digest. If the app stops before the mail server accepts it, the retry happens only if the same local day is still open; otherwise that day's digest is not sent.
- Logs record counts and fixed fault classes only, never addresses, titles or mail server replies.

## Login sessions

`POST /api/v1/session` creates a server-side session stored in PostgreSQL (only a digest of the cookie value is stored, SHA-256 unless [`TENDO_TOKEN_DIGEST`](#switch-the-token-digest-algorithm) selects `sha3-256`) and sets an `HttpOnly`, `SameSite=Lax`, `Path=/` cookie with no `Domain` that lasts 30 days from login; it is not renewed. The cookie policy follows the scheme of `TENDO_PUBLIC_URL`, not the scheme the app listens on: an `https://` URL uses the name `__Host-tendo_session` with `Secure`; an `http://` URL uses `tendo_session` without `Secure`. Plain HTTP is for trusted local development only; use an HTTPS public URL (through a TLS-terminating reverse proxy) for any other deployment. Login is limited to 10 attempts per client address per minute and 2 concurrent attempts, returning 429 with `Retry-After: 60`. No new environment variable is required. The migration adds the `user_sessions` table; the runtime role may select, insert, and delete sessions but not update them.

## Switch the token digest algorithm

Tendo stores only a digest of each application token: sign-in sessions, invitations, password-reset links, OIDC sign-in state, MCP codes, tokens and consent requests. `TENDO_TOKEN_DIGEST` chooses the algorithm: `sha256` (the default, used when the setting is unset or empty) or `sha3-256` (SHA3-256 from FIPS 202). No other value is accepted; an unknown value stops startup without printing it. The setting does not change passwords (Argon2id), PKCE (S256), the PostgreSQL role's SCRAM verifier, or identity-provider signature algorithms.

While the setting is in effect, a token stored under the other algorithm is not accepted. Nothing is deleted, no schema changes, and nothing runs automatically. Old-algorithm rows are not removed by the switch itself. They stay until they expire or are removed by one of the actions below, and they become usable again if you switch back or roll back while they still exist.

To switch to `sha3-256`:

1. Set `TENDO_TOKEN_DIGEST=sha3-256` in `.env`.
2. Recreate the app container, for example `docker compose up -d app`. A restart does not reread the value in the container environment.
3. Check that the app starts. Startup stops and names the setting if the value is wrong.

Consequences:

- Sign-in sessions made before the switch stop working. Each person signs in again, and the next sign-in stores a SHA3-256 digest. A session row lasts at most 30 days from sign-in.
- Pending invitations made before the switch stop working, but they still appear as pending. Select **Revoke** on each one in the **Invitations** list, and create new ones. A new password-reset link revokes the outstanding one, so reset links need no manual step.
- OIDC sign-ins that were in progress when the switch happened must be started again.
- MCP apps authorized before the switch stop working, but their grants still appear under **Connected apps**. Ask each person to disconnect the old apps and reconnect them.
- A password change or an admin password reset ends all of that person's sessions and MCP grants, whatever the algorithm. Disconnecting an app under **Connected apps** removes that app's old rows.
- Signing out with an old cookie, and revoking an old MCP token through RFC 7009, do not remove the old row while the new algorithm is active. Those rows stay until expiry or one of the removals above.

To switch back to `sha256`, unset `TENDO_TOKEN_DIGEST` or set it to `sha256`, and recreate the app container. Old SHA-256 rows that still exist work again, and SHA3-256 rows stop working. To avoid reviving any SHA-256 row, wait 90 days after you switch to `sha3-256`: that is the longest MCP grant lifetime, and no row written before the switch can outlive it. Otherwise, accept that the earlier credentials return.

**Downgrade warning.** An older Tendo release ignores `TENDO_TOKEN_DIGEST` and always uses SHA-256. If you roll back to such a release while the setting is `sha3-256`, the SHA3-256 credentials stop working and the SHA-256 rows that still exist work again. Roll back only if you accept that. Keep a backup from before the switch if you may need to return to it.
