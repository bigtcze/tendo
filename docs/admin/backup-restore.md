# Back up and restore Tendo

All Tendo data lives in PostgreSQL, so a standard PostgreSQL dump is a complete backup of the data. Your configuration is separate and needs its own copy.

Run every command from the directory that holds Tendo's `compose.yaml` and `.env`.

## Back up

You need free disk space for the dump. Tendo is unavailable while the dump is written.

1. Stop the app so that nothing changes during the backup. PostgreSQL keeps running:

   ```sh
   docker compose stop app
   ```

2. Write the dump to a new private file:

   ```sh
   backup="tendo-backup-$(date +%Y%m%d-%H%M%S).dump"
   (umask 077 && set -o noclobber && docker compose exec -T postgres pg_dump -U postgres -d tendo --format=custom > "$backup") && echo "Backup written: $backup"
   ```

   The backup is good only if it prints `Backup written`. Otherwise delete the incomplete file and read the error. An existing file is never overwritten.

3. Start the app again, whether or not the backup succeeded:

   ```sh
   docker compose up -d --wait
   ```

4. Check that PostgreSQL can read the file. It must print `Readable`:

   ```sh
   docker compose exec -T postgres pg_restore --list < "$backup" > /dev/null && echo "Readable"
   ```

   Only a [test restore](#test-a-backup-without-touching-your-installation) proves that the whole backup can be restored. Do one from time to time.

5. Copy the dump off the server to encrypted, access-controlled storage. Copy the [configuration files](#configuration-files-to-keep) too, because the dump does not contain them.

Never publish PostgreSQL on a host or network port to make a backup.

## Configuration files to keep

Keep these from Tendo's directory, as far as you have them:

- `.env` and every `compose*.yaml`;
- the directories `secrets`, `tls` and `tls-ca`;
- the reverse proxy's files: the `certs` directory, and `Caddyfile`, `nginx.conf`, or `traefik.yml` and `traefik-dynamic.yml`;
- anything else that your `compose.override.yaml` mounts.

They contain passwords and private keys, so store them as safely as the dump. `cp -a` keeps their permissions.

## What a backup contains

Treat a dump like a password. It holds every household record, password hashes, and digests of login sessions, pending invitation links, unused password reset links, and the tokens of connected AI apps.

A digest is not the original secret, but a restored copy accepts the secret again:

- **Login sessions** that had not expired work again, up to 30 days after sign-in.
- **Invitation links** that were pending work again until they expire.
- **Password reset links** that were unused work again until their 24 hours end.
- **AI app tokens** work again until they would have expired: 30 days without use, and at most 90 days after the app was approved. Anyone who holds such a token can use it, not only the app. An app that renewed its tokens after the backup has to be connected again; disconnect its old entry under **Connected apps**.

Invitations that were accepted, revoked or expired keep no usable digest.

The dump does **not** contain `.env`, the PostgreSQL role passwords, or the identity provider's client secret.

### What a restore undoes

A restore returns everything to the moment of the backup, including security changes:

- AI apps that were disconnected later are connected again, and sessions that were signed out are valid again.
- Members who were removed or left are members again, with their earlier role.
- Administrators who lost their rights later have them again.
- Accounts and households that were deleted later exist again, with their personal details.
- Passwords and AI app settings are back at their earlier values.

After a restore, repeat every one of these changes that you still want. Cancel invitation and reset links that should not survive. Ask everyone to check **Connected apps** in **Account settings**; an installation administrator can also disconnect an account's apps in the Admin center under **Accounts**, **AI apps**.

Deleting an account or a household does not remove it from older backups. Delete those backups when the data must be gone for good.

## Restore onto a fresh installation

Use this after losing a server, to move Tendo to another one, or to [go back to an earlier version](update.md#go-back-to-an-earlier-version). Restore only into a **new, empty** installation, never over existing Tendo data.

You need the dump, your saved configuration, and the version you ran when you made the backup. The dump can be restored into the same or a newer PostgreSQL major version, never an older one: a dump from PostgreSQL 19 does not restore into a Tendo release that runs PostgreSQL 18.

To restore on the same machine, first run `docker compose down` in the old directory, so that its ports and networks are free. This keeps the data volume; **never add `--volumes`**. Then use a directory with a different name. Compose names the volume after the directory, so the old data stays untouched. If your `.env` sets `COMPOSE_PROJECT_NAME`, change that value too.

1. Prepare the new directory, but **do not start Tendo yet**. Put in all the saved [configuration files](#configuration-files-to-keep). If a file that `compose.override.yaml` mounts is missing, the proxy cannot start. Without a saved configuration, follow [install](install.md) steps 1 and 2 with the `compose.yaml` of the release you ran.

   In `.env`, check these values:

   - `TENDO_VERSION` is the exact release the backup comes from.
   - `TENDO_PUBLIC_URL`, the OIDC settings and `TENDO_MCP_ENABLED` are the same as before. Connected AI apps work only at the same address.
   - `TENDO_SETUP_TOKEN` is empty, because the restored data already has an administrator. In secret-file mode, `secrets/setup_token` is empty.
   - The two database passwords may be new; the dump does not depend on them.

2. Copy the dump into the directory and set its name:

   ```sh
   backup=tendo-backup-YYYYMMDD-HHMMSS.dump
   test -s "$backup" && echo "Found"
   ```

3. Start only PostgreSQL. This creates an empty database:

   ```sh
   docker compose up -d --wait postgres
   ```

4. Confirm that it is empty. The command must print `0`:

   ```sh
   docker compose exec -T postgres psql -U postgres -d tendo -At -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'"
   ```

   **If it prints anything else, stop.** This volume already holds data; go back to step 1 and use another directory name.

5. Create the app's restricted database role:

   ```sh
   docker compose run --rm --no-deps app ensure-role
   ```

6. Restore the dump:

   ```sh
   docker compose exec -T postgres pg_restore --exit-on-error --single-transaction -U postgres -d tendo < "$backup"
   ```

   No output means success. On any error nothing is written, so you can fix the cause and run it again.

7. Start Tendo and check that it is ready:

   ```sh
   docker compose up -d --wait
   curl --fail --show-error http://localhost:8080/health/ready
   ```

   It prints `{"status":"ok"}`. If you changed `TENDO_HOST_PORT`, use it instead of `8080`; with [HTTPS on the app port](configuration.md#serve-https-between-the-proxy-and-tendo-optional), check through your proxy instead.

8. Sign in with your usual login, check your households, people and things, items and history, and then work through [what a restore undoes](#what-a-restore-undoes).

`ensure-role` exists since Tendo 4.0. To restore into an older release, follow the guide of that release: `https://github.com/bigtcze/tendo/blob/<tag>/docs/admin/backup-restore.md`, with the release, for example `v3.0.0`, in place of `<tag>`.

## Test a backup without touching your installation

This restores the dump into a separate database next to the live one, which Tendo does not use. You need free space for a second copy of the data.

1. Set the name of the dump and restore it:

   ```sh
   backup=tendo-backup-YYYYMMDD-HHMMSS.dump
   docker compose exec -T postgres sh -ec 'createdb -U postgres tendo_restore_test && pg_restore --exit-on-error --single-transaction -U postgres -d tendo_restore_test' < "$backup" && echo "Restored"
   ```

   The backup is good if it prints `Restored`. If the database `tendo_restore_test` already exists, the command stops and changes nothing.

2. Compare a few numbers with what you expect:

   ```sh
   docker compose exec -T postgres psql -U postgres -d tendo_restore_test -c 'SELECT (SELECT count(*) FROM households) AS households, (SELECT count(*) FROM user_accounts) AS accounts, (SELECT count(*) FROM items) AS items'
   ```

3. Delete the test database, also after a failed restore. Check the name before you press Enter, and **never drop `tendo`**:

   ```sh
   docker compose exec -T postgres dropdb -U postgres tendo_restore_test
   ```

Tendo has no built-in schedule for backups and no point-in-time recovery.
