-- +goose Up
-- #842: durable bookkeeping of the daily email reminder digest (ADR 0027).
--
-- Only identifiers, dates and job state are stored. No address, title, subject
-- name or message body is ever written here: content is read fresh from the
-- owning modules immediately before each send.
--
-- Every row is scoped by household. The sent-reminder rows reference the
-- household membership and the item, so removing a member, deleting an account
-- or deleting a household removes their bookkeeping through ON DELETE CASCADE.

-- One row per household: the local day its digest run was claimed. A claim is
-- one atomic upsert that succeeds only while run_on is earlier than today.
CREATE TABLE reminder_household_runs (
 household_id uuid PRIMARY KEY REFERENCES households(id) ON DELETE CASCADE,
 run_on date NOT NULL
);

-- One digest job per recipient of a household for the day it was claimed.
-- status: pending (waiting for next_attempt_at), sending (leased until
-- lease_expires_at), done (accepted by SMTP or nothing to send), failed (ended
-- without a retry). attempts counts claims of this digest day.
CREATE TABLE reminder_digests (
 household_id uuid NOT NULL,
 user_id uuid NOT NULL,
 digest_on date NOT NULL,
 status text NOT NULL CHECK (status IN ('pending','sending','done','failed')),
 attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
 next_attempt_at timestamptz NULL,
 lease_expires_at timestamptz NULL,
 PRIMARY KEY (household_id, user_id),
 CONSTRAINT reminder_digests_lease_pair CHECK ((status = 'sending') = (lease_expires_at IS NOT NULL)),
 FOREIGN KEY (user_id, household_id) REFERENCES household_memberships(user_id, household_id) ON DELETE CASCADE
);

-- One record per reminder that a successful digest accepted. cycle_on is the
-- attention_on of the item cycle it belongs to (NULL when the item has no date).
-- last_sent_on is the local day of the latest accepted send for that key.
CREATE TABLE reminder_sent (
 household_id uuid NOT NULL,
 user_id uuid NOT NULL,
 item_id uuid NOT NULL,
 kind text NOT NULL CHECK (kind IN ('advance','attention')),
 cycle_on date NULL,
 last_sent_on date NOT NULL,
 CONSTRAINT reminder_sent_key UNIQUE NULLS NOT DISTINCT (household_id, user_id, item_id, kind, cycle_on),
 FOREIGN KEY (household_id, item_id) REFERENCES items(household_id, id) ON DELETE CASCADE,
 FOREIGN KEY (user_id, household_id) REFERENCES household_memberships(user_id, household_id) ON DELETE CASCADE
);
CREATE INDEX reminder_sent_last_sent_on_idx ON reminder_sent(last_sent_on);

REVOKE ALL ON reminder_household_runs, reminder_digests, reminder_sent FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE (run_on) ON reminder_household_runs TO tendo;
GRANT SELECT, INSERT ON reminder_digests TO tendo;
GRANT UPDATE (digest_on, status, attempts, next_attempt_at, lease_expires_at) ON reminder_digests TO tendo;
GRANT SELECT, INSERT, DELETE ON reminder_sent TO tendo;
GRANT UPDATE (last_sent_on) ON reminder_sent TO tendo;

-- +goose Down
-- Lossy by necessity: this drops the reminder bookkeeping. After a downgrade and
-- a re-upgrade, reminders already sent may be sent again once, and a digest that
-- was pending is simply re-created by the next morning's run.
REVOKE ALL ON reminder_sent FROM tendo;
DROP TABLE reminder_sent;
REVOKE ALL ON reminder_digests FROM tendo;
DROP TABLE reminder_digests;
REVOKE ALL ON reminder_household_runs FROM tendo;
DROP TABLE reminder_household_runs;
