# Troubleshooting

Run every command from the directory that holds Tendo's `compose.yaml` and `.env`. Start with these two:

```sh
docker compose ps -a
docker compose logs --tail 50 postgres app
```

The deployment has exactly two services, `postgres` and `app`; there is no `migrate` container. The app writes one line per request and one `ERROR runtime failed error="…"` line when it cannot start. Logs never contain passwords, setup codes, cookies, or invitation links.

## Compose cannot start Tendo

- **An error asks you to set `TENDO_PUBLIC_URL`:** check that `.env` exists next to `compose.yaml` and that the value is not empty.
- **`POSTGRES_PASSWORD` or `TENDO_DATABASE_PASSWORD` is missing:** Compose no longer stops on these, so the failure comes from the containers. The symptoms, checks and fixes are listed in the entries below. On an existing installation, restore the original database passwords instead of generating new ones; to change a password on purpose, follow [rotate database passwords](configuration.md#rotate-database-passwords).
- **The port is already allocated:** choose a free `TENDO_HOST_PORT` in `.env`. If you use the local `http://localhost:…` address, change the port in `TENDO_PUBLIC_URL` too. Then run `docker compose up -d --wait`.
- **PostgreSQL is unhealthy or exits:** read `docker compose logs --tail 50 postgres`. Keep the data volume while you investigate; never use `docker compose down --volumes` as a repair step.
- **`TENDO_SECRETS_DIR` is set but the secret-file overlay is not used:**
  - Symptom: on an existing installation the app exits and `docker compose logs --tail 20 app` shows `TENDO_DATABASE_PASSWORD_FILE must be readable, nonempty and at most 4096 bytes`. On a new installation `postgres` keeps restarting with `Database is uninitialized and superuser password is not specified`, and the app never starts because it waits for PostgreSQL to become healthy.
  - Check: `COMPOSE_FILE` in `.env` must be `compose.yaml:compose.secrets.yaml`. Without it, nothing is mounted at `/run/secrets`.
  - Fix: remove `TENDO_SECRETS_DIR` from `.env` to return to inline mode and set the passwords there, or add `compose.secrets.yaml` to `COMPOSE_FILE`. Then run `docker compose up -d --wait`. Keep the data volume.
- **A password is missing from `.env` (inline mode), and the containers fail instead of Compose:**
  - Symptom, new volume: `docker compose logs --tail 20 postgres` shows `Database is uninitialized and superuser password is not specified`. `app` stays `created`, because it waits for PostgreSQL to become healthy. This means `POSTGRES_PASSWORD` is empty.
  - Symptom, existing volume: `docker compose logs --tail 20 app` shows `ERROR runtime failed error="DATABASE_URL has no password: set TENDO_DATABASE_PASSWORD in .env or use secret-file mode (TENDO_SECRETS_DIR)"`, or the same text for `TENDO_DATABASE_ADMIN_URL` and `POSTGRES_PASSWORD`. The message names the variable, never its value.
  - Check: open `.env` and confirm the named variable has a value (`grep -c '^POSTGRES_PASSWORD=.\+' .env`, and the same for `TENDO_DATABASE_PASSWORD`, should print `1`). Do not print the values in a shared terminal.
  - Fix: set the missing value to the password the volume was created with, then run `docker compose up -d --wait`. Do not generate a new one on an existing installation. If the password is lost, follow [rotate database passwords](configuration.md#rotate-database-passwords) after the stack is running with a value you set.

## PostgreSQL refuses to start after the update

`docker compose logs --tail 50 postgres` shows `in 18+, these Docker images are configured to store database data in a format which is compatible with "pg_ctlcluster"` followed by `there appears to be PostgreSQL data in`. The release you started runs PostgreSQL 19, but the volume still holds PostgreSQL 18 data. PostgreSQL stops without changing anything, so the app never starts.

Do not run `docker compose down --volumes`, and do not delete or move files by hand. The refusal changed nothing, so the PostgreSQL 18 data is intact:

1. Stop the stack: `docker compose stop`.
2. Restore the previous release's `compose.yaml` (`download/<previous tag>`, as in [Update](update.md#update) step 2). Set `TENDO_VERSION` in `.env` to that release's exact tag, for example `v5.0.0`, not `latest`, then run `docker compose up -d --wait`. PostgreSQL 18 starts on its untouched data. The empty PostgreSQL 19 directory that the refusal may have left in the volume is ignored by PostgreSQL 18.
3. Follow [Updating from PostgreSQL 18 to 19](update.md#updating-from-postgresql-18-to-19) from its step 1, with the new release's `compose.yaml`. Take a new backup there: an older dump is not the state of your data now.

## The app keeps restarting

`docker compose ps -a` shows `app` as `Restarting`. Find the reason in `docker compose logs --tail 20 app`:

| Log message | Fix |
| --- | --- |
| `TENDO_PUBLIC_URL is required` or `TENDO_PUBLIC_URL must be an absolute HTTP(S) root origin` | Set the full address people open, with scheme and no path, for example `http://localhost:8080` or `https://tendo.example.com`. |
| `TENDO_SETUP_TOKEN must be canonical standard base64 encoding of 32 bytes` | Generate the code with `openssl rand -base64 32`, or leave the value empty after setup. |
| `invalid TENDO_TRUSTED_PROXY_CIDRS` | Use comma-separated CIDRs such as `172.29.0.10/32`; see [reverse proxy](reverse-proxy.md). |
| A message naming `TENDO_DB_TIMEOUT` or `TENDO_SHUTDOWN_TIMEOUT` | Use whole seconds: 1–10 for the database timeout, 1–60 for shutdown. |
| A message naming `TENDO_OIDC_…` | See the [OIDC troubleshooting table](oidc.md#troubleshooting). Leave `TENDO_OIDC_ISSUER` and the other OIDC settings empty to switch OIDC off. |
| `TENDO_MCP_ENABLED must be true or false` or `TENDO_MCP_ENABLED requires an HTTPS TENDO_PUBLIC_URL or a loopback HTTP origin` | Use exactly `true` or `false`. For `true`, see [an AI app cannot connect](#an-ai-app-cannot-connect). |
| `database schema validation failed` | See [the database is not ready](#the-database-is-not-ready) below. |
| `set both TENDO_TLS_CERT_FILE and TENDO_TLS_KEY_FILE or neither`, `TENDO_TLS_CERT_FILE and TENDO_TLS_KEY_FILE must hold a PEM certificate chain and its matching private key`, `TENDO_TLS_CERT_FILE must be readable`, `TENDO_TLS_KEY_FILE must be readable`, `TENDO_TLS_CERT_FILE certificate is outside its validity period`, or `TENDO_TLS_CERT_FILE certificate must have a DNS or IP subject alternative name`, or `TENDO_TLS_CERT_FILE certificate must allow server authentication` | The opt-in HTTPS settings are incomplete or wrong. Set both files through `compose.tls.yaml` with `TENDO_TLS_DIR`, make the key readable by UID 65532, renew the certificate if it has expired, and issue the leaf with `serverAuth` in its extended key usage (or none). The shipped upstream-TLS proxy configs verify the name `app`, so the leaf needs `DNS:app`. Compose itself refuses a missing `tls.crt` or `tls.key` in `TENDO_TLS_DIR` with `bind source path does not exist`. See [HTTPS between the proxy and Tendo](configuration.md#serve-https-between-the-proxy-and-tendo-optional). |
| `TENDO_TLS_DIR` is set but `compose.tls.yaml` is not in `COMPOSE_FILE` | Nothing happens: the overlay is the only thing that mounts the certificate and key. The app still serves plain HTTP, and an upstream-TLS proxy then fails with a TLS handshake error, shown as 502 (Caddy, Nginx) or 500 (Traefik) on `/health/ready`. Add `compose.tls.yaml` to `COMPOSE_FILE` (`compose.yaml:compose.tls.yaml`), or switch the proxy back to its plain-HTTP config. |
| The proxy returns 502 (Caddy, Nginx) or 500 (Traefik) on `/health/ready` after enabling HTTPS | The proxy does not trust the app certificate. Use the `*.upstream-tls*` proxy config, mount the CA that signed the leaf at `/certs/tendo-app-ca.crt`, and make the leaf name `app`. See [Verify the app over HTTPS](reverse-proxy.md#verify-the-app-over-https-upstream-tls). |
| `database administrator connection failed` | The app could not connect as the PostgreSQL administrator during startup. Check that `postgres` is healthy and that `POSTGRES_PASSWORD` still matches the value the data volume was created with. |
| `database runtime role tendo has elevated privileges or role memberships` | The restricted role was changed outside Tendo. Remove the elevated attributes or role memberships, or restore a backup. |
| `DATABASE_URL role tendo password must be ASCII without NUL characters to create the role` | A custom `DATABASE_URL` carries a non-ASCII password. Set `TENDO_DATABASE_PASSWORD` to a hexadecimal value, for example from `openssl rand -hex 32`, before the role is first created. |
| `database serving connection failed` | The app could not sign in as the restricted `tendo` role. `TENDO_DATABASE_PASSWORD` in `.env` or its secret file most likely no longer matches the password stored in PostgreSQL; Tendo never rewrites it. Restore the original value from your private copy, or if you changed it deliberately, follow [rotate database passwords](configuration.md#rotate-database-passwords). |
| `database serving role has elevated privileges or role memberships` | `DATABASE_URL` does not name the restricted `tendo` role, for example because a custom Compose override points it at the administrator. Restore the published `compose.yaml` environment. |

After fixing `.env`, apply it with `docker compose up -d --wait`.

## The database is not ready

The app logs `database schema validation failed` when it cannot use the database. The app prepares the database during startup, before it opens HTTP, so read `docker compose logs app`; there is no separate migration container. Check, in order:

1. **Did startup finish?** `docker compose ps` shows the app with `(health: starting)` while it bootstraps, then `(healthy)`. If it exits or keeps restarting, read `docker compose logs --tail 50 app`.
2. **Did the database passwords change?** PostgreSQL keeps the passwords from when its data volume was first created. If `POSTGRES_PASSWORD` or `TENDO_DATABASE_PASSWORD` in `.env` or the secret files no longer match, the app cannot sign in to the database. Restore the original values from your private copy, or rotate them as described in [rotate database passwords](configuration.md#rotate-database-passwords).
3. **Did the administrator connection fail?** `database administrator connection failed` means the app could not connect as the PostgreSQL administrator to create the runtime role or migrate. Check `docker compose ps postgres` and `POSTGRES_PASSWORD`.
4. **Is the database schema newer than the app supports?** After going back to an older Tendo across a schema change, startup logs `database schema is newer than this application`. Return to the newer Tendo, or restore a backup that matches the older version; see [update](update.md#go-back-to-an-earlier-version).
5. **Does startup report `database has a dirty migration`?** Tendo refuses to use this database and never repairs it silently. Do not clear migration flags or edit the schema by hand. Restore your latest backup into a fresh installation; see [back up and restore](backup-restore.md).
6. **Does startup report an elevated or connected runtime role?** `database runtime role tendo has elevated privileges or role memberships` or `database serving role has elevated privileges or role memberships` means the restricted role or `DATABASE_URL` was changed outside the published setup. Revert the change, or restore a backup.

## Readiness returns 503

`curl http://localhost:8080/health/ready` returns HTTP 503 while `/health/live` returns 200. The app runs but cannot reach PostgreSQL, or it is shutting down. Check `docker compose ps postgres`; start it with `docker compose up -d --wait`. Readiness recovers by itself once PostgreSQL answers.

## The page does not open

- **Connection refused at `http://localhost:8080`:** check that `app` is running and healthy. If you changed `TENDO_HOST_PORT`, use that port. By default the app listens only on this machine; other devices need a reverse proxy or the [`TENDO_HOST_IP` opt-in](configuration.md#make-the-app-port-reachable-from-other-devices). If you set `TENDO_HOST_IP` to one interface address, use that address instead of `localhost`.
- **"Misdirected Request" (421):** the address in the browser does not match `TENDO_PUBLIC_URL`, for example `http://127.0.0.1:8080` instead of `http://localhost:8080`. Open exactly that address, or change `TENDO_PUBLIC_URL` and recreate the app. Behind a proxy, also check `TENDO_TRUSTED_PROXY_CIDRS` and the forwarded headers; see [reverse proxy](reverse-proxy.md).
- **Saving or signing in fails with "Forbidden" (403):** the request came from a page whose origin is not `TENDO_PUBLIC_URL`, for example a bookmark to another address or a proxy that rewrites `Origin`. Open Tendo at exactly `TENDO_PUBLIC_URL`.

## Setup problems

| What you see | Fix |
| --- | --- |
| "First-time setup is closed." | `TENDO_SETUP_TOKEN` is empty. Set only that value, for example `sed -i "s\|^TENDO_SETUP_TOKEN=.*\|TENDO_SETUP_TOKEN=$(openssl rand -base64 32)\|" .env`. Do not generate new database passwords. Then run `docker compose up -d --force-recreate --wait app`; a restart alone does not read `.env`. |
| "That setup code isn’t right." | Show the code again with `grep '^TENDO_SETUP_TOKEN=' .env \| cut -d= -f2-` and paste all of it, including the final `=`. If you edited `.env` after starting, recreate the app as above. |
| The sign-in screen appears instead of setup | Setup already ran. Sign in with the administrator account. Setup cannot run a second time on the same database. |
| "Too many attempts. Try again in a moment." | Wait one minute and try again. |

## Sign-in problems

| What you see | Fix |
| --- | --- |
| "That username or password isn’t right." | Check the username (lowercase). An administrator can send a member with a password a one-time reset link from **Members**; see [household members](../user/household-members.md#reset-a-password-administrators). An administrator cannot reset their own password, so when nobody can sign in an operator with host access sets a new password; see [restore a forgotten password from the host](#restore-a-forgotten-password-from-the-host). If the correct password is always refused, check `docker compose logs app` for an error-level `http request` line with `fault=password_hash_integrity_fault`: the stored password record is damaged. Restore your latest backup; see [back up and restore](backup-restore.md). |
| "There have been too many sign-in attempts." | Sign-in allows 10 attempts per minute from one address. Wait one minute. |
| You are signed out after some weeks | Sessions last 30 days and then end. Sign in again. |
| Sign-in works on `http://localhost` but not through your domain | `TENDO_PUBLIC_URL` must be the HTTPS address of your domain. With an `https://` address the session cookie is marked `Secure` and is sent only over HTTPS. |
| "Your account isn’t part of a household yet." | The account exists but has no household. Ask an administrator for an invite link; see [household members](../user/household-members.md). |

For problems with **Sign in with …**, see the [OIDC troubleshooting table](oidc.md#troubleshooting).

## An AI app cannot connect

- **The app reports that the server was not found, or gets 404 from `/mcp`:** `TENDO_MCP_ENABLED` is not `true`. Set it in `.env` and recreate the app with `docker compose up -d --wait`; see [AI apps (MCP)](configuration.md#ai-apps-mcp).
- **Tendo keeps restarting and logs `TENDO_MCP_ENABLED requires an HTTPS TENDO_PUBLIC_URL or a loopback HTTP origin`:** MCP sends access tokens, so it needs an `https://` `TENDO_PUBLIC_URL`, or a loopback address such as `http://localhost:…` for use on this machine only. Set `TENDO_PUBLIC_URL` to your HTTPS address behind the reverse proxy, or set `TENDO_MCP_ENABLED=false`, then run `docker compose up -d --wait`.
- **The app gets 421 or cannot finish discovery:** the app must use exactly `TENDO_PUBLIC_URL` followed by `/mcp`. Another host name, IP address or port for the same server is refused.
- **The browser shows "Can’t connect this app":** the sentence under the heading names the cause. "Too many connection attempts" clears after a minute. For "not registered … or its return address does not match", remove Tendo from the app and add it again so it registers afresh; an app that registered but never connected is forgotten after 24 hours. For "The app sent a request Tendo cannot use", check that the app's server address is exactly `TENDO_PUBLIC_URL` followed by `/mcp`.
- **The browser shows "This request is no longer valid":** the request lasted 5 minutes or was already answered. Start again in the app, and finish in the same browser.
- **The app connected earlier and now gets 401:** its connection ended. Any of these ends it:
  - it was disconnected under **Connected apps**;
  - it reached its 90-day end, or went 30 days without use;
  - the account's password was changed or reset;
  - the app presented an old refresh token again, which ends the whole connection as a safeguard.

  A connection that was disconnected, revoked or reached its 90-day end is no longer listed under **Connected apps**; one that lapsed after 30 days without use stays listed until its end date and can be disconnected there. Connect the app again from the app.
- **The app gets 403 `insufficient_scope`:** it was connected with less access than the tool it called needs, for example read-only access for a tool that changes items. The response names the access to request; connect the app again from the app and approve the wider access. If the person's or the administrator's MCP settings do not allow that access, there is no 403: the call returns the tool error "the token does not grant the scope this tool requires".

## Restore a forgotten password from the host

When nobody can sign in, an operator with access to the server can set a new local password for one account. Run it inside the running app container from the directory that holds `compose.yaml`:

```sh
docker compose exec app /tendo users set-password --login <login>
```

Use the account's sign-in name. The command asks for the new password twice on your terminal and shows nothing while you type; it refuses to read a password from a pipe, an argument or an environment variable, so the password never appears in `ps`, shell history or logs. The password must be 15–128 characters. On success it prints the login and how many signed-in sessions it revoked.

- The new password is set immediately and **every session of that account is signed out**, including other browsers and devices. The person signs in again with the new password.
- Any outstanding reset link for that account is revoked.
- Only accounts that already have a local password can be reset this way. An account that signs in only through the identity provider is refused; its access is managed by that provider. Creating a first local password for such an account is not supported here.
- An unknown login reports that no account has that login. Nothing about other accounts is revealed.
- The command uses only the restricted runtime database role, so it needs no database administrator password. Being able to run it is the same level of trust as running `docker compose exec` or having SSH access to the host.
- The command needs an interactive terminal. It cannot be scripted with a password, which is deliberate: automation would have to put the secret somewhere it can be recorded.

Each successful run writes one log line with the account's user ID and the number of revoked sessions, never the password. Read it with `docker compose logs --tail 20 app` if you need to confirm what happened.

## No instance administrator

The instance administrator manages the whole installation, separately from the administrator role inside a household. First-time setup makes the account it creates the instance administrator. When you update from 4.x or earlier, Tendo makes the account that ran first-time setup the instance administrator, but only when it can prove which account that was: one household, one account created together with it during setup, and that account's password was never reset and it is still an administrator of the household. Otherwise the update grants nobody, keeps everything else working, and the app logs this warning at every start:

```text
no instance administrator is configured; run `tendo instance-admin grant --login <login>` inside the app container
```

Choose the person who should administer the installation and grant it from the directory that holds `compose.yaml`:

```sh
docker compose exec app /tendo instance-admin grant --login <login>
```

Use the account's sign-in name. Running it again for the same account changes nothing. The command only works after first-time setup. Granting it does not give access to any household's data.

## Getting help

When you report a problem, include the Tendo version (`TENDO_VERSION` from `.env`; a value of `v2` means the 2.x line), the output of `docker compose images app`, `docker compose ps -a`, and the relevant `docker compose logs` lines. Remove your domain name if you prefer; logs contain no secrets, but do not attach your `.env`.
