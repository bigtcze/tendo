# Back up and restore Tendo

All Tendo data lives in PostgreSQL: accounts, households, members, invitations, people and things, items, completion history, installation administrators, connected AI apps with their settings, and the records of administrative changes. A standard PostgreSQL dump is a complete backup. There is no Tendo-specific backup format.

Run every command from the directory that holds Tendo's `compose.yaml` and `.env`.

## What a backup contains

Store the archive privately. It contains every household record, plus:

- password hashes;
- digests of login sessions;
- digests of pending invitation links (accepted, revoked and expired invitations keep no digest; an unfinished single sign-on started from an invitation link keeps a copy until the first cleanup after that sign-on expires, about half an hour while the app runs, and a backup taken with the app stopped can still hold such a copy, which no longer matches a usable invitation once that invitation is accepted, revoked or expired);
- digests of outstanding password reset links;
- digests of the access and refresh tokens, unused authorization codes and pending connection requests of connected AI apps (MCP).

Digests are not the original secrets, but they still let a restored copy accept them. Login sessions that had not expired when you took the backup work again after a restore. An invitation link that was still pending also works again until it expires. A password reset link that had not been used or cancelled is usable again after a restore until its 24-hour lifetime ends, so treat every outstanding link as a live credential: cancel links that should not survive, or warn the people who hold them.

An AI app token that was valid when you took the backup is accepted again after a restore until it would have expired: a refresh token after 30 days without use, and every connection 90 days after it was approved. Anyone holding such a token, not only the app, can use it. An app that renewed its tokens after the backup holds tokens the restored copy does not know, so it has to be connected again; disconnect its old entry under **Connected apps** as well.

Keep backups off the server in encrypted, access-controlled storage.

The archive does **not** contain your `.env` file, PostgreSQL role passwords, or the OIDC client secret. Keep a private copy of your configuration separately.

### What a restore undoes

A restore returns the installation to the moment of the backup and undoes everything that happened after it, including security changes:

- AI apps disconnected later are connected again, and sessions that were signed out are valid again;
- a member removed later, or who left, is a member again, with their role at the time of the backup;
- an administrator who was demoted later, or whose installation administrator rights were removed, has them again;
- an account deleted later exists again, with the personal details that the deletion removed, and so do its sessions, sign-in methods and connected apps. Older backups keep those details until you delete the backups themselves;
- password changes, password resets and AI app settings changed later are back at their earlier values.

After a restore, repeat each of these changes that you still want: disconnect the apps again, remove the members again, delete the accounts again and change the passwords again. Ask everyone to check their **Connected apps** in **Your account**; installation administrators can also disconnect an account's apps in the Admin center under **Accounts**, **AI apps**.

## Back up

1. Stop the app so nothing changes during the backup. PostgreSQL keeps running:

   ```sh
   docker compose stop app
   ```

2. Write the backup to a private file:

   ```sh
   umask 077
   docker compose exec -T postgres pg_dump -U postgres -d tendo --format=custom > tendo-backup.dump
   ```

3. Check that the file is not empty, then start the app again:

   ```sh
   test -s tendo-backup.dump && docker compose up -d
   ```

Do not publish PostgreSQL on a host or network port to make a backup.

## Restore onto a fresh installation

Use this after losing a server, or when moving Tendo to another one. The target must be a **new, empty** installation, with a new data volume. Never restore over a database that already holds Tendo data.

