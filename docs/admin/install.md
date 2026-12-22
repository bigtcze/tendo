# Install Tendo

This guide installs Tendo with Docker Compose on one server. Compose runs two containers: PostgreSQL and the Tendo app. On startup the app creates or validates its restricted database role, applies any pending database migrations, and only then serves the web interface. Because of this, the long-running app container keeps the PostgreSQL administrator password: in its environment with the default `.env` setup, or as a mounted file if you [keep credentials in separate files](configuration.md#keep-credentials-in-separate-files). Read the [security tradeoff](configuration.md) before you expose the Docker daemon or the container to anyone else. The app image is published at `ghcr.io/bigtcze/tendo` for `linux/amd64` and `linux/arm64`; you do not need to build anything.

## Before you start

You need:

- a Linux server or computer with GNU sed, Docker Engine, and the Docker Compose plugin 2.23.1 or newer (`docker compose version` shows it);
- OpenSSL and curl;
- a free local port, `8080` by default.

Tendo does not need any outside account or service. It sends no telemetry, and email only if you [set up a mail server](configuration.md#email-smtp).

## 1. Get Tendo

Create a directory for Tendo and download the Compose file from the latest release:

```sh
mkdir tendo
cd tendo
curl -fsSLO https://github.com/bigtcze/tendo/releases/latest/download/compose.yaml
```

Run every later command from this `tendo` directory. Compose uses the directory name as the project name, and the database volume is named after it, so keep Tendo in this directory. Optionally, [check that the files and the image are genuine](update.md#check-that-a-release-is-genuine) before you continue.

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

Never commit `.env` or share it. Keep a private copy with your backups; Tendo cannot recover lost database passwords for you. Every setting is described in the [configuration reference](configuration.md).

The defaults serve Tendo at `http://localhost:8080`, only on this machine (`TENDO_HOST_IP=127.0.0.1`). To reach Tendo from other devices, put it behind an HTTPS reverse proxy and set `TENDO_PUBLIC_URL` to that address first; see [reverse proxy](reverse-proxy.md). Opening the plain-HTTP port to your network with `TENDO_HOST_IP` is a deliberate opt-in; read [its risks](configuration.md#make-the-app-port-reachable-from-other-devices) first.

## 3. Start Tendo

```sh
docker compose up -d --wait
```

Compose downloads the images, waits for PostgreSQL to become healthy, and starts the app. The app prepares the database before it opens its HTTP port, and `--wait` returns only after its healthcheck reports healthy. Check that the app is ready:

```sh
curl --fail --show-error http://localhost:8080/health/ready
```

It prints `{"status":"ok"}`. If the app is still starting, wait a few seconds and run it again. Large databases take longer to migrate; `docker compose ps` shows the app with `(health: starting)` until startup finishes, for up to ten minutes before Docker reports it unhealthy. If it does not become healthy, see [troubleshooting](troubleshooting.md).

## 4. Create your household

Show the setup code in a private terminal. Do not paste it anywhere except the Tendo setup screen:

```sh
grep '^TENDO_SETUP_TOKEN=' .env | cut -d= -f2-
```

Open `http://localhost:8080` (or your `TENDO_PUBLIC_URL`). Tendo asks for:

1. the setup code;
2. a name for your household, for example "The Novák family";
3. a login (lowercase letters, numbers, `.`, `_`, `-`; at least 3 characters) and a password of at least 15 characters;
4. your time zone. Tendo suggests the one your browser reports; change it if it is wrong.

Select **Create household**. Tendo creates your account and household, then signs you in and opens the home screen. If the sign-in screen appears instead, sign in with the account you just created. Setup runs only once on the same database; after that, signed-out visits show the sign-in screen.

## 5. Switch setup off

Clear the setup code and apply the change. Compose reads `.env` only when it creates a container, so recreate the app:

```sh
sed -i 's/^TENDO_SETUP_TOKEN=.*/TENDO_SETUP_TOKEN=/' .env
docker compose up -d --force-recreate --wait app
```

## Next steps

- Invite the rest of your household from **Members** (the **Household members** screen); see [household members and invitations](../user/household-members.md).
- Start another household from **Households** in the Admin center, where you name it, choose its time zone and pick an existing account as its first administrator; see [Households (installation administrators)](../user/household-members.md#households-installation-administrators).
- Set up regular [backups](backup-restore.md).
- Optional: let people sign in through an identity provider such as Pocket ID; see [OIDC](oidc.md).
- Learn how to [update Tendo](update.md).
- Optional: serve HTTPS between the reverse proxy and Tendo; see [configuration](configuration.md#serve-https-between-the-proxy-and-tendo-optional).

## Remove Tendo

To stop Tendo and keep its data, run `docker compose down` in the `tendo` directory. To remove Tendo for good, [back up](backup-restore.md#back-up) anything you want to keep first, then run `docker compose down --volumes --rmi all` there and delete the directory. `--volumes` deletes the database with every household record, and `--rmi all` deletes the images that Compose pulled.

## How this is tested

Required CI runs the exact commands in the numbered steps on this page, extracted from these code blocks, in `scripts/quickstart-smoke.sh`. It replaces only the release download address with the files `scripts/release-assets.sh` stages from the checkout being tested, and runs them against an app image built from that checkout. It also performs the setup step over the same HTTP API used by the browser. Other deployment checks start this same `compose.yaml`, with `deploy/compose.build.yaml` building the app from source, using generated secrets in `scripts/setup-smoke.sh`; `scripts/compose-startup-smoke.sh` additionally covers role and schema bootstrap, restarts, concurrent starts and every startup failure path; browser end-to-end tests create the first household through the setup screen.
