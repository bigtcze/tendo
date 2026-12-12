# Tendo

<p align="center">
  <a href="https://github.com/bigtcze/tendo/actions/workflows/required.yml?query=branch%3Amain" aria-label="View the required GitHub Actions workflow on main">
    <img src="https://img.shields.io/github/actions/workflow/status/bigtcze/tendo/required.yml?branch=main&amp;style=flat-square&amp;label=required" alt="Required GitHub Actions workflow on main: status">
  </a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/bigtcze/tendo" aria-label="View the published OpenSSF Scorecard results">
    <img src="https://api.scorecard.dev/projects/github.com/bigtcze/tendo/badge?style=flat-square" alt="OpenSSF Scorecard score">
  </a>
  <a href="https://www.bestpractices.dev/projects/18027" aria-label="View the OpenSSF Security Baseline assessment">
    <img src="https://www.bestpractices.dev/projects/18027/baseline" alt="OpenSSF Security Baseline status">
  </a>
  <a href="https://www.bestpractices.dev/projects/18027" aria-label="View the OpenSSF Best Practices assessment">
    <img src="https://www.bestpractices.dev/projects/18027/badge" alt="OpenSSF Best Practices status">
  </a>
  <a href="https://github.com/bigtcze/tendo/releases/latest" aria-label="View the latest Tendo release">
    <img src="https://img.shields.io/github/v/release/bigtcze/tendo?style=flat-square&amp;label=latest%20release" alt="Latest GitHub release version">
  </a>
  <a href="LICENSE" aria-label="Read the Apache-2.0 license">
    <img src="https://img.shields.io/github/license/bigtcze/tendo?style=flat-square" alt="License: Apache-2.0">
  </a>
</p>

Tendo is a self-hosted shared list for the things a household needs to remember, without forcing everything into a calendar.

![Tendo Home on a computer for a sample household: a top bar with the Tendo name, the household name with a menu to switch households, and the signed-in account; a sidebar with Home, All items, Archive, People and things, Members, Account, and Admin center; the Overview heading with an Add item button; and items grouped under Needs attention, In progress, Waiting, and Coming up, each group with its item count and each row with a Done button, the title, who or what it is for, its date, who is looking after it, and how it repeats](docs/images/v5-overview.png)

<img src="docs/images/v5-overview-phone.png" width="260" alt="The same Home on a phone: the household name in the top bar, the Overview heading with an Add item button, items under Needs attention and In progress with a check button to mark each done, and Home, Items, People, Account, and More in a bar at the bottom of the screen">

## What Tendo does

- Shows what needs attention first on Home, then what you are already handling or waiting on, then what is coming up. Each group shows how many items it has.
- Keeps one-off tasks visible until someone actually does them. Nothing disappears just because a date passed.
- Repeats a task when you turn on **Repeat**: on a fixed schedule, or counted from the day you last did it.
- Finds any item with **All items**: search titles and notes, and filter by status, by person or thing, by who is looking after it, and by whether it repeats. Search and counts cover every matching item, even in a household with thousands of items.
- Connects each item to the person or thing it is for, such as a family member, your home, a vehicle, or a pet, and to the household member looking after it.
- Keeps a history of completions, and lets you undo a completion you marked by mistake.
- Lets an administrator invite the rest of the household with a private link, and change roles or create a one-time password reset link in the **Admin center**. Tendo sends no email and needs no outside service.

The interface is available in English and Czech, follows your device's light or dark appearance (or the one you choose in **Account**), and works in a web browser on phones, tablets, and computers, with a keyboard, and with browser zoom.

## Quick start

These commands are for Linux with GNU sed. You need Docker Engine with the Docker Compose plugin 2.23.1 or newer, curl, and OpenSSL.