1. Prepare the new installation as in [install](install.md) steps 1–2, but **do not start it yet**. Use the same Tendo version (`TENDO_VERSION` and that release's `compose.yaml`), and a `.env` with the same `TENDO_PUBLIC_URL`, OIDC settings and `TENDO_MCP_ENABLED` you had before. Connected AI apps are bound to `TENDO_PUBLIC_URL`, and with `TENDO_MCP_ENABLED` unset they cannot connect at all. You can generate new database passwords; the backup does not depend on them. Leave `TENDO_SETUP_TOKEN` empty, because the restored data already has an administrator.

2. Start only PostgreSQL. This creates the empty `tendo` database:

   ```sh
   docker compose up -d --wait postgres
   ```

3. Confirm that the database is empty. The command must print `0`:

   ```sh
   docker compose exec -T postgres psql -U postgres -d tendo -At -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'"
   ```

   If it prints anything else, stop: this is not a fresh installation.

4. Create the restricted runtime role without applying migrations or touching data. The dump does not contain role passwords, so this uses the new `.env` passwords:

   ```sh
   docker compose run --rm --no-deps app ensure-role
   ```

5. Restore the backup. On any error, nothing is written:

   ```sh
   docker compose exec -T postgres pg_restore --exit-on-error --single-transaction -U postgres -d tendo < tendo-backup.dump
   ```

6. Start Tendo. The app validates the restored schema before it serves HTTP:

   ```sh
   docker compose up -d --wait
   ```

7. Sign in with your usual login and check your household, people and things, items, and history.

To keep the old installation's data volume untouched while you check the restore on the same machine, give the new installation its own Compose project name, for example `docker compose -p tendo-restored …` in every command above. Stop the old app first, so both installations never use the same port.

Restore with the same PostgreSQL image version that `compose.yaml` uses for your Tendo release. PostgreSQL cannot restore into an older major version.

## Test a backup without touching your installation

You can restore a backup into a separate database next to the live one. Tendo does not use that database:

```sh
docker compose exec -T postgres sh -ec 'createdb -U postgres tendo_restore_test && pg_restore --exit-on-error --single-transaction -U postgres -d tendo_restore_test' < tendo-backup.dump
```

`createdb` fails if the name already exists, so the restore never runs over an existing database. Inspect the result with `psql`, then remove the test database:

```sh
docker compose exec -T postgres dropdb -U postgres tendo_restore_test
```

Double-check the database name before running `dropdb`. Never drop `tendo`.

## How this is tested

An automated check runs on every change:

- `bash scripts/household-backup-smoke.sh` follows the steps above end to end. It builds a household through the app: administrator, member, people and things, one-off, fixed, and after-completion items, completion history including an undone completion, archived records, and a pending invitation. It adds the newer installation data too: a revoked invitation, a removed member, a deleted account, installation administrators granted by setup and by the `instance-admin grant` command (one of them revoked by the deletion), connected AI apps (one live, one disconnected, and one disconnected by the account deletion) with their token digests, and an administrator's AI-app override. It backs that household up with the backup command and restores it into a second installation with new database passwords. It then checks that every household, member, subject, item, history, invitation, connected-app, account and AI-app policy response is identical, that Unicode and literal-search list/summary results match before and after restore, that every table has the same rows with the same content, and that the restored app still works. Post-restore item edits and creation also verify search trigger behavior and ACLs; the search extensions, functions, and index are included by PostgreSQL's standard dump.
- After the restore it checks that sign-in, an existing session, a repeated completion request, undo, new records, and the pending invitation all work; that the restored installation administrator keeps their access, the deleted account cannot sign in, the removed member stays out, and the revoked invitation stays unusable; that a connected AI app keeps working, that replaying a refresh token used before the backup still disconnects it, that the app disconnected by the deletion stays disconnected, and that the administrator's override still turns AI apps off for that account; and that the restricted database role still cannot delete history or a household.
- Permanent household deletion is not a backup concern for the runtime role. The restricted database role still cannot issue a raw `DELETE` on `households`: that statement is refused, because the cascade into history would otherwise be silent. A household is removed only through the audited `public.delete_household` function, which the application calls for a household administrator or an instance administrator ([ADR 0025](../adr/0025-household-rename-and-deletion.md)). A deletion is recorded in `household_deletions`, but it is not undone by restoring the earlier backup of the same installation; restore a backup taken before the deletion to bring the household back.
- The same check then verifies restore safety with that real backup: the side-by-side test restore above works, restoring into an existing database is refused without changing it, and a truncated archive fails without leaving partial data behind.

Neither check covers point-in-time recovery (WAL archiving) or backups of the host itself.
