# Install Tendo

This guide installs Tendo on one server with Docker Compose. Compose runs two containers, PostgreSQL and the Tendo app. You do not need to build anything.

## Before you start

You need:

- a Linux computer or server, `amd64` or `arm64`, with Docker Engine and permission to run `docker`;
- the Docker Compose plugin 2.23.1 or newer; `docker compose version` shows it;
- GNU sed, OpenSSL and curl;
- a free local port, `8080` by default.

Tendo needs no outside account or service and sends no telemetry.

The app container holds the PostgreSQL administrator password for as long as it runs, so give access to Docker on this machine only to people you trust with all household data. See [database access and the administrator password](configuration.md#database-access-and-the-administrator-password).

## 1. Get Tendo

Create a directory for Tendo and download the Compose file from the latest release:

```sh
mkdir tendo
cd tendo
curl -fsSLO https://github.com/bigtcze/tendo/releases/latest/download/compose.yaml
```

Run every later command from this `tendo` directory, and do not rename it: Compose names the database volume after it. Optionally, [check that the files and the image are genuine](update.md#check-that-a-release-is-genuine) before you continue.

## 2. Create your settings file

Download the example settings as `.env` and keep the file private:

```sh
umask 077
curl -fsSL -o .env https://github.com/bigtcze/tendo/releases/latest/download/example.env
```

Generate three independent secrets: two database passwords and the one-time setup code you will enter in the browser.

```sh
sed -i \
  -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 32)/" \
  -e "s/^TENDO_DATABASE_PASSWORD=.*/TENDO_DATABASE_PASSWORD=$(openssl rand -hex 32)/" \
  -e "s|^TENDO_SETUP_TOKEN=.*|TENDO_SETUP_TOKEN=$(openssl rand -base64 32)|" \
  .env
```

Never commit `.env` or share it. Keep a private copy with your backups; Tendo cannot recover lost database passwords.

The defaults serve Tendo at `http://localhost:8080`, on this machine only. Change `.env` now if you need something else:

- **Port 8080 is taken:** set `TENDO_HOST_PORT` to a free port and use the same port in `TENDO_PUBLIC_URL`.
- **Other devices should reach Tendo:** set up an HTTPS [reverse proxy](reverse-proxy.md) and set `TENDO_PUBLIC_URL` to its address. Opening the plain-HTTP port to your network instead sends passwords unencrypted; read [the risks](configuration.md#make-the-app-port-reachable-from-other-devices) first.

The [configuration reference](configuration.md) describes every setting.

## 3. Start Tendo

```sh
docker compose up -d --wait
```

Compose downloads the images and starts PostgreSQL, then the app. The command returns when the app is healthy. Check that it is ready, with your own port if you changed it:

```sh
curl --fail --show-error http://localhost:8080/health/ready
```

It prints `{"status":"ok"}`. If the start fails or the app does not become healthy, see [troubleshooting](troubleshooting.md).

## 4. Create your household

Show the setup code in a private terminal. Do not paste it anywhere except the Tendo setup screen:

```sh
grep '^TENDO_SETUP_TOKEN=' .env | cut -d= -f2-
```

Open `http://localhost:8080` (or your `TENDO_PUBLIC_URL`). Tendo asks for:

1. the setup code;
2. a name for your household, for example "The Novák family";
3. a username (lowercase letters, numbers, `.`, `_`, `-`; at least 3 characters) and a password of at least 15 characters;
4. your time zone. Tendo suggests the one your browser reports; change it if it is wrong.

Select **Create household**. Tendo signs you in and opens the home screen. If the sign-in screen appears instead, sign in with the account you just created. Setup runs only once; afterwards, signed-out visitors see the sign-in screen.

## 5. Switch setup off

Clear the setup code and apply the change. Compose reads `.env` only when it creates a container, so recreate the app:

```sh
sed -i 's/^TENDO_SETUP_TOKEN=.*/TENDO_SETUP_TOKEN=/' .env
docker compose up -d --force-recreate --wait app
```

The command returns when the app is healthy again. Your household and your sign-in are not affected.

## Next steps

- Set up regular [backups](backup-restore.md).
- Read how to [update Tendo](update.md) before you pull a newer image. A plain `docker compose pull` can install an app that does not match your `compose.yaml`.
- Invite the rest of your household from **Members**; see [household members and invitations](../user/household-members.md).
- Start another household from **Households** in the Admin center; see [Households (installation administrators)](../user/household-members.md#households-installation-administrators).
- Optional: let people sign in through an identity provider such as Pocket ID; see [OIDC](oidc.md).

## Remove Tendo

To stop Tendo and keep its data, run `docker compose down` in the `tendo` directory. `docker compose up -d --wait` starts it again.

To remove Tendo for good:

1. [Back up](backup-restore.md#back-up) anything you want to keep, and move the backup out of the `tendo` directory.
2. Run `docker compose down --volumes --rmi all` in the `tendo` directory. **`--volumes` permanently deletes the database with every household record.** `--rmi all` deletes the downloaded images.
3. Delete the directory. It holds your passwords in `.env`.
