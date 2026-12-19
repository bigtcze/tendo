# Update Tendo

Tendo is published as the container image `ghcr.io/bigtcze/tendo`. `TENDO_VERSION` in `.env` selects which tag Compose runs:

| `TENDO_VERSION` | What you get |
| --- | --- |
| `latest` (default) | The newest release, including a future major version. |
| `v5` | The newest 5.x release. A future 6.0 is never installed until you change this value. |
| `v5.0` | The newest 5.0.x release. |
| `v4` | The newest 4.x release. It stays on the 4.x line and never installs 5.0; change it to `v5` or `latest` to update. |
| `v4.0` | The newest 4.0.x release. |
| `v3` | The newest 3.x release. It stays on the 3.x line and never installs 4.0; change it to `v4` or `latest` to update. |
| `v3.0` | The newest 3.0.x release. |
| `v2` | The newest 2.x release. It stays on the 2.x line and never installs 3.0; change it to `v3` or `latest` to update. |
| `v2.1` | The newest 2.1.x release. |
| `v1` | The newest 1.x release. 2.0 and later are never installed until you change this value. |
| `v5.0.0` | Exactly that release. Change the value to update. |

Every release is listed with its changes on the [releases page](https://github.com/bigtcze/tendo/releases). Read the notes before you update.

Run every command from the directory that holds Tendo's `compose.yaml` and `.env`.

## Update

1. [Back up](backup-restore.md#back-up) first. An update can change the database, and the backup is the only way back.

   If the installation runs a release with PostgreSQL 18 (every release up to and including 5.0.0) and the new release uses PostgreSQL 19, follow [Updating from PostgreSQL 18 to 19](#updating-from-postgresql-18-to-19) instead of steps 2 to 4.

2. Get the Compose file of the new release. Releases can change it, for example to update PostgreSQL:

   ```sh
   curl -fsSLO https://github.com/bigtcze/tendo/releases/latest/download/compose.yaml
   ```

   This overwrites `compose.yaml`. Keep your own changes in `.env` or in a separate Compose override file, never in `compose.yaml`. If you pin `TENDO_VERSION` to a version that is not the newest, download the Compose file of that release instead: replace `latest/download` with `download/v5.0.0` (or the tag for your version).

3. Pull the new images and restart. On a PostgreSQL 18 installation moving to a PostgreSQL 19 release, do not run this step; follow [Updating from PostgreSQL 18 to 19](#updating-from-postgresql-18-to-19):

   ```sh
   docker compose pull
   docker compose up -d --wait --remove-orphans
   ```

   Compose starts PostgreSQL, then the app. The app creates or validates its restricted database role, applies pending migrations, and only then serves HTTP. Migrations keep your data. `--remove-orphans` deletes containers from an older release layout, such as the former `migrate` service. The app is unavailable while it restarts and migrates.

4. Check that Tendo is ready and sign in:

   ```sh
   curl --fail --show-error http://localhost:8080/health/ready
   ```

   If you changed `TENDO_HOST_PORT`, replace `8080` in this command with that value. This checks the app's local HTTP port, not the reverse proxy's public HTTPS port. If the app is still starting, wait a few seconds and run it again.

5. Compare the release's [`example.env`](https://github.com/bigtcze/tendo/releases/latest/download/example.env) with your `.env` and add any new settings you want. The [configuration reference](configuration.md) describes each one and its default.

## Updating from PostgreSQL 18 to 19

Releases up to and including 5.0.0 run PostgreSQL 18. A release that runs PostgreSQL 19 cannot start on that data as it is: PostgreSQL 19 needs a new data directory, and an update with a plain `docker compose up -d` stops PostgreSQL with `there appears to be PostgreSQL data in` and changes nothing. Upgrade PostgreSQL with a logical dump and restore, and keep the PostgreSQL 18 files in the same volume until you have checked the result. Read the release notes of the new release first.

The PostgreSQL upgrade itself needs no new setting. Keep `POSTGRES_PASSWORD` and `TENDO_DATABASE_PASSWORD` unchanged. If `TENDO_VERSION` in `.env` pins an older release line, change it to the new release. Run every command from the directory that holds Tendo's `compose.yaml` and `.env`.

Before step 1, check that the new release runs PostgreSQL 19: the release's `compose.yaml` has `image: postgres:19...` (`grep 'image: postgres:' compose.yaml`), or its release notes say so. Also make sure the host and the Docker volume have free space for the PostgreSQL 18 files, a new PostgreSQL 19 cluster and the dump, which together take about twice the size of the database.

1. Stop the app and write a backup on the release you run now. Keep the backup file: it is the only way to restore the data into a PostgreSQL 19 installation if anything goes wrong. Follow [back up](backup-restore.md#back-up) steps 1 and 2, then check that the file is not empty:

   ```sh
   docker compose stop app
   (umask 077 && test ! -e tendo-before-postgres-19.dump && docker compose exec -T postgres pg_dump -U postgres -d tendo --format=custom > tendo-before-postgres-19.dump && test -s tendo-before-postgres-19.dump)
   ```

   The name is new, so an older backup is never overwritten. The parenthesized command stops at the first failing part: if the file already exists, `test ! -e` fails, nothing is written to it, and the existing file is left unchanged. The subshell's `umask 077` makes the new file mode 0600 without changing your shell's umask.

   If an earlier attempt already left `tendo-before-postgres-19.dump`, rename it with the date first, for example `mv tendo-before-postgres-19.dump tendo-before-postgres-19.$(date +%F).dump`, and then run this step again. Do not delete it.

2. Stop PostgreSQL as well. Do not use `--volumes`:

   ```sh
   docker compose stop
   ```

3. Move the PostgreSQL 18 data inside the volume to another name, so that PostgreSQL 19 can create an empty cluster in the same volume. The files are not deleted:

   ```sh
   docker compose run --rm --no-deps --entrypoint sh postgres -ec 'mv -T /var/lib/postgresql/18/docker /var/lib/postgresql/18/docker-before-19'
   ```

   `mv -T` fails if `docker-before-19` already exists, so nothing is nested or overwritten.

4. Download the Compose file of the new release and set `TENDO_VERSION` in `.env` as in [Update](#update), steps 2 and 3, but stop before starting the app: run only `docker compose pull`.

5. Start PostgreSQL alone. It creates an empty PostgreSQL 19 database with the passwords already in `.env`, and the restricted role is created in the next step:

   ```sh
   docker compose up -d --wait postgres
   ```

6. Confirm that the database is empty. The command must print `0`:

   ```sh
   docker compose exec -T postgres psql -U postgres -d tendo -At -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'"
   ```

   If it prints anything else, stop and ask for help before going on.

7. Create the restricted runtime role, then restore the backup. On any error, nothing is written:

   ```sh
   docker compose run --rm --no-deps app ensure-role
   docker compose exec -T postgres pg_restore --exit-on-error --single-transaction -U postgres -d tendo < tendo-before-postgres-19.dump
   ```

8. Start the app. It applies the migrations that the restored data still needs, and only then reports healthy:

   ```sh
   docker compose up -d --wait --remove-orphans
   ```

9. Check `/health/ready`, sign in, and check your households, people and things, items, and history, as after any update.

Until you run step 10, you can return to the PostgreSQL 18 release with its old data. Changes made after step 1 are lost, because the PostgreSQL 18 files hold the data as it was at the backup. A dump made by PostgreSQL 19 cannot be restored into a PostgreSQL 18 release, so the way back below uses the PostgreSQL 18 files, not a new dump.

To go back, do these three things in order:

- **a.** Stop the stack and keep the volume. Do not add `--volumes`:

  ```sh
  docker compose down
  ```

- **b.** Move the PostgreSQL 19 data aside and the PostgreSQL 18 files back, in one command. It stops at the first error, so a failed move never leaves a restarted 18 release next to a populated `19/docker`. If `19/docker-rolled-back` already exists from an earlier way back, remove it first, but only that directory: `docker compose run --rm --no-deps --entrypoint sh postgres -ec 'rm -rf /var/lib/postgresql/19/docker-rolled-back'`.

  ```sh
  docker compose run --rm --no-deps --entrypoint sh postgres -ec 'if [ -e /var/lib/postgresql/19/docker ]; then mv -T /var/lib/postgresql/19/docker /var/lib/postgresql/19/docker-rolled-back; fi && mv -T /var/lib/postgresql/18/docker-before-19 /var/lib/postgresql/18/docker'
  ```

  This works whether the `compose.yaml` in the directory is the new release's or the previous one: both images contain `sh` and `mv`. If the command fails, nothing is started; read the error and ask for help before going on.

- **c.** Restore the previous release. Set `TENDO_VERSION` in `.env` to its exact tag, for example `v5.0.0`, not `latest`, and download that release's `compose.yaml` from `download/<previous tag>` as in [Update](#update) step 2. Then run `docker compose up -d --wait`. The previous release reads its PostgreSQL 18 files again.

After the way back, the restored PostgreSQL 18 data is the state at the step 1 backup. To continue with the PostgreSQL 19 release, follow this procedure again from step 1, with a new backup under a new name.

If you stay on PostgreSQL 18 after the way back, remove the rolled-back PostgreSQL 19 copy once you no longer need it, because it holds a copy of your household data: `docker compose run --rm --no-deps --entrypoint sh postgres -ec 'rm -rf /var/lib/postgresql/19/docker-rolled-back'`.

10. When you are satisfied, reclaim the space of the PostgreSQL 18 files. The volume held both copies during the update, and this command deletes the old one permanently. If you ran the way back, it also deletes the rolled-back PostgreSQL 19 copy, if one exists:

    ```sh
    docker compose run --rm --no-deps --entrypoint sh postgres -ec 'rm -rf /var/lib/postgresql/18/docker-before-19 /var/lib/postgresql/19/docker-rolled-back'
    ```

    Until this step, the PostgreSQL 18 files are still in the volume and the way back works. After step 10, the only way back is the backup from step 1. Keep that backup for as long as you need it.

If you start the new release without step 3, PostgreSQL 19 refuses to start, reports `there appears to be PostgreSQL data in` and leaves the data untouched. The app then never starts, because it waits for a healthy PostgreSQL. Recover as described in [troubleshooting](troubleshooting.md#postgresql-refuses-to-start-after-the-update): stop the stack, restore the previous release, and start from step 1 of this procedure. Do not move any data by hand.

## Updating from 4.x to 5.0

Read the [5.0 release notes](https://github.com/bigtcze/tendo/releases/tag/v5.0.0) first. 5.0 changes the database schema and keeps your data: accounts, passwords, connected identity-provider sign-ins, households, members and roles, people and things, items, completion history and pending invitations. The deployment stays two services and needs no new setting.

1. [Back up](backup-restore.md#back-up) first. The schema changes, so the backup is the only way back to 4.0.
2. Download the 5.0 `compose.yaml` and set `TENDO_VERSION` in `.env` to `v5` or `latest`. `v4` and `v4.0` stay on 4.0.0 and never install 5.0.
3. Run `docker compose pull`, then `docker compose up -d --wait --remove-orphans`. The app migrates the existing volume in place before it reports healthy. This release runs PostgreSQL 18, so a later release that moves to PostgreSQL 19 needs [its own steps](#updating-from-postgresql-18-to-19).
4. Check `/health/ready` and sign in. Everyone who was signed in stays signed in, but to change their own password in **Account** they sign out and sign in with their password once.
5. Check the instance administrator, described below.

Tendo 5.0 adds the instance administrator, who manages the whole installation separately from the administrator role inside a household. The update makes the account that ran first-time setup the instance administrator when it can prove which account that was. If it cannot, it grants nobody, everything else keeps working, and the app logs a warning at every start; see [No instance administrator](troubleshooting.md#no-instance-administrator) for the one command that fixes it.

The update also deletes the stored fingerprints of invitations that were already accepted, revoked or expired; those links could not be used anyway. Pending invitations keep working.

Two new settings are optional and default to the 4.0 behaviour: `TENDO_HOST_IP` (the app stays on `127.0.0.1`) and `TENDO_MCP_ENABLED` (AI apps stay off). See the [configuration reference](configuration.md).

Going back to 4.0.0 after the 5.0 schema has been applied requires restoring the backup you took before updating into a fresh 4.0.0 installation, with the [4.0.0 restore steps](https://github.com/bigtcze/tendo/blob/v4.0.0/docs/admin/backup-restore.md#restore-onto-a-fresh-installation); see [Go back to an earlier version](#go-back-to-an-earlier-version). Changes made after that backup are lost.

## Updating from 3.x to 4.0

Read the [4.0 release notes](https://github.com/bigtcze/tendo/releases/tag/v4.0.0) first: household owners become administrators, and identity-provider sign-in and the API change. Tendo 4.0 simplifies the deployment to exactly two services, PostgreSQL and the app. The app now creates or validates its restricted database role and applies migrations itself before serving; the separate one-shot `migrate` container is gone. Your PostgreSQL data volume, accounts, households, people and things, items, history, sessions and invitations are kept.

1. [Back up](backup-restore.md#back-up) first. The schema changes, so the backup is the only way back.
2. Download the 4.0 `compose.yaml` and set `TENDO_VERSION` to `v4`. `latest` now installs 5.0; to update straight to 5.0, use its `compose.yaml` and read [Updating from 4.x to 5.0](#updating-from-4x-to-50) too.
3. Run `docker compose pull` and then:

   ```sh
   docker compose up -d --wait --remove-orphans
   ```

   `--remove-orphans` removes the old `migrate` container. The app migrates the existing volume in place before it reports healthy.
4. Check `/health/ready` and sign in.

Going back to 3.0.0 after the 4.0 schema has been applied requires restoring the backup you took before updating into a fresh 3.0.0 installation, with the [3.0.0 restore steps](https://github.com/bigtcze/tendo/blob/v3.0.0/docs/admin/backup-restore.md#restore-onto-a-fresh-installation); see [Go back to an earlier version](#go-back-to-an-earlier-version). Changes made after that backup are lost.

## Updating from 2.x to 3.0

Tendo 3.0 redesigns the app's screens. It keeps your data, does not change the database schema from 2.1, and needs no new settings. To update to 3.0 specifically, take a [backup](backup-restore.md#back-up), set `TENDO_VERSION` to `v3`, and in step 2 of the update steps download the 3.0 Compose file (`download/v3.0.0` instead of `latest/download`). `latest` now installs 5.0, which changes the schema; to go straight to 5.0, read [Updating from 3.x to 4.0](#updating-from-3x-to-40) and [Updating from 4.x to 5.0](#updating-from-4x-to-50) and update once, to 5.0.

Because the database schema is unchanged from 2.1, going back to 2.1 works without restoring a backup. For other earlier versions, follow [Go back to an earlier version](#go-back-to-an-earlier-version).

From 1.x, first read the [Updating from 1.x to 2.0](#updating-from-1x-to-20) notes, including the PostgreSQL extension requirements. You can then update straight to 5.0 after reading [Updating from 3.x to 4.0](#updating-from-3x-to-40) and [Updating from 4.x to 5.0](#updating-from-4x-to-50), or to 3.0 as described above.

## Updating from 1.x to 2.0

Tendo 2.0 keeps all your data and adds no required settings. Take a [backup](backup-restore.md#back-up) first. If `TENDO_VERSION` is `v1` or `v1.0.0`, change it to the version you want and download that release's Compose file in step 2 of the update steps; `latest` now installs 5.0, so also read [Updating from 3.x to 4.0](#updating-from-3x-to-40) and [Updating from 4.x to 5.0](#updating-from-4x-to-50). The database changes below apply whenever you update from 1.x, including straight to 5.0.

The 2.0 migration adds search and sorting support to the database:

- It installs the PostgreSQL extensions `unaccent` and `pg_trgm` and builds a search index. The published `compose.yaml` applies migrations through the app's startup connection as the PostgreSQL administrator, which is allowed to do this. If you run your own PostgreSQL with a less privileged migration role, that role must be allowed to install these two extensions. Both must be installed in the `public` schema; if either is already installed in another schema, the migration stops and the app does not start, so move it first.
- It rewrites every item row once to fill the search column. With many items this takes longer than an ordinary update; the app starts only after the migration finishes.

Going back to 1.x afterwards needs the backup you took before updating; see [Go back to an earlier version](#go-back-to-an-earlier-version).

## Moving from a Git checkout

Before version 1.0, Tendo was installed with `git clone` and built locally. Such a checkout switches to the published image with one last pull:

1. Check that `docker compose version` reports 2.23.1 or newer. The 1.0 Compose file does not work with older versions.
2. [Back up](backup-restore.md#back-up).
3. In the existing checkout, get version 1.0 and start it:

   ```sh
   git pull --ff-only
   docker compose pull
   docker compose up -d --wait
   ```

Your data stays where it is. Without `TENDO_VERSION` in `.env`, Compose uses `latest`. From now on, follow the update steps above in the same directory. Do not move the installation to a directory with a different name: Compose names the data volume after the directory, so a new name starts with an empty database.

## Check that a release is genuine

Releases after 4.0.0 are signed. The release workflow signs the app image, the release's `compose.yaml` and `example.env`, and the release's source archive `tendo-vX.Y.Z-source.tar.gz` with [Sigstore](https://www.sigstore.dev/) build provenance, using GitHub artifact attestations. No signing key exists: GitHub issues the workflow a short-lived certificate that names the repository, the workflow file and the tag it ran for, and the signature is recorded in Sigstore's public transparency log. There is no public key to download either. A genuine signature is one whose certificate names the repository `bigtcze/tendo` and the workflow `.github/workflows/release.yml` and was issued for GitHub Actions (`https://token.actions.githubusercontent.com`); the GitHub CLI fetches Sigstore's root of trust itself. Releases up to 4.0.0 are not signed.

When the release includes `release-provenance.intoto.jsonl`, download it alongside the release files and add `--bundle release-provenance.intoto.jsonl` to the file verification commands below to verify using the published Sigstore bundle instead of retrieving the attestation from GitHub. The image verification is unchanged.

Checking is optional. You need a current [GitHub CLI](https://cli.github.com/), signed in with `gh auth login`; it fetches the signatures from GitHub. Replace `v5.0.0` with the release you install:

```sh
gh attestation verify oci://ghcr.io/bigtcze/tendo:v5.0.0 \
  --repo bigtcze/tendo \
  --signer-workflow bigtcze/tendo/.github/workflows/release.yml \
  --source-ref refs/tags/v5.0.0 \
  --deny-self-hosted-runners
gh attestation verify compose.yaml \
  --repo bigtcze/tendo \
  --signer-workflow bigtcze/tendo/.github/workflows/release.yml \
  --source-ref refs/tags/v5.0.0 \
  --deny-self-hosted-runners
```

Check `example.env` the same way before you edit it or copy settings from it; the check compares the file's contents, not its name, so a freshly downloaded `.env` from [install](install.md#2-create-your-settings-file) step 2 verifies too, but only before you change it. Each command exits with status 0 and, in a terminal, prints `Verification succeeded!`. Any other result means the file or image did not come from that release: do not use it, and report it as described in the [security policy](../../.github/SECURITY.md). A `compose.yaml` you edited no longer verifies; keep your own changes in `.env` or an override file.

The image check verifies the multi-platform image that the tag names, so it covers both `linux/amd64` and `linux/arm64`. Compose looks the tag up again when it pulls, so to run exactly the image you checked, pin it by digest. Print the digest:

```sh
docker buildx imagetools inspect ghcr.io/bigtcze/tendo:v5.0.0 --format '{{.Manifest.Digest}}'
```

Check it with `gh attestation verify oci://ghcr.io/bigtcze/tendo@sha256:...` and the same options as above, then set `TENDO_VERSION=v5.0.0@sha256:...` in `.env` with the full digest. Compose then pulls only that image. To update later, replace the whole value, digest included.

If a check of an older release fails with `expected SourceRepositoryRef to be refs/tags/...` and the file did not change in later releases, add `--limit 100`: identical files share one digest, and the CLI fetches 30 signatures by default.

### Check the source archive

The release also attaches `tendo-vX.Y.Z-source.tar.gz`, the tracked files of the release's commit in a `tendo-vX.Y.Z/` folder. It is the signed source of the release. GitHub's automatic **Source code (zip)** and **Source code (tar.gz)** downloads on the release page are generated from the tag and are **not signed**, so they cannot be checked this way. Use the attached file. The first release that carries it is the next one; earlier releases have no source archive.

Print the commit the archive was built from, then check the signature against that commit. Replace `vX.Y.Z` with the release you have:

```sh
gzip -dc tendo-vX.Y.Z-source.tar.gz | git get-tar-commit-id
gh attestation verify tendo-vX.Y.Z-source.tar.gz \
  --repo bigtcze/tendo \
  --signer-workflow bigtcze/tendo/.github/workflows/release.yml \
  --source-ref refs/tags/vX.Y.Z \
  --source-digest <commit printed above> \
  --deny-self-hosted-runners
```

`--source-digest` is optional. It additionally requires that the signing run built the commit you printed, so the signature covers that commit as well as the file. Without it, the check still proves that the file came from this workflow and tag. Changing one byte of the archive makes the check fail. The same rule as above applies: a result other than `Verification succeeded!` means do not use the file.

## Go back to an earlier version

An older Tendo cannot use a database whose schema version is newer than it supports. If an update advanced the schema and you start an older release on the same data volume, its startup stops with `database schema is newer than this application` (before 4.0, the separate `migrate` container stops with that message) and the app never reports ready. The data is not changed; starting the newer release again works.

To go back, set `TENDO_VERSION` to the earlier release, download that release's `compose.yaml`, and restore the backup you took before updating into a fresh installation, following the restore steps **of that earlier release**: open `https://github.com/bigtcze/tendo/blob/<tag>/docs/admin/backup-restore.md`, with the release tag such as `v3.0.0` in place of `<tag>`. Releases before 4.0 restore differently: they have no `ensure-role` command, and PostgreSQL creates the database role with the `postgres-init` script from that release's `compose.yaml` when the new data volume is first created. Changes made after that backup are lost, and the restore also undoes later security changes such as disconnected apps, removed members and deleted accounts; see [what a restore undoes](backup-restore.md#what-a-restore-undoes).

## Things an update does not change

- **Database passwords.** PostgreSQL stores the role passwords when its data volume is first created (or when the app first creates the restricted runtime role). An update never changes them, and the app never rewrites an existing role's password. Changing `POSTGRES_PASSWORD` or `TENDO_DATABASE_PASSWORD` in `.env` or a secret file does not change the stored password either, so the app cannot connect until you rotate it inside PostgreSQL as described in [rotate database passwords](configuration.md#rotate-database-passwords). Keep the current values in a private copy until then.
- **Your data volume.** `docker compose down` keeps it. Never add `--volumes` unless you mean to delete every household record.
- **Settings in `.env`.** Changed values apply when the app container is recreated, which `docker compose up -d` does when its configuration changed.