```sh
mkdir tendo
cd tendo
curl -fsSLO https://github.com/bigtcze/tendo/releases/latest/download/compose.yaml
umask 077
curl -fsSL -o .env https://github.com/bigtcze/tendo/releases/latest/download/example.env
sed -i \
  -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 32)/" \
  -e "s/^TENDO_DATABASE_PASSWORD=.*/TENDO_DATABASE_PASSWORD=$(openssl rand -hex 32)/" \
  -e "s|^TENDO_SETUP_TOKEN=.*|TENDO_SETUP_TOKEN=$(openssl rand -base64 32)|" \
  .env
docker compose up -d --wait
```

Tendo now runs at `http://localhost:8080`, reachable only from this machine. Keep `.env` private; it holds your database passwords. The [installation guide](docs/admin/install.md) explains each step.

## First sign-in

Show your one-time setup code:

```sh
grep '^TENDO_SETUP_TOKEN=' .env | cut -d= -f2-
```

Open `http://localhost:8080` and enter the setup code, a name for your household, a login and password, and your time zone. Tendo creates your household and signs you in. If automatic sign-in fails, sign in with the account you just created. Then switch setup off:

```sh
sed -i 's/^TENDO_SETUP_TOKEN=.*/TENDO_SETUP_TOKEN=/' .env
docker compose up -d --force-recreate --wait app
```

## Use it from other devices

Tendo serves plain HTTP. To use it from phones or other computers, put it behind a reverse proxy that provides HTTPS, and set `TENDO_PUBLIC_URL` to your HTTPS address. Tested examples for Caddy, Nginx, and Traefik are in [reverse proxy](docs/admin/reverse-proxy.md). Never expose PostgreSQL.

## Update and back up

- [Update Tendo](docs/admin/update.md) — back up first, then pull the new image.
- [Back up and restore](docs/admin/backup-restore.md)

## Documentation

For households:

- [Items, Repeat, and history](docs/user/items.md)
- [People and things](docs/user/people-and-things.md)
- [Household members and invitations](docs/user/household-members.md)
- [Your account and sign-in](docs/user/account.md)

For whoever runs Tendo:

- [Install](docs/admin/install.md)
- [Configuration reference](docs/admin/configuration.md)
- [Reverse proxy](docs/admin/reverse-proxy.md)
- [Sign-in with OIDC, such as Pocket ID](docs/admin/oidc.md)
- [Troubleshooting](docs/admin/troubleshooting.md)

For contributors:

- [Development and tests](docs/development/testing.md), [runtime](docs/development/runtime.md), [frontend](docs/development/frontend.md), [API](docs/development/api.md), [release process](docs/development/release.md), the [security assurance case](docs/development/assurance-case.md), and the [OpenSSF criteria inventory](docs/development/openssf.md)

Report problems in [GitHub issues](https://github.com/bigtcze/tendo/issues). Report security vulnerabilities privately as described in the [security policy](.github/SECURITY.md), never in a public issue. To contribute, read [contributing](CONTRIBUTING.md), the [code of conduct](CODE_OF_CONDUCT.md), and [governance](GOVERNANCE.md).

## Project status and license

Tendo 5.0 is the current release ([v5.0.0](https://github.com/bigtcze/tendo/releases/tag/v5.0.0)). It fixes repeating items so Done always moves them on and month-end dates keep their day, lets one account belong to several households, adds an installation administrator who creates households and manages accounts, lets people change their own password and connect AI apps through MCP, and refreshes every screen. It keeps your data and changes the database schema; to update from 4.x, follow [Updating from 4.x to 5.0](docs/admin/update.md#updating-from-4x-to-50). Images are published at `ghcr.io/bigtcze/tendo` for `linux/amd64` and `linux/arm64` with the tags `latest`, `v5`, `v5.0`, and the exact version; `v4` and `v4.0` stay on 4.0.0, `v3` and `v3.0` stay on 3.0.0, `v2` and `v2.1` stay on 2.1.0, `v2.0` stays on 2.0.0, and `v1` stays on 1.0.0. Releases from 5.0 on are signed; see [check that a release is genuine](docs/admin/update.md#check-that-a-release-is-genuine). See [releases](https://github.com/bigtcze/tendo/releases) for changes. Tendo is licensed under the [Apache License 2.0](LICENSE).
