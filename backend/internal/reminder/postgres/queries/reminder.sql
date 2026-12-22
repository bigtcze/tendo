-- Durable bookkeeping of the daily email reminder digest (#842, ADR 0027).
-- Only identifiers, dates and job state are touched here. No address, title or
-- message body is ever read or written by these statements.

-- name: ClaimHouseholdRun :one
-- Atomic per-household claim for one local day. Only the first caller whose
-- run_on is earlier than today wins; a concurrent or repeated scan gets no row.
INSERT INTO reminder_household_runs (household_id, run_on)
VALUES (sqlc.arg('household_id'), sqlc.arg('run_on'))
ON CONFLICT (household_id) DO UPDATE SET run_on = EXCLUDED.run_on
  WHERE reminder_household_runs.run_on < EXCLUDED.run_on
RETURNING household_id::text AS household_id;

-- name: InsertPendingDigest :exec
-- One digest job per recipient for the claimed day. A row from an earlier day is
-- replaced only when no send is still leased under it; a row already for this
-- day is left untouched.
INSERT INTO reminder_digests (household_id, user_id, digest_on, status, attempts, next_attempt_at, lease_expires_at)
VALUES (sqlc.arg('household_id'), sqlc.arg('user_id'), sqlc.arg('digest_on'), 'pending', 0, sqlc.arg('run_at'), NULL)
ON CONFLICT (household_id, user_id) DO UPDATE SET digest_on = EXCLUDED.digest_on, status = 'pending',
  attempts = 0, next_attempt_at = EXCLUDED.next_attempt_at, lease_expires_at = NULL
  WHERE reminder_digests.digest_on < EXCLUDED.digest_on
    AND (reminder_digests.status <> 'sending' OR reminder_digests.lease_expires_at <= EXCLUDED.next_attempt_at);

-- name: ListDueDigests :many
-- Digests that may run now: pending and due, or sending with an expired lease.
-- The caller filters to today's local day and closes older rows.
SELECT household_id::text AS household_id, user_id::text AS user_id, digest_on
FROM reminder_digests
WHERE (status = 'pending' AND next_attempt_at <= sqlc.arg('now'))
   OR (status = 'sending' AND lease_expires_at <= sqlc.arg('now'))
ORDER BY digest_on, household_id, user_id
LIMIT 200;

-- name: ClaimDigest :one
-- Atomic claim. The WHERE clause is re-evaluated by the database, so two scanners
-- can never both win the same attempt. attempts is bounded by the table CHECK.
UPDATE reminder_digests
SET status = 'sending', attempts = attempts + 1, next_attempt_at = NULL, lease_expires_at = sqlc.arg('lease_until')
WHERE household_id = sqlc.arg('household_id') AND user_id = sqlc.arg('user_id') AND digest_on = sqlc.arg('digest_on')
  AND attempts < sqlc.arg('max_attempts')
  AND ((status = 'pending' AND next_attempt_at <= sqlc.arg('now'))
    OR (status = 'sending' AND lease_expires_at <= sqlc.arg('now')))
RETURNING attempts;

-- name: FailExhaustedDigests :execrows
-- A send whose last allowed attempt expired without an outcome cannot be claimed
-- again. Ending it here keeps it out of the due list, where it would otherwise
-- crowd out other digests.
UPDATE reminder_digests SET status = 'failed', next_attempt_at = NULL, lease_expires_at = NULL
WHERE status = 'sending' AND lease_expires_at <= sqlc.arg('now') AND attempts >= sqlc.arg('max_attempts');

-- name: CloseStaleDigest :execrows
-- A digest left over from an earlier day never sends late: it is closed here.
UPDATE reminder_digests SET status = 'failed', next_attempt_at = NULL, lease_expires_at = NULL
WHERE household_id = sqlc.arg('household_id') AND user_id = sqlc.arg('user_id') AND digest_on = sqlc.arg('digest_on')
  AND status IN ('pending', 'sending');

-- name: MarkDigestDone :execrows
-- Guarded by the attempt number: a worker whose lease expired cannot overwrite
-- the state of a newer attempt.
UPDATE reminder_digests SET status = 'done', next_attempt_at = NULL, lease_expires_at = NULL
WHERE household_id = sqlc.arg('household_id') AND user_id = sqlc.arg('user_id') AND digest_on = sqlc.arg('digest_on')
  AND status = 'sending' AND attempts = sqlc.arg('attempt');

-- name: MarkDigestRetry :execrows
UPDATE reminder_digests SET status = 'pending', next_attempt_at = sqlc.arg('next_attempt_at'), lease_expires_at = NULL
WHERE household_id = sqlc.arg('household_id') AND user_id = sqlc.arg('user_id') AND digest_on = sqlc.arg('digest_on')
  AND status = 'sending' AND attempts = sqlc.arg('attempt');

-- name: MarkDigestFailed :execrows
UPDATE reminder_digests SET status = 'failed', next_attempt_at = NULL, lease_expires_at = NULL
WHERE household_id = sqlc.arg('household_id') AND user_id = sqlc.arg('user_id') AND digest_on = sqlc.arg('digest_on')
  AND status = 'sending' AND attempts = sqlc.arg('attempt');

-- name: ListSentForRecipient :many
SELECT item_id::text AS item_id, kind, cycle_on, last_sent_on
FROM reminder_sent
WHERE household_id = sqlc.arg('household_id') AND user_id = sqlc.arg('user_id');

-- name: UpsertSentReminders :execrows
-- Written after SMTP accepted the digest: one statement for every due reminder,
-- including the ones beyond the listed entries. The rows arrive as one JSON array
-- of {item_id, kind, cycle_on}; a JSON null cycle_on is a SQL NULL. The Go caller
-- skips a repeated key before it gets here (the first wins), because ON CONFLICT
-- cannot update one row twice in a single statement, and a failure after SMTP
-- accepted the mail would lose the record.
INSERT INTO reminder_sent (household_id, user_id, item_id, kind, cycle_on, last_sent_on)
SELECT sqlc.arg('household_id')::uuid, sqlc.arg('user_id')::uuid, t.item_id, t.kind, t.cycle_on, sqlc.arg('last_sent_on')::date
FROM jsonb_to_recordset(sqlc.arg('rows')::jsonb) AS t(item_id uuid, kind text, cycle_on date)
ON CONFLICT ON CONSTRAINT reminder_sent_key DO UPDATE SET last_sent_on = EXCLUDED.last_sent_on;

-- name: DeleteExpiredSent :execrows
-- Bounded retention. Safe because an expired record can no longer suppress a
-- reminder: attention is due again after 7 days anyway, and an advance is only
-- ever due on the single day 3 days before its own cycle date.
DELETE FROM reminder_sent AS r
WHERE r.ctid IN (SELECT old.ctid FROM reminder_sent AS old WHERE old.last_sent_on < sqlc.arg('cutoff')::date LIMIT sqlc.arg('batch')::integer);
