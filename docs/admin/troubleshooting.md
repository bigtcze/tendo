# Troubleshooting

Run every command from the directory that holds Tendo's `compose.yaml` and `.env`. Start with these two:

```sh
docker compose ps -a
docker compose logs --tail 50 postgres app
```

| `docker compose ps -a` shows | Go to |
| --- | --- |
| An error instead of a list, or no containers | [Compose cannot start Tendo](#compose-cannot-start-tendo) |
| `postgres` restarting, exited or unhealthy | [PostgreSQL does not start](#postgresql-does-not-start) |
| `app` restarting or exited | [The app keeps restarting](#the-app-keeps-restarting) |
| `app` with `(health: starting)` | Wait. A large database can take minutes to migrate; Docker allows ten. |
| Both healthy | [The page does not open](#the-page-does-not-open), [sign-in problems](#sign-in-problems) or [setup problems](#setup-problems) |

**Never run `docker compose down --volumes` to repair something.** It deletes every household record.

After you change `.env`, run `docker compose up -d --wait`. The problem is solved when the command returns without an error and `docker compose ps` shows both services as healthy.

## Compose cannot start Tendo

| Message | Fix |
| --- | --- |
| `Set TENDO_PUBLIC_URL to the canonical origin` | `.env` is missing or `TENDO_PUBLIC_URL` is empty. Check that you are in the right directory. |
| `Set TENDO_SECRETS_DIR…` or `Set TENDO_TLS_DIR…` | `COMPOSE_FILE` lists an overlay, but its directory is not set in `.env`. |
| `port is already allocated` or `address already in use` | Set another `TENDO_HOST_PORT`. If people open that port directly, change it in `TENDO_PUBLIC_URL` too. |
| `bind source path does not exist` | `tls.crt` or `tls.key` is missing from `TENDO_TLS_DIR`. |

## PostgreSQL does not start

Read `docker compose logs --tail 50 postgres`.

| Message | Fix |
| --- | --- |
| `Database is uninitialized and superuser password is not specified` | The volume is new, and `POSTGRES_PASSWORD` is empty. On a new installation, set it. In secret-file mode, check that `COMPOSE_FILE` includes `compose.secrets.yaml`. **If you expected existing data,** stop: you are probably in another directory or under another project name, and Compose created a new, empty volume. |
| `there appears to be PostgreSQL data in` | See the next section. |

### PostgreSQL refuses to start after the update

The log shows `there appears to be PostgreSQL data in`. You started a release with PostgreSQL 19 on data from PostgreSQL 18. PostgreSQL stopped without changing anything. Do not move or delete files by hand.

1. Stop the stack:

   ```sh
   docker compose stop
   ```

2. Put back the `compose.yaml` of the exact release you ran before, and set the same release in `.env`. Replace `vX.Y.Z`; do not guess, because a newer release would change the database:

   ```sh
   previous=vX.Y.Z
   curl -fsSLO "https://github.com/bigtcze/tendo/releases/download/$previous/compose.yaml"
   sed -i "s|^TENDO_VERSION=.*|TENDO_VERSION=$previous|" .env
   grep '^TENDO_VERSION=' .env
   ```

   If the last command prints nothing, add the line `TENDO_VERSION=` with that release to `.env`. If you followed the update guide, `.env` in the `before-…` directory shows the version you had set.

3. Start it and check that your data is there:

   ```sh
   docker compose up -d --wait
   ```

4. Update again from the beginning with [Update Tendo](update.md#update). It leads you to the PostgreSQL steps. Write a new dump; do not use an older one.

## The app keeps restarting

Find the line with `ERROR runtime failed` in `docker compose logs --tail 20 app`. It names the setting, never its value.

### Settings

| Message | Fix |
| --- | --- |
| `TENDO_PUBLIC_URL is required` or `…must be an absolute HTTP(S) root origin` | Use the full address without a path, for example `https://tendo.example.com`. |
| `TENDO_SETUP_TOKEN must be canonical standard base64 encoding of 32 bytes` | Generate the code with `openssl rand -base64 32`, or clear it after setup. |
| `invalid TENDO_TRUSTED_PROXY_CIDRS` | Use addresses with a prefix, such as `172.29.10.10/32`, separated by commas. |
| Names `TENDO_DB_TIMEOUT` or `TENDO_SHUTDOWN_TIMEOUT` | Use whole seconds: 1 to 10, and 1 to 60. |
| `TENDO_MCP_ENABLED must be true or false` | Use exactly one of these words. |
| `TENDO_MCP_ENABLED requires an HTTPS TENDO_PUBLIC_URL or a loopback HTTP origin` | Set up [HTTPS](reverse-proxy.md), or set it to `false`. |
| `TENDO_TOKEN_DIGEST must be sha256 or sha3-256` | Use one of these, or clear the line. |
| Names `TENDO_OIDC_…` or `OIDC` | See [OIDC: the app does not start](oidc.md#the-app-does-not-start). |
| Names `TENDO_SMTP_…` | Correct it as described in the [email settings](configuration.md#email), or set `TENDO_SMTP_ENABLED=false`. |

### Database passwords

| Message | Fix |
| --- | --- |
| `DATABASE_URL has no password…` or `TENDO_DATABASE_ADMIN_URL has no password…` | `TENDO_DATABASE_PASSWORD` or `POSTGRES_PASSWORD` is empty in `.env`. Put back the original value. |
| `TENDO_DATABASE_PASSWORD_FILE must be readable, nonempty and at most 4096 bytes`, or the same for another secret file | Check that the file exists in `TENDO_SECRETS_DIR`, is not empty and has mode `444`, and that `COMPOSE_FILE` includes `compose.secrets.yaml`. |
| `DATABASE_URL must not contain a password when TENDO_DATABASE_PASSWORD_FILE is set`, or the same for the administrator | A password is set both in `.env` and in a file. In secret-file mode, clear it in `.env`. |
| `database serving connection failed` | `TENDO_DATABASE_PASSWORD` does not match the password stored in PostgreSQL. |
| `database administrator connection failed` | `POSTGRES_PASSWORD` does not match, or PostgreSQL is not healthy. |

If a password does not match, put back the original value from your private copy. If it is lost, [rotate the database passwords](configuration.md#rotate-database-passwords); this does not need the old one and keeps your data.

### HTTPS on the app port

| Message | Fix |
| --- | --- |
| `set both TENDO_TLS_CERT_FILE and TENDO_TLS_KEY_FILE or neither` | Do not set them yourself; use [`compose.tls.yaml`](configuration.md#serve-https-between-the-proxy-and-tendo-optional). |
| `TENDO_TLS_CERT_FILE must be readable` or `TENDO_TLS_KEY_FILE must be readable` | Set mode `444` on both files. |
| `…must hold a PEM certificate chain and its matching private key` | The two files do not belong together, or are not PEM files. |
| `…certificate is outside its validity period` | Renew the certificate, and check the clock of the server. |
| `…must have a DNS or IP subject alternative name` or `…must allow server authentication` | Create the certificate again as described in the guide. |

## The database is not ready

These messages mean that the app reached the database but refuses to use it. It changes nothing in that case.

| Message | Meaning and fix |
| --- | --- |
| `database schema is newer than this application` | You started an older Tendo on newer data. Start the newer release again, or [go back with a backup](update.md#go-back-to-an-earlier-version). |
| `database has a dirty migration` | A migration did not finish. Do not edit the schema or clear the flag. [Restore the latest backup](backup-restore.md#restore-onto-a-fresh-installation) into a new installation. |
| `database schema validation failed` | The schema does not match this release. Check that `TENDO_VERSION` and `compose.yaml` come from the same release. If they do, restore the latest backup. |
| `database runtime role tendo has elevated privileges or role memberships` | Someone gave the role `tendo` more rights in PostgreSQL. Take them away again, or restore a backup into a new installation. |
| `database serving role has elevated privileges or role memberships` | A custom Compose file points `DATABASE_URL` at an administrator. Use the published `compose.yaml`. |
| `DATABASE_URL role tendo password must be ASCII…` | Set `TENDO_DATABASE_PASSWORD` to a value from `openssl rand -hex 32`. |

## Readiness returns 503

`curl http://localhost:8080/health/ready` returns 503, while `/health/live` returns 200: the app runs but cannot reach PostgreSQL. Check `docker compose ps postgres`, and start it with `docker compose up -d --wait`. Readiness recovers by itself.

## The page does not open

| What you see | Check and fix |
| --- | --- |
| Connection refused on this machine | Use the port from `TENDO_HOST_PORT`. If `TENDO_HOST_IP` is set to one address, use that address instead of `localhost`. |
| Connection refused from another device | Expected by default. Set up a [reverse proxy](reverse-proxy.md). |
| "Misdirected Request" (421), without a proxy | The address differs from `TENDO_PUBLIC_URL`, for example `127.0.0.1` instead of `localhost`. Open exactly the configured address. |
| "Misdirected Request" (421), through a proxy | See below. |
| "Forbidden" (403) when you save or sign in | The page was opened at another address than `TENDO_PUBLIC_URL`, or the proxy changes the `Origin` header. |
| 502 or 504 from the proxy | The proxy cannot reach the app. Check that `app` is healthy and that both are on the same Docker network. |
| 502 (Caddy, Nginx) or 500 (Traefik) after you turned on HTTPS on the app port | The proxy still uses plain HTTP, or does not trust the certificate. Follow [verify the app over HTTPS](reverse-proxy.md#verify-the-app-over-https-upstream-tls). If `TENDO_TLS_DIR` is set but `COMPOSE_FILE` does not include `compose.tls.yaml`, the app still speaks plain HTTP. |

For a 421 through a proxy, compare the address of the proxy with the one Tendo trusts:

```sh
docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' "$(docker compose ps -q proxy)"
grep -E '^TENDO_(PUBLIC_URL|TRUSTED_PROXY_CIDRS)=' .env
```

The proxy's address must be in `TENDO_TRUSTED_PROXY_CIDRS`, and `TENDO_PUBLIC_URL` must be the exact public address. If both are right, the proxy does not send the [required headers](reverse-proxy.md#trust-boundary). A proxy installed directly on the host [does not work](reverse-proxy.md#before-you-start).

## Setup problems

| What you see | Fix |
| --- | --- |
| "Initial setup is closed." | The setup code is empty. [Set a new one](configuration.md#rotate-the-setup-code). |
| "That setup code isn’t right." | Copy the whole code, including the final `=`. If you changed it, recreate the app with `docker compose up -d --force-recreate --wait app`. |
| The sign-in screen appears instead of setup | Setup has already run. Sign in with the account created then. |
| "Too many attempts. Try again in a moment." | Wait one minute. |

## Sign-in problems

| What you see | Fix |
| --- | --- |
| "Incorrect username or password." | Check the username; it is lowercase. A household administrator can send a [reset link](../user/household-members.md#reset-a-password-administrators). If nobody can sign in, [set a password from the host](#restore-a-forgotten-password-from-the-host). |
| The right password is always refused | If `docker compose logs app` shows `fault=password_hash_integrity_fault`, the stored password is damaged. [Set a new one from the host](#restore-a-forgotten-password-from-the-host). |
| "Too many sign-in attempts." | Wait one minute. |
| Signed out after some weeks | Expected. A session lasts 30 days. |
| Sign-in works on `localhost` but not through your domain | Set `TENDO_PUBLIC_URL` to the `https://` address of the domain. |
| "Join a household by invitation" | Ask a household administrator for an [invitation link](../user/household-members.md). |
| A problem with **Sign in with …** | See [OIDC troubleshooting](oidc.md#sign-in-does-not-work). |

### Restore a forgotten password from the host

This sets a new password for an account that already has one. **It signs that account out everywhere, disconnects its AI apps and cancels its reset link.** You need a terminal on the server.

1. Run the command with the account's username:

   ```sh
   docker compose exec app /tendo users set-password --login <username>
   ```

2. Type the new password twice, 15 to 128 characters. Nothing is shown while you type. The password cannot be given as an argument or through a pipe, so that it is never recorded.
3. The command confirms the change. Sign in with the new password.

An account that signs in only through an identity provider has no password, and the command refuses it. Recover its access at the provider.

### No instance administrator

The instance administrator, called installation administrator in the app, manages the whole installation in the Admin center. The account that ran first-time setup gets this role. After an update from 4.x or older, Tendo assigns it only if it can tell for certain which account that was. Otherwise everything else works, and the app logs at every start:

```text
no instance administrator is configured; run `tendo instance-admin grant --login <login>` inside the app container
```

1. Choose the person and run:

   ```sh
   docker compose exec app /tendo instance-admin grant --login <username>
   ```

   It prints `granted instance administrator to <username>`. `setup is not complete` means that first-time setup has not run yet.

2. The person reloads Tendo and sees **Admin center** in the navigation.

The role does not give access to the data of any household.

## An AI app cannot connect

| What you see | Fix |
| --- | --- |
| The server is not found, or `/mcp` returns 404 | Set `TENDO_MCP_ENABLED=true`; see [AI apps](configuration.md#ai-apps-mcp). |
| 421, or the app cannot find the sign-in page | The server address in the app must be exactly `TENDO_PUBLIC_URL` followed by `/mcp`. |
| "Can’t connect this app": too many attempts | Wait one minute. |
| "Can’t connect this app": not registered, or the return address does not match | Remove Tendo from the AI app and add it again. |
| "Can’t connect this app": the app sent a request Tendo cannot use | Check the server address in the app. |
| "This request is no longer valid" | A request lasts 5 minutes. Start again in the AI app and finish in the same browser. |
| 401 after it worked before | The connection has ended: it was disconnected, unused for 30 days, 90 days old, the account's password changed, or the app reused an old token. Connect it again. |
| 403 `insufficient_scope` | The app was approved with less access than it needs. Connect it again and approve the wider access. |
| `the token does not grant the scope this tool requires` | The person's or the installation's AI app settings do not allow it. An installation administrator can check **AI apps** in the Admin center. |

## Getting help

Open an issue on [GitHub](https://github.com/bigtcze/tendo/issues) with the output of these commands:

```sh
grep '^TENDO_VERSION=' .env
docker compose images
docker compose ps -a
docker compose logs --tail 100 postgres app
```

Logs contain no passwords, setup codes or invitation links. Remove your domain name if you prefer. **Never attach `.env`, secret files or a backup.** Report security problems privately as described in the [security policy](../../.github/SECURITY.md).
