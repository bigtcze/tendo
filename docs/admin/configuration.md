# Configuration

This page lists every setting, followed by the optional procedures that need more than one line in `.env`. To install Tendo for the first time, follow [install](install.md).

## Change a setting

Settings live in `.env`, next to `compose.yaml`. Run every command from that directory.

1. Edit the line in `.env`. If the setting is not there, add it. Keep one line per setting, and keep the file private with `chmod 600 .env`.
2. Apply the change. A plain `docker compose restart` does not read `.env`:

   ```sh
   docker compose up -d --wait
   ```

3. If the app does not become healthy, `docker compose logs --tail 20 app` names the setting that is wrong, never its value. See [troubleshooting](troubleshooting.md#the-app-keeps-restarting).

A setting works only if your release supports it. To check, look for its name in your `compose.yaml`, for example `grep TENDO_TOKEN_DIGEST compose.yaml`. If it is missing, [update](update.md) first.

## Settings

"Empty" means that the line is missing or has no value.

### Version and database

| Setting | Default | Meaning |
| --- | --- | --- |
| `TENDO_VERSION` | `latest` | The Tendo image to run, for example `v5.4.0`. Change it only together with `compose.yaml`; see [update](update.md#choose-a-version). |
| `POSTGRES_PASSWORD` | Required | Password of the PostgreSQL administrator. Generate it with `openssl rand -hex 32`. |
| `TENDO_DATABASE_PASSWORD` | Required | Password of the restricted database role that serves requests. Generate a second, different value the same way. |
| `TENDO_DB_TIMEOUT` | `2` | Seconds the readiness check waits for PostgreSQL, 1 to 10. |

PostgreSQL stores both passwords when the database is created. Changing them only in `.env` locks the app out; [rotate them](#rotate-database-passwords) instead. In [secret-file mode](#keep-credentials-in-separate-files), both stay empty.

### Address and network

| Setting | Default | Meaning |
| --- | --- | --- |
| `TENDO_PUBLIC_URL` | Required | The exact address people open: scheme, host and, if it is not the standard one, port. No path. Examples: `http://localhost:8080`, `https://tendo.example.com`. Any other address is refused with 421. With `https://`, cookies are sent only over HTTPS; use it for everything beyond this machine. |
| `TENDO_HOST_IP` | `127.0.0.1` | Host address on which the app's port is published. The default keeps it on this machine. See [the risks of changing it](#make-the-app-port-reachable-from-other-devices). |
| `TENDO_HOST_PORT` | `8080` | Host port of the app. If people open this port directly, use the same port in `TENDO_PUBLIC_URL`. |
| `TENDO_TRUSTED_PROXY_CIDRS` | Empty: trust no proxy | Address of your reverse proxy as the app sees it, for example `172.29.10.10/32`; separate several with commas. Never enter a client network. See the [trust boundary](reverse-proxy.md#trust-boundary). |
| `TENDO_TLS_DIR` | Empty: plain HTTP | Directory with `tls.crt` and `tls.key` for [HTTPS between the proxy and Tendo](#serve-https-between-the-proxy-and-tendo-optional). |

### First-time setup and running

| Setting | Default | Meaning |
| --- | --- | --- |
| `TENDO_SETUP_TOKEN` | Empty: setup is closed | One-time setup code for the first household, from `openssl rand -base64 32`. Anyone who has it can create the first administrator. Clear it after setup. |
| `TENDO_SHUTDOWN_TIMEOUT` | `10` | Seconds that running requests get to finish when the app stops, 1 to 60. |
| `TENDO_RESTART_POLICY` | `unless-stopped` | Docker restart policy of the app container. |
| `TENDO_SECRETS_DIR` | Empty: secrets are in `.env` | Directory with the secret files for [secret-file mode](#keep-credentials-in-separate-files). |
| `COMPOSE_FILE` | Empty | Read by Docker Compose, not by Tendo. Lists the Compose files to combine; see [overlays](#combine-overlays). |

### Sign-in and AI apps

| Setting | Default | Meaning |
| --- | --- | --- |
| `TENDO_OIDC_ISSUER` | Empty: off | Address of the identity provider. When it is empty, the other `TENDO_OIDC_*` settings must be empty too. See [OIDC](oidc.md). |
| `TENDO_OIDC_CLIENT_ID` | Required with OIDC | Client ID from the provider. |
| `TENDO_OIDC_CLIENT_SECRET` | Required with OIDC, unless the file is used | Client secret from the provider. |
| `TENDO_OIDC_CLIENT_SECRET_FILE` | Empty | Path inside the app container of a file with the client secret. Set only one of the two. See [client secret in a file](oidc.md#keep-the-client-secret-in-a-file). |
| `TENDO_OIDC_DISPLAY_NAME` | Required with OIDC | Name on the sign-in button, for example `Pocket ID`; at most 80 bytes. |
| `TENDO_REGISTRATION_ENABLED` | `false` | `true` opens public sign-up to anyone who can reach the URL. Each new account must create its first household before it can do anything else. An instance administrator can delete an account that never finishes this step: find it by its login under **Accounts** in the Admin center, which does not show whether an account has finished. Leave it `false` unless you want open sign-up. While it is `true`, household administrators cannot add existing accounts directly; they must use an invitation link (ADR 0029). Only exact `true` or `false` is accepted. |
| `TENDO_MCP_ENABLED` | `false` | `true` lets people [connect AI apps](#ai-apps-mcp). Needs an `https://` `TENDO_PUBLIC_URL`, or a loopback address such as `http://localhost:8080`. |
| `TENDO_TOKEN_DIGEST` | `sha256` | `sha256` or `sha3-256`. Changing it signs everyone out; see [the procedure](#switch-the-token-digest-algorithm). |

### Email

Not every release supports email: these settings work only if `grep TENDO_SMTP_ENABLED compose.yaml` finds the name. They are read only when `TENDO_SMTP_ENABLED` is `true`. See [Email (SMTP)](#email-smtp).

| Setting | Default | Meaning |
| --- | --- | --- |
| `TENDO_SMTP_ENABLED` | `false` | `true` or `false`. |
| `TENDO_SMTP_HOST` | Required | Host name or IP address of the mail server, without scheme or port. |
| `TENDO_SMTP_PORT` | `587` | Port of the mail server. |
| `TENDO_SMTP_SECURITY` | `starttls` | `starttls`, `tls` (usually port 465) or `none`. `none` is unencrypted and allows no password; use it only for a relay on a network you trust completely. |
| `TENDO_SMTP_USERNAME` | Empty: no login | Login name. Needs a password from one of the next two settings. |
| `TENDO_SMTP_PASSWORD` | Empty | Password of the mail account. |
| `TENDO_SMTP_PASSWORD_FILE` | Empty | Path inside the app container of a file with the password. Set only one of the two. |
| `TENDO_SMTP_FROM_ADDRESS` | Required | Sender address, for example `tendo@example.com`, without a name. |
| `TENDO_SMTP_FROM_NAME` | `Tendo` | Sender name; at most 80 bytes. |

### Set by Compose

`compose.yaml` and its overlays set these inside the container. Do not put them in `.env`; you need them only for a custom Compose override.

| Setting | Meaning |
| --- | --- |
| `DATABASE_URL` | Connection of the restricted role `tendo`, used for all requests. |
| `TENDO_DATABASE_ADMIN_URL` | Administrator connection, used only at startup. It must name the same host, port and database as `DATABASE_URL`, with a different user. |
| `TENDO_DATABASE_PASSWORD_FILE`, `TENDO_DATABASE_ADMIN_PASSWORD_FILE`, `TENDO_SETUP_TOKEN_FILE` | Paths of the secret files in secret-file mode. A secret that is set both here and inline stops startup. |
| `TENDO_TLS_CERT_FILE`, `TENDO_TLS_KEY_FILE` | Paths of the certificate and key when HTTPS is on. |
| `TENDO_LISTEN_ADDR` | Address the app listens on inside the container, `0.0.0.0:8080`. |

`TENDO_TEST_CLOCK_NOW` and `TENDO_TEST_CLOCK_ACK` are reserved for automated tests. Never set them.

## Database access and the administrator password

At each start, the app connects once as the PostgreSQL administrator, creates or checks the restricted role `tendo`, applies migrations, and closes that connection. All requests then use the restricted role.

The app container keeps the administrator password for as long as it runs. With secrets in `.env`, anyone who can run `docker inspect` can read it. In secret-file mode it is no longer visible there, but code running in the container can still read the file. Give access to Docker and to this directory only to people you trust with all household data, and never publish a PostgreSQL port.

## Combine overlays

The secret-file and HTTPS modes, and your own `compose.override.yaml`, are extra Compose files. Compose loads `compose.override.yaml` by itself only while `COMPOSE_FILE` is empty. As soon as you use an overlay, list every file in one line of `.env`, separated by colons, for example:

```text
COMPOSE_FILE=compose.yaml:compose.secrets.yaml:compose.tls.yaml:compose.override.yaml
```

`docker compose config --quiet` prints nothing when the files fit together. Overlays belong to a release, so replace them at every [update](update.md#update).

## Keep credentials in separate files

Use this when `.env` should not hold the database passwords and the setup code. It is available from Tendo 5.2.0. The steps move the existing passwords; they do not change them.

1. Download the overlay of the release you run:

   ```sh
   version=$(grep '^TENDO_VERSION=' .env | cut -d= -f2- | cut -d@ -f1)
   curl -fsSLO "https://raw.githubusercontent.com/bigtcze/tendo/$version/deploy/compose.secrets.yaml"
   ```

   `TENDO_VERSION` must be an exact release such as `v5.4.0`. With `latest` or `v5` the download fails; first [pin the version you run now](update.md#pin-the-version-you-run-now), and do not enter a newer one.

2. Copy the current values into files:

   ```sh
   mkdir -m 700 secrets
   grep '^POSTGRES_PASSWORD=' .env | cut -d= -f2- > secrets/postgres_password
   grep '^TENDO_DATABASE_PASSWORD=' .env | cut -d= -f2- > secrets/tendo_database_password
   grep '^TENDO_SETUP_TOKEN=' .env | cut -d= -f2- > secrets/setup_token
   chmod 444 secrets/*
   wc -c secrets/*
   ```

   Both passwords must show more than 1 byte. The setup code may be empty. The app does not run as root, so the files are readable for everyone, and the directory with mode `700` keeps other users of the host out.

3. Clear the three values in `.env` and switch the overlay on:

   ```sh
   cp -p .env .env.before-secrets
   sed -i -e 's/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=/' -e 's/^TENDO_DATABASE_PASSWORD=.*/TENDO_DATABASE_PASSWORD=/' -e 's/^TENDO_SETUP_TOKEN=.*/TENDO_SETUP_TOKEN=/' .env
   printf '%s\n' 'COMPOSE_FILE=compose.yaml:compose.secrets.yaml' 'TENDO_SECRETS_DIR=./secrets' >> .env
   ```

   If `.env` already has a `COMPOSE_FILE` line, or you use `compose.override.yaml`, [combine the files](#combine-overlays) in one line instead.

4. Apply and check:

   ```sh
   docker compose up -d --wait
   ```

   When the app is healthy, delete `.env.before-secrets`; it holds the passwords. To undo the change, run `cp -p .env.before-secrets .env` and `docker compose up -d --wait`.

To change a secret file later, write to it like this, here for the setup code in `$NEW`:

```sh
chmod 644 secrets/setup_token && printf '%s' "$NEW" > secrets/setup_token && chmod 444 secrets/setup_token
docker compose up -d --force-recreate --wait app
```

## Rotate credentials

### Rotate database passwords

A database password is stored in two places: in PostgreSQL, and in `.env` or its secret file. Tendo never changes the one in PostgreSQL, so you change both, in this order. No data is lost. The app is unavailable meanwhile.

1. Create the new passwords, and save a copy of the current configuration:

   ```sh
   cp -p .env .env.before-rotation
   NEW_TENDO=$(openssl rand -hex 32)
   NEW_POSTGRES=$(openssl rand -hex 32)
   ```

   Keep this terminal open until you are done. If you lose it, start again with this step; the commands below do nothing without the two values.

2. Stop the app and change both passwords in PostgreSQL. They are passed on standard input, so they do not appear in process lists or logs:

   ```sh
   docker compose stop app
   test -n "$NEW_TENDO" && printf '%s\n%s\n' "$NEW_TENDO" "$NEW_TENDO" | docker compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d tendo -c '\password tendo'
   test -n "$NEW_POSTGRES" && printf '%s\n%s\n' "$NEW_POSTGRES" "$NEW_POSTGRES" | docker compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d tendo -c '\password postgres'
   ```

   To rotate only one password, leave out the other line here and in step 3.

3. Write the same values where Compose reads them. With passwords in `.env`:

   ```sh
   test -n "$NEW_TENDO" && sed -i "s/^TENDO_DATABASE_PASSWORD=.*/TENDO_DATABASE_PASSWORD=$NEW_TENDO/" .env
   test -n "$NEW_POSTGRES" && sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$NEW_POSTGRES/" .env
   ```

   In secret-file mode, use this instead:

   ```sh
   chmod 644 secrets/tendo_database_password secrets/postgres_password
   test -n "$NEW_TENDO" && printf '%s' "$NEW_TENDO" > secrets/tendo_database_password
   test -n "$NEW_POSTGRES" && printf '%s' "$NEW_POSTGRES" > secrets/postgres_password
   chmod 444 secrets/tendo_database_password secrets/postgres_password
   ```

4. Start and check:

   ```sh
   docker compose up -d --force-recreate --wait
   ```

   When the app is healthy, delete `.env.before-rotation` and update your private copy of the configuration.

If the app logs `database serving connection failed` or `database administrator connection failed`, the two places do not match. Repeat steps 2 to 4 in the same terminal. This works even if you lost the old password, because step 2 does not need it.

### Rotate the setup code

The code matters only before the first household exists. Replace an unused one with:

```sh
sed -i "s|^TENDO_SETUP_TOKEN=.*|TENDO_SETUP_TOKEN=$(openssl rand -base64 32)|" .env
docker compose up -d --force-recreate --wait app
```

In secret-file mode, set `NEW=$(openssl rand -base64 32)` and write it to `secrets/setup_token` as shown [above](#keep-credentials-in-separate-files).

### Rotate the OIDC client secret

Create a new secret at the identity provider, replace `TENDO_OIDC_CLIENT_SECRET` in `.env` or the [secret file](oidc.md#keep-the-client-secret-in-a-file), and run `docker compose up -d --force-recreate --wait app`. Test a provider sign-in, then revoke the old secret at the provider.

## Serve HTTPS between the proxy and Tendo (optional)

By default the [reverse proxy](reverse-proxy.md) talks to Tendo over plain HTTP on a private Docker network. This mode encrypts that connection too. It does not replace the proxy. It is available from Tendo 5.2.0.

You need a working reverse proxy setup, and a certificate for the name `app`. The steps create one with your own small certificate authority (CA).

1. Create the CA and a certificate for `app`, valid for one year:

   ```sh
   mkdir -m 700 tls tls-ca
   openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -keyout tls-ca/ca.key -out tls-ca/ca.crt -subj '/CN=Tendo internal CA' -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign'
   openssl req -newkey rsa:2048 -nodes -keyout tls/tls.key -out tls-ca/app.csr -subj '/CN=app'
   printf 'subjectAltName=DNS:app\nextendedKeyUsage=serverAuth\n' > tls-ca/app.cnf
   openssl x509 -req -in tls-ca/app.csr -CA tls-ca/ca.crt -CAkey tls-ca/ca.key -CAcreateserial -out tls/tls.crt -days 365 -extfile tls-ca/app.cnf
   chmod 444 tls/tls.crt tls/tls.key
   ```

   The app does not run as root, so the key is readable for everyone, and the directory with mode `700` protects it on the host. Keep `tls-ca/ca.key` private; only you need it, for renewals.

2. Download the overlay of the release you run. `TENDO_VERSION` must be an exact release; if it is not, first [pin the version you run now](update.md#pin-the-version-you-run-now):

   ```sh
   version=$(grep '^TENDO_VERSION=' .env | cut -d= -f2- | cut -d@ -f1)
   curl -fsSLO "https://raw.githubusercontent.com/bigtcze/tendo/$version/deploy/compose.tls.yaml"
   ```

3. In `.env`, set the directory and [list every Compose file you use](#combine-overlays):

   ```text
   TENDO_TLS_DIR=./tls
   COMPOSE_FILE=compose.yaml:compose.tls.yaml:compose.override.yaml
   ```

   Leave `TENDO_PUBLIC_URL` and `TENDO_TRUSTED_PROXY_CIDRS` unchanged.

4. Switch the proxy to its HTTPS configuration as described in [reverse proxy](reverse-proxy.md#verify-the-app-over-https-upstream-tls), then apply both changes there.

The app's published port now speaks only HTTPS, so `curl http://localhost:8080/health/ready` no longer works; check through the proxy instead. If the certificate is missing, expired, unreadable or does not match the key, Tendo refuses to start instead of falling back to plain HTTP.

**Renew the certificate** before it expires. Delete `tls/tls.crt` and `tls/tls.key`, repeat the last four commands of step 1, and run `docker compose up -d --force-recreate --wait app`. The app reads the files only when it starts.

## Make the app port reachable from other devices

The recommended way is a [reverse proxy](reverse-proxy.md) with HTTPS; keep `TENDO_HOST_IP=127.0.0.1` then.

If you accept plain HTTP on a home network you trust, publish the port deliberately. Use this machine's own address in both lines:

```text
TENDO_HOST_IP=192.168.1.20
TENDO_PUBLIC_URL=http://192.168.1.20:8080
```

Apply with `docker compose up -d --wait` and open exactly that address from another device. `TENDO_HOST_IP=0.0.0.0` publishes the port on every network of the machine.

- **Plain HTTP sends passwords and session cookies unencrypted.** Never use it on the internet.
- **Docker's published ports bypass many host firewalls**, for example `ufw`. The port can be reachable even when the firewall seems to block it.
- Leave `TENDO_TRUSTED_PROXY_CIDRS` empty.

## AI apps (MCP)

With `TENDO_MCP_ENABLED=true`, people can connect AI apps that support the Model Context Protocol (MCP) to their own account. There is no shared key, and MCP gives no administrator access.

1. Set `TENDO_MCP_ENABLED=true` in `.env` and run `docker compose up -d --wait`.
2. Give people the server address: `TENDO_PUBLIC_URL` followed by `/mcp`, for example `https://tendo.example.com/mcp`. The app finds the rest itself.
3. Each person approves the app in the browser; see [connect an AI app](../user/account.md#connect-an-ai-app).

What an app may do depends on the access the person approves:

- **Read** (`tendo:read`): list the person's households and roles, list and search items, read an item and its completion history, and list and read people and things.
- **Change** (`tendo:write`): create and change items, mark them done, undo a completion, and create people and things. Changes are recorded as made by that person. It does not include read access.

An app sees only households the person belongs to at that moment. No tool manages members, invitations, roles, accounts or settings.

A connection ends after 30 days without use, 90 days after it was approved, or when the account's password changes. People disconnect apps under **Connected apps** in **Account settings**. Installation administrators set limits under **AI apps** in the [Admin center](../user/household-members.md#ai-apps-installation-administrators).

`TENDO_MCP_ENABLED=false` stops all access at once but deletes no connections: unexpired ones work again when you turn it back on.

The published proxy examples need no change. Any other proxy must pass the `Authorization` header and the paths `/mcp`, `/oauth/` and `/.well-known/` through unchanged. Tendo is tested with a scripted MCP client, not with particular AI products. If one does not connect, see [troubleshooting](troubleshooting.md#an-ai-app-cannot-connect).

## Email (SMTP)

With email on, people can turn on [reminders](../user/account.md#email-notifications) for themselves. Invitations and password resets are still shared as links. Check first that your release supports email: `grep TENDO_SMTP_ENABLED compose.yaml` must find the name. If it prints nothing, these settings have no effect.

1. Set the mail server in `.env`:

   ```text
   TENDO_SMTP_ENABLED=true
   TENDO_SMTP_HOST=smtp.example.com
   TENDO_SMTP_USERNAME=tendo@example.com
   TENDO_SMTP_PASSWORD=<password of the mail account>
   TENDO_SMTP_FROM_ADDRESS=tendo@example.com
   ```

2. Run `docker compose up -d --wait`. Startup checks the settings but does not contact the mail server.
3. Sign in, confirm an address under **Email notifications** in **Account settings**, and select **Send a test email**.

Tendo checks the server's certificate and never falls back to an unencrypted connection. A mail server that fails does not affect the rest of Tendo.

To keep the password out of `.env`, write it to `secrets/smtp_password` with mode `444` in a directory with mode `700`, leave `TENDO_SMTP_PASSWORD` empty, set `TENDO_SMTP_PASSWORD_FILE=/run/secrets/smtp_password`, and mount the file in `compose.override.yaml` (see [combine overlays](#combine-overlays)):

```yaml
services:
  app:
    volumes:
      - ./secrets/smtp_password:/run/secrets/smtp_password:ro
```

### Daily digests

Each person who turned on reminders gets at most one email per household and day, at 08:00 in the household's time zone, and only if something needs attention.

- A temporary failure is retried after 5, 15, 60 and 180 minutes on the same day. A permanent rejection ends that day for that person.
- A missed day is not sent late. Items that still need attention appear in the next email.
- In rare cases, for example if the app stops right after sending, a reminder can arrive twice.
- Logs show counts and kinds of failure, never addresses or item titles.

## Switch the token digest algorithm

Tendo stores only a digest of each session, invitation link, reset link and AI app token. `TENDO_TOKEN_DIGEST` selects `sha256` (default) or `sha3-256`; passwords are not affected. It is available from Tendo 5.2.0. Most installations have no reason to change it.

**Everyone is signed out, and pending links and connected AI apps stop working.** Nothing is deleted.

1. Set `TENDO_TOKEN_DIGEST=sha3-256` in `.env` and run `docker compose up -d --wait`.
2. Ask everyone to sign in again.
3. In each household, revoke the pending invitations and create new ones. The old ones still look pending but no longer work.
4. Create new password reset links where they are needed; a new link replaces the old one.
5. Ask people to disconnect their AI apps under **Connected apps** and connect them again.

**Switching back revives old credentials.** If you return to `sha256`, credentials from before the switch that have not expired or been removed work again. The same happens if you go back to a Tendo release that does not know this setting, because it always uses SHA-256. After 90 days no such credential is left. Before that, a password change or reset removes that person's old sessions and app connections; signing out with an old cookie does not.
