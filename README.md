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

![Tendo Home on a computer for a sample household: a top bar with the Tendo name, the household name with a menu to switch households, and the signed-in account; a sidebar with Home, All items, Archive, People and things, Members, Account, and Admin center; the Home heading with an Add item button; and items grouped under Needs attention, In progress, Waiting, and Coming up, each group with its item count and each row with a Done button, the title, who or what it is for, its date, who it is assigned to, and how it repeats](docs/images/v5-overview.png)

<img src="docs/images/v5-overview-phone.png" width="260" alt="The same Home on a phone: the household name in the top bar, the Home heading with an Add item button, items under Needs attention and In progress with a check button to mark each done, and Home, Items, People, Account, and More in a bar at the bottom of the screen">

## What Tendo does

- Shows what needs attention first on Home, then what is in progress or waiting, then what is coming up. Each group shows how many items it holds.
- Keeps one-off tasks on the list until someone marks them done. Repeating tasks come back on a fixed schedule, or are counted from the day they were last done.
- Finds items in **All items** by words in the title or notes, by status, by the person or thing they are for, by who they are assigned to, and by whether they repeat.
- Connects each item to the person or thing it is for, such as a family member, your home, a vehicle or a pet, and to the household member it is assigned to.
- Keeps a history of completions and lets you undo the latest one.
- Lets administrators invite members with a private link and create one-time password reset links, with no email or outside service.

The interface is available in English and Czech. It follows your device's light or dark setting, or the one you choose in **Account settings**.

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

Open `http://localhost:8080` (or your `TENDO_PUBLIC_URL`) and enter:

1. the setup code;
2. a name for your household;
3. a login (at least 3 characters) and a password (at least 15 characters);
4. your time zone.

Select **Create household**. Tendo creates your account and household and signs you in. If the sign-in screen appears instead, sign in with the account you just created. Then switch setup off:

```sh
sed -i 's/^TENDO_SETUP_TOKEN=.*/TENDO_SETUP_TOKEN=/' .env
docker compose up -d --force-recreate --wait app
```

## Use it from other devices

By default Tendo serves plain HTTP and is reachable only from this machine. To use it from phones or other computers, put it behind a reverse proxy that provides HTTPS, and set `TENDO_PUBLIC_URL` to your HTTPS address. Examples for Caddy, Nginx, and Traefik are in [reverse proxy](docs/admin/reverse-proxy.md). Never expose PostgreSQL.

## Update and back up

- [Update Tendo](docs/admin/update.md): back up first, then choose the version and pull the new image.
- [Back up and restore](docs/admin/backup-restore.md)

## Documentation

For households:

- [Items](docs/user/items.md): adding, repeating, finishing and finding items
- [People and things](docs/user/people-and-things.md): the people and things items are about
- [Household members](docs/user/household-members.md): invitations, administrators, removing people and password resets
- [Your account and sign-in](docs/user/account.md): passwords, AI apps, and signing in with an identity provider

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

Release notes for each version are on the [releases page](https://github.com/bigtcze/tendo/releases). To choose a version and update, follow [Update Tendo](docs/admin/update.md); to check that a release is genuine, see [check that a release is genuine](docs/admin/update.md#check-that-a-release-is-genuine). Tendo is licensed under the [Apache License 2.0](LICENSE).
