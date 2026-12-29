# Update Tendo

An update replaces three things together: the app image, `compose.yaml`, and any overlay files you use. Always take all of them from the same release. You can skip releases; you do not need to install the ones in between.

Run every command from the directory that holds Tendo's `compose.yaml` and `.env`, and use the same terminal for the whole procedure, because the commands share the variable `target`.

## Choose a version

Pick a release on the [releases page](https://github.com/bigtcze/tendo/releases) and read its notes, and the notes of any major version you skip. This guide sets `TENDO_VERSION` in `.env` to that exact release:

| `TENDO_VERSION` | What Compose runs |
| --- | --- |
| `vX.Y.Z` | Exactly that release. Recommended: the image cannot move ahead of your `compose.yaml`. |
| `vX.Y` or `vX` | The newest release of that line at the time you pull. |
| `latest` | The newest release at the time you pull, including a new major version. |

With the last two rows, `docker compose pull` can install an app that is newer than your `compose.yaml`. Do not use a plain `docker compose pull` as an update; follow the steps below.

Some starting versions need extra care. Every row that matches the version you run now applies:

| You run now | Before you update |
| --- | --- |
| 5.0.0 or older | These releases run PostgreSQL 18. For a release that runs PostgreSQL 19, step 3 below sends you to [Updating from PostgreSQL 18 to 19](#updating-from-postgresql-18-to-19). |
| 4.x or older | Read the [5.0 notes](https://github.com/bigtcze/tendo/releases/tag/v5.0.0). After the update, check that the installation has an [instance administrator](troubleshooting.md#no-instance-administrator). People stay signed in, but must sign in again once before they can change their password. |
| 3.x or older | Read the [4.0 notes](https://github.com/bigtcze/tendo/releases/tag/v4.0.0): household owners become administrators, and identity-provider sign-in and the API change. The separate `migrate` container is gone; `--remove-orphans` in the steps below removes it. |
| 1.x | The update rewrites every item once, so the first start takes longer. If you run your own PostgreSQL instead of the one in `compose.yaml`, the administrator role must be allowed to install the extensions `unaccent` and `pg_trgm` in the `public` schema. If either is already installed in another schema, move it first; otherwise the app does not start. |
| A Git checkout from before 1.0 | Start with [Moving from a Git checkout](#moving-from-a-git-checkout). |

### Pin the version you run now

Some guides need an exact release in `TENDO_VERSION`. If yours is `latest`, `vX` or `vX.Y`, set it to the release that is already running:

```sh
running=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$(docker compose images -q app)")
test -n "$running" && sed -i "s|^TENDO_VERSION=.*|TENDO_VERSION=$running|" .env
grep '^TENDO_VERSION=' .env
```

The last command must print an exact release. If it prints nothing, add the line `TENDO_VERSION=` with the output of `echo "$running"`. **Do not enter a newer release here:** the next start would update the app and the database without a backup. To change the version, follow [Update](#update).

## Update

You need free disk space for a database dump, and a few minutes in which nobody uses Tendo.

1. Set the release you are updating to, in place of `vX.Y.Z`:

   ```sh
   target=vX.Y.Z
   ```

   Then print the Tendo release, the PostgreSQL version and the database schema number you run now. Write them down; you need them if you go back:

   ```sh
   docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$(docker compose images -q app)"
   docker compose exec -T postgres psql -U postgres -d tendo -At -c 'SHOW server_version' -c 'SELECT max(version) FROM tendo_schema_migrations'
   ```

2. Save the current configuration in a private directory:

   ```sh
   (umask 077 && mkdir "before-$target" && cp -p compose*.yaml .env "before-$target"/)
   ```

   If the directory exists from an earlier attempt, the command stops and changes nothing. Rename the old directory and run it again.

3. Download the new Compose file under a temporary name and look at its images:

   ```sh
   curl -fsSL -o compose.new.yaml "https://github.com/bigtcze/tendo/releases/download/$target/compose.yaml"
   grep 'image:' compose.new.yaml
   ```

   Compare the number after `postgres:` with the PostgreSQL version from step 1. Only the major version, the part before the dot, matters:

   - **Same major version:** continue with step 4.
   - **You run 18 and the new file has 19:** stop here and continue with [Updating from PostgreSQL 18 to 19](#updating-from-postgresql-18-to-19).
   - **Anything else:** do not continue. Read the release notes for that PostgreSQL version.

   Optionally, [check that the release is genuine](#check-that-a-release-is-genuine). Use `compose.new.yaml` as the file name.

4. Stop the app and back up the database. The app stays stopped until step 6, so the backup holds everything:

   ```sh
   docker compose stop app
   (umask 077 && set -o noclobber && docker compose exec -T postgres pg_dump -U postgres -d tendo --format=custom > "before-$target/tendo.dump") && echo "Backup written"
   ```

   Continue only if it prints `Backup written`. To cancel the update at this point, run `docker compose up -d --wait`; nothing has changed yet.

5. Switch to the new release:

   ```sh
   mv compose.new.yaml compose.yaml
   sed -i "s|^TENDO_VERSION=.*|TENDO_VERSION=$target|" .env
   for f in compose.secrets.yaml compose.tls.yaml; do
     if [ -e "$f" ]; then
       curl -fsSL -o "$f" "https://raw.githubusercontent.com/bigtcze/tendo/$target/deploy/$f" || echo "FAILED: $f"
     fi
   done
   docker compose config --images
   ```

   The loop updates only the overlays you already use. The last command must list `ghcr.io/bigtcze/tendo` with your exact target and the PostgreSQL image from step 3. If it shows another Tendo version, `.env` has no `TENDO_VERSION` line; add `TENDO_VERSION=` with your target and run it again. If a line starts with `FAILED`, download that file before you go on.

   Your own changes belong in `.env` or `compose.override.yaml`. Changes made directly in `compose.yaml` are now only in the `before-…` directory.

6. Download the images and start:

   ```sh
   docker compose pull
   docker compose up -d --wait --remove-orphans
   ```

   The app migrates the database before it opens its port, and the command returns when the app is healthy. If it fails, read `docker compose logs --tail 50 app` and see [troubleshooting](troubleshooting.md#the-app-keeps-restarting), or [go back](#go-back-to-an-earlier-version).

7. Check the result. The first command prints the new version, the second `{"status":"ok"}`. If you changed `TENDO_HOST_PORT`, use it instead of `8080`; with [HTTPS on the app port](configuration.md#serve-https-between-the-proxy-and-tendo-optional), check through your proxy instead.

   ```sh
   docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$(docker compose images -q app)"
   curl --fail --show-error http://localhost:8080/health/ready
   ```

   Then sign in at your usual address and check your households, items and history.

8. See whether the release has new settings you want. They are optional unless the release notes say otherwise:

   ```sh
   curl -fsSL "https://github.com/bigtcze/tendo/releases/download/$target/example.env"
   ```

The `before-…` directory holds your passwords and all household data. Move it to [safe backup storage](backup-restore.md#what-a-backup-contains) and delete it from the server when you no longer need it to go back.

## Updating from PostgreSQL 18 to 19

PostgreSQL 19 cannot read the data files of PostgreSQL 18. This procedure dumps the database, creates an empty PostgreSQL 19 database in the same volume, and restores the dump into it. The PostgreSQL 18 files stay in the volume until you delete them in step 10, so you can go back.

Before you start:

- Finish steps 1 to 3 of [Update](#update) and keep the same terminal open. `target` must be set, and `compose.new.yaml` must show `postgres:19`.
- Have free space of about twice the size of the database, for the dump and for the second copy in the Docker volume.
- Keep `POSTGRES_PASSWORD` and `TENDO_DATABASE_PASSWORD` unchanged until you are done.

1. Stop the app and write the dump:

   ```sh
   docker compose stop app
   (umask 077 && test ! -e tendo-before-postgres-19.dump && docker compose exec -T postgres pg_dump -U postgres -d tendo --format=custom > tendo-before-postgres-19.dump && test -s tendo-before-postgres-19.dump) && echo "Backup written"
   ```

   Continue only if it prints `Backup written`. The command never overwrites an existing file. If one is left from an earlier attempt, rename it, for example `mv tendo-before-postgres-19.dump tendo-before-postgres-19.$(date +%F-%H%M).dump`, and run the step again.

2. Stop PostgreSQL. Do not add `--volumes` to any command in this procedure:

   ```sh
   docker compose stop
   ```

3. Rename the PostgreSQL 18 data directory inside the volume. Nothing is deleted, and the command fails if the new name is already taken:

   ```sh
   docker compose run --rm --no-deps --entrypoint sh postgres -ec 'mv -T /var/lib/postgresql/18/docker /var/lib/postgresql/18/docker-before-19'
   ```

4. Switch to the new release and download its images:

   ```sh
   mv compose.new.yaml compose.yaml
   sed -i "s|^TENDO_VERSION=.*|TENDO_VERSION=$target|" .env
   docker compose config --images
   docker compose pull
   ```

   The list must show `ghcr.io/bigtcze/tendo` with your exact target and `postgres:19`. If the Tendo version is wrong, `.env` has no `TENDO_VERSION` line; add `TENDO_VERSION=` with your target and run the last two commands again.

5. Start PostgreSQL alone. It creates an empty database:

   ```sh
   docker compose up -d --wait postgres
   ```

6. Confirm that the database is empty. The command must print `0`:

   ```sh
   docker compose exec -T postgres psql -U postgres -d tendo -At -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'"
   ```

   If it prints anything else, stop and [return to PostgreSQL 18](#return-to-postgresql-18).

7. Create the app's restricted database role, then restore the dump:

   ```sh
   docker compose run --rm --no-deps app ensure-role
   docker compose exec -T postgres pg_restore --exit-on-error --single-transaction -U postgres -d tendo < tendo-before-postgres-19.dump
   ```

   No output from `pg_restore` means success. On any error it writes nothing, so you can fix the cause and run it again.

8. Start Tendo. The app applies the remaining migrations before it reports healthy:

   ```sh
   docker compose up -d --wait --remove-orphans
   ```

9. Check the result as in [Update](#update), steps 7 and 8.

10. When you are sure you will not go back, delete the old files from the volume. **This is permanent.** Afterwards the dump from step 1 is the only copy of the PostgreSQL 18 data:

    ```sh
    docker compose run --rm --no-deps --entrypoint sh postgres -ec 'rm -rf /var/lib/postgresql/18/docker-before-19 /var/lib/postgresql/19/docker-rolled-back'
    ```

    Move `tendo-before-postgres-19.dump` and the `before-…` directory to safe backup storage.

If you started the new release without step 3, PostgreSQL 19 refuses to start and leaves the data untouched. See [PostgreSQL refuses to start after the update](troubleshooting.md#postgresql-refuses-to-start-after-the-update).

### Return to PostgreSQL 18

This works after step 3 and until you run step 10. **Everything changed since the dump in step 1 is lost**, because the PostgreSQL 18 files stopped changing then. A dump made by PostgreSQL 19 cannot be restored into PostgreSQL 18, so there is no way to carry later changes back.

1. Stop the stack and keep the volume:

   ```sh
   docker compose down
   ```

2. Move the PostgreSQL 19 files aside and the PostgreSQL 18 files back:

   ```sh
   docker compose run --rm --no-deps --entrypoint sh postgres -ec 'if [ -e /var/lib/postgresql/19/docker ]; then mv -T /var/lib/postgresql/19/docker /var/lib/postgresql/19/docker-rolled-back; fi && mv -T /var/lib/postgresql/18/docker-before-19 /var/lib/postgresql/18/docker'
   ```

   If it fails, do not start anything; read the error first. If the reason is that `docker-rolled-back` exists from an earlier return, delete that copy with the command in step 5 and try again.

3. Put back the configuration you saved. If you opened a new terminal, first set `target` again to the release you are leaving:

   ```sh
   cp -p "before-$target"/compose*.yaml "before-$target/.env" .
   grep '^TENDO_VERSION=' .env
   ```

   `TENDO_VERSION` must be the exact release you ran before, as you wrote it down, for example `v5.0.0`. If it is `latest`, `v5` or missing, set the exact release now; otherwise Compose starts a newer app. If you changed the database passwords after the update, the PostgreSQL 18 files still use the old ones, which the saved `.env` contains.

4. Start the earlier release and check it:

   ```sh
   docker compose up -d --wait
   curl --fail --show-error http://localhost:8080/health/ready
   ```

5. The volume still holds the PostgreSQL 19 copy with your household data. When you no longer need it, delete it permanently:

   ```sh
   docker compose run --rm --no-deps --entrypoint sh postgres -ec 'rm -rf /var/lib/postgresql/19/docker-rolled-back'
   ```

To try the update again, start from [Update](#update) step 1 and write a new dump.

## Go back to an earlier version

If you moved from PostgreSQL 18 to 19, use [Return to PostgreSQL 18](#return-to-postgresql-18) instead.

Whether you lose data depends on the database schema. An older app refuses to start on a newer schema and changes nothing, so it is safe to try:

1. Save the current configuration, then put back the one from before the update. If you opened a new terminal, first set `target` again to the release you are leaving:

   ```sh
   docker compose stop
   (umask 077 && mkdir "after-$target" && cp -p compose*.yaml .env "after-$target"/) && cp -p "before-$target"/compose*.yaml "before-$target/.env" .
   grep '^TENDO_VERSION=' .env
   ```

   If `after-…` already exists, nothing is copied. If `TENDO_VERSION` already shows the earlier release, this step is done; continue with step 2. Otherwise rename the directory and run the step again. Delete `after-…` when you no longer need it, because it contains your passwords.

   `TENDO_VERSION` must be the exact release you ran before, as you wrote it down. If it is `latest`, `vX` or missing, set the exact release now. If you changed settings or [rotated the database passwords](configuration.md#rotate-database-passwords) after the update, copy those values from `after-…/.env`; PostgreSQL keeps the new passwords.

2. Start it:

   ```sh
   docker compose up -d --wait
   ```

   - **The app becomes healthy:** you are back, and no data is lost.
   - **The start fails, and `docker compose logs --tail 20` shows `database schema is newer than this application`:** the update changed the schema. Your data is unchanged. Continue with step 3, or return to the newer release:

     ```sh
     cp -p "after-$target"/compose*.yaml "after-$target/.env" .
     docker compose up -d --wait --remove-orphans
     ```

3. Restore the backup from before the update into a new installation. **Everything changed after that backup is lost**, including security changes such as removed members and disconnected apps; see [what a restore undoes](backup-restore.md#what-a-restore-undoes).

   Run `docker compose down` here. It keeps the data volume; **never add `--volumes`**. Then create a directory with a different name, so that Compose gives it a new, empty volume and the current data stays untouched. Follow [Restore onto a fresh installation](backup-restore.md#restore-onto-a-fresh-installation) there, with `compose*.yaml`, `.env` and `tendo.dump` from `before-…`, and the [other configuration files](backup-restore.md#configuration-files-to-keep) from this directory.

   Releases before 4.0 restore differently. Use the guide of that release: `https://github.com/bigtcze/tendo/blob/<tag>/docs/admin/backup-restore.md`, with the release, for example `v3.0.0`, in place of `<tag>`.

If you use `TENDO_TOKEN_DIGEST=sha3-256`, read [its downgrade warning](configuration.md#switch-the-token-digest-algorithm) before you go back.

## Moving from a Git checkout

Before 1.0, Tendo was built from a `git clone`. Move such an installation to the published 1.0.0 first, then update it like any other. Stay in the same directory: Compose names the data volume after it, so another directory name starts with an empty database.

1. Check that `docker compose version` reports 2.23.1 or newer, and [back up](backup-restore.md#back-up).
2. Switch the checkout to 1.0.0. Do not use `git pull`: the current branch needs PostgreSQL 19 and cannot start on your data.

   ```sh
   git fetch --tags origin
   git checkout v1.0.0
   ```

3. Set `TENDO_VERSION=v1.0.0` in `.env`; add the line if it is missing. Then start the published image:

   ```sh
   docker compose pull
   docker compose up -d --wait
   ```

4. Sign in and check your data, then follow [Update](#update).

## Check that a release is genuine

This check is optional. Releases from 5.0.0 on are signed by the project's release workflow with [Sigstore](https://www.sigstore.dev/) build provenance, published as GitHub artifact attestations. The signature covers the app image, `compose.yaml`, `example.env`, from 5.2.0 the source archive, and the `SHA256SUMS` checksum file that the release workflow writes for the three files. There is no public key to download: a genuine signature names the repository `bigtcze/tendo`, the workflow `.github/workflows/release.yml` and the release tag, and the commands below require all three.

You need a current [GitHub CLI](https://cli.github.com/), signed in with `gh auth login`. Set the release, then check the image and the Compose file:

```sh
target=vX.Y.Z
gh attestation verify "oci://ghcr.io/bigtcze/tendo:$target" \
  --repo bigtcze/tendo \
  --signer-workflow bigtcze/tendo/.github/workflows/release.yml \
  --source-ref "refs/tags/$target" \
  --deny-self-hosted-runners
gh attestation verify compose.yaml \
  --repo bigtcze/tendo \
  --signer-workflow bigtcze/tendo/.github/workflows/release.yml \
  --source-ref "refs/tags/$target" \
  --deny-self-hosted-runners
```

Each command prints `Verification succeeded!` and exits with status 0. **On any other result, do not use the file or image**, and report it as described in the [security policy](../../.github/SECURITY.md).

- Check files before you edit them. A changed file no longer verifies. A freshly downloaded `example.env` verifies under any file name, also as `.env`, until you edit it.
- Releases from the workflow that writes `SHA256SUMS` attach it, with the checksums of `compose.yaml`, `example.env` and the source archive. Download it next to those files and check them with `sha256sum -c SHA256SUMS`, then check the file itself with `gh attestation verify SHA256SUMS` as above. Earlier releases do not have it.
- If the release has a `release-provenance.intoto.jsonl` file, you can download it and add `--bundle release-provenance.intoto.jsonl` to the file checks, so that the signature is read from that file instead of from GitHub.
- If a check of an older release fails with `expected SourceRepositoryRef to be refs/tags/...`, add `--limit 100`. Identical files in several releases share one list of signatures, and the command reads only 30 by default.
- Overlays and proxy examples downloaded from `raw.githubusercontent.com` are not signed one by one. To use verified copies, take them from the `deploy/` directory of the source archive.

### Pin the image you checked

A tag is looked up again at every pull. To run exactly the image you checked, print its digest:

```sh
docker buildx imagetools inspect "ghcr.io/bigtcze/tendo:$target" --format '{{.Manifest.Digest}}'
```

Verify `oci://ghcr.io/bigtcze/tendo@sha256:...` with the same options, then set `TENDO_VERSION=vX.Y.Z@sha256:...` in `.env`. The digest covers both `linux/amd64` and `linux/arm64`. At the next update, replace the whole value.

### Check the source archive

Releases from 5.2.0 on attach `tendo-vX.Y.Z-source.tar.gz`, the files of the release's commit. GitHub's automatic **Source code** downloads are **not signed** and cannot be checked this way.

```sh
commit=$(gzip -dc "tendo-$target-source.tar.gz" | git get-tar-commit-id)
gh attestation verify "tendo-$target-source.tar.gz" \
  --repo bigtcze/tendo \
  --signer-workflow bigtcze/tendo/.github/workflows/release.yml \
  --source-ref "refs/tags/$target" \
  --source-digest "$commit" \
  --deny-self-hosted-runners
```

`--source-digest` also requires that the archive was built from the commit it names.

### Check the software bill of materials

Releases published by the release workflow with a per-platform SBOM attest one SPDX 2.3 document for each platform, `linux/amd64` and `linux/arm64`. The document is attested to that platform's manifest digest, not to the index, and it is not a release file. Releases published before this workflow have no SBOM to check. The commands below need `docker buildx`, `jq` and the GitHub CLI.

Get the manifest digest of your platform from the image index. Set `platform` to the platform the host runs:

```sh
target=vX.Y.Z
platform=linux/amd64
digest=$(docker buildx imagetools inspect "ghcr.io/bigtcze/tendo:$target" --raw |
  jq -r --arg os "${platform%/*}" --arg arch "${platform#*/}" '.manifests[] | select(.platform.os == $os and .platform.architecture == $arch) | .digest')
echo "$digest"
```

Verify the SBOM attestation of that digest and write the SPDX document to a file. The document is the `predicate` of the verified statement, so the signature covers its content:

```sh
gh attestation verify "oci://ghcr.io/bigtcze/tendo@$digest" \
  --repo bigtcze/tendo \
  --signer-workflow bigtcze/tendo/.github/workflows/release.yml \
  --source-ref "refs/tags/$target" \
  --predicate-type https://spdx.dev/Document/v2.3 \
  --deny-self-hosted-runners \
  --format json --jq '.[0].verificationResult.statement.predicate' \
  > "tendo-$target-${platform#linux/}.spdx.json"
```

**If the command exits with an error, do not use the file, and delete it.** Only a successful run writes a document you can trust. The document covers the Go standard library and modules, the base image OS packages and the frontend packages that the bundle contains, plus the frontend's direct dependencies from `frontend/package.json`. It leaves out build-only tools, and the Go toolchain's `zoneinfo.zip`, which is data, not a package. It does not list small runtime helpers that the build tool injects into the bundle, such as Vite's module-preload polyfill.

## Things an update does not change

- **Database passwords.** PostgreSQL stores them in the data volume. Editing them in `.env` or a secret file locks the app out until you [rotate them](configuration.md#rotate-database-passwords) inside PostgreSQL too.
- **Your data volume.** `docker compose down` keeps it. `docker compose down --volumes` deletes every household record.
- **Your settings.** New settings use their defaults until you add them to `.env`.
