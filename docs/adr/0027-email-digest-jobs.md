# ADR 0027: Daily household email digests

Status: accepted

Implements [Issue #842](https://github.com/bigtcze/tendo/issues/842). Builds on the optional SMTP transport and the shared email template (`internal/platform/email`), and on each account's own notification preferences and verified destination (`internal/identity`).

## Context

Tendo can send mail, and people can save reminder preferences, but nothing sent the reminders. Issue #842 asks for one email per household per day, to each member who opted in, listing the items that need attention and the items coming up in three days. Several constraints shape the design:

- The app runs as one process with one PostgreSQL database. No queue, cron sidecar or web push is added.
- A slow or failing mail server must not hold database connections or block other requests.
- Restarts, a second app instance and a retry must not turn one day's digest into several.
- Mail is an outbound side effect that cannot be rolled back. An email delivered once cannot be recalled, so no design can guarantee exactly-once delivery across a crash.

## Decision

- **Durable job state in its own tables.** Migration 036 adds `reminder_household_runs` (one claimed run per household per local day), `reminder_digests` (one job per current member per household day; opt-in and destination are checked at send time, with status `pending`, `sending`, `done` or `failed`, an attempt count, a retry time and a lease) and `reminder_sent` (one row per item, kind and cycle that was reminded, with the last sent day). The tables store no addresses, titles or bodies. The restricted runtime role gets only the grants the store uses; it has no `DELETE` on digests and no `TRUNCATE` on any reminder table.
- **A ticker, not a queue.** The job runs once at startup and then every minute inside `serve()`. It is not started when SMTP is disabled. The scan has no total budget: it runs under the parent context, every database call and every send is bounded on its own, and it stops on shutdown before the pool closes.
- **Claims are atomic.** A household's run for a day is claimed in the same transaction that inserts its pending digests. A failed insert rolls the claim back, so the same local day is retried instead of being lost. Two concurrent scanners cannot both claim the same run.
- **Each digest is claimed by a lease.** A digest is claimed when it is `pending` and due, or `sending` with an expired lease. The lease covers the worst case of one attempt: one send budget plus four database calls, plus a margin. A crashed attempt is recovered by a later scan after its lease expires, and the attempt count bounds the retries.
- **Everything is read again after the claim.** After a claim the job re-reads the member, its preference, its destination, the household's candidate items and the sent records. If nothing is due, or the member is no longer eligible, the digest ends without mail. The clock is read again for each digest, so a slow scan never reuses a stale instant.
- **Due rules are pure.** An attention item is due when no attention record exists for its cycle, or when seven days have passed since its last attention record. An advance notice is due only when the member opted in, the item's date is three days away, and no advance record exists for that cycle. Advance records never change the attention cadence. The rules live in `internal/reminder/plan.go`, with sent records indexed by key.
- **Retries stay on the same local day.** A transient failure (network, TLS, authentication, a 4xx reply or a mail-stage error) is retried after 5, 15, 60 and 180 minutes, at most five attempts, and only while the retry falls on the same local day. A permanent 5xx at the recipient or data stage, or an address the mail layer refuses before any connection, ends that day for that person. The SMTP classification lives in `cmd/tendo/reminder_adapter.go`; the reminder module imports no SMTP types.
- **Sent records are written in one transaction after a send.** The digest is marked `done` in the same transaction, guarded by the attempt number, so a stale attempt cannot change a newer one. The sent records are not guarded: the message was already accepted, so they are always written, in a single set-based statement. Items beyond the 50 listed in the email are still recorded as sent.
- **Pages and retention are bounded.** Candidate items are read in keyset pages of 500, so every item is considered however many a household has. Sent records are deleted 30 days after their last send, in batches of 500, by a UTC calendar cutoff. This is safe because a due rule reads a sent record only up to seven days, or to the cycle date for advance notices, so a record older than 30 days can no longer suppress anything.
- **Logs carry counts and fixed classes only.** Each fault is logged as a fixed class. Addresses, titles, bodies and server replies never reach logs.

## Consequences

- **Delivery is at least once, not exactly once.** Exactly-once delivery cannot be guaranteed across a crash or an ambiguous acceptance. Two windows exist:
  - If the mail server accepts a digest and Tendo then fails to record it (a crash, a timeout or a database failure), the digest can be sent again once its lease expires. A later scan retries only while the same household-local day is still open, with at most five attempts in total that day; each retry rechecks eligibility and what is still due, and sends nothing if nothing qualifies. After the household-local day ends, the leftover digest is closed without a send, and because the accepted send was never recorded, those reminders can still be due and appear again in the next day's digest. The member can get duplicates.
  - If the app crashes before the mail server accepts a digest, the same-day retry may be missed, and that day's digest is not sent. The member misses that day's digest, and the item stays due for the next day's run.
- **A missed 3-day notice is not sent late.** Missed days are never replayed.
- **Stored state is minimal.** The tables hold only identifiers, dates, status, attempt counts and lease times, which is what the job needs to resume.

## Alternatives rejected

- **A message queue or cron sidecar.** Adds a service and a second source of truth for a job that runs once a day.
- **Sending from the request path.** Would tie a user request to a slow mail server.
- **Recording the send before delivery.** Would lose a digest on any crash between the record and the send, which is worse than a rare duplicate for a household reminder.
- **Replaying missed days.** A late reminder for an old day is noise, and issue #842 rules it out.

## Verification

- Pure rules and planning: `internal/reminder/plan_test.go` (`TestPlanAttentionAndAdvanceRules`, `TestPlanCoalescesOnlyCurrentDue`, `TestPlanConsidersEveryCandidateOfALongList`, `TestPlanRejectsInvalidDate`).
- Household run and time zones: `internal/reminder/service_test.go` (`TestHouseholdRunDueRules`, `TestHouseholdRunDueAcrossDST`, `TestHouseholdRunDueTwoTimezones`).
- Retry and backoff: `TestBackoffIsBoundedAndOrdered`, `TestRetryNeverCrossesLocalDay`.
- Atomic claim and once-per-day: `internal/reminder/postgres/store_integration_test.go` (`TestClaimRunAndInsertIsAtomicAcrossAFailedInsert`, `TestClaimRunAndInsertIsOncePerDay`).
- Lease recovery and retry to permanent failure: `TestDigestLeaseExpiryIsRecoveredOnce`, `TestDigestRetryThenPermanentFailure`; sent records and read-back: `TestRecordSentSetBasedManyItemsNullCycleAndUpdate`.
- Lease covers one worst-case attempt: `internal/reminder/service_test.go` (`TestLeaseCoversWorstCaseAttempt`).
- Paging: `internal/item/postgres/reminder_candidates_integration_test.go` (`TestListReminderCandidatesPagesThroughAllItems`, `TestListReminderCandidatesPagesDatedRowsWithoutGapsOrRepeats`).
- Migration 036 up, down and up, populated upgrade, grants and cascades: `migrate_reminder_test.go` (`TestMigration036UpDownUp`, `TestMigration036UpgradePreservesPopulatedData`, `TestMigration036RuntimeGrantsAreLeastPrivilege`, `TestMigration036CascadesRemoveBookkeeping`).
- Delivery through the real sender and message builder, in English and Czech: `cmd/tendo/reminder_delivery_test.go`.
- Startup and shutdown: `cmd/tendo/reminder_startup_test.go`; scan not cut by a total budget and stops on shutdown: `cmd/tendo/reminder_sweeper_test.go` (`TestReminderScanIsNotCutByAnyTotalBudget`, `TestReminderScanStopsOnShutdown`); production wiring with a database timeout far below a slow send: `cmd/tendo/reminder_wiring_test.go` (`TestReminderScanRunsWithoutDBTimeoutOnSends`); fixed-class logging: `TestReminderLogsOnlyWhenThereIsActivity`.
- End to end, real PostgreSQL and the real store, household, item, subject and identity adapters, injected clock, capture SMTP: `cmd/tendo/reminder_e2e_test.go`, `reminder_e2e_more_test.go`, `reminder_e2e_cycles_test.go`, `reminder_e2e_exclusion_test.go`. Covered: the candidate query excludes every workflow state but open, and every done or archived item (`internal/item/postgres/reminder_candidates_states_integration_test.go`); a paused item is reminded once resumed (`TestReminderPausedItemSendsNothingUntilResumed`); a recurring undo is not resent the next day and is reminded 7 days later in both modes (`TestReminderRecurringUndoRemindsAgainAfterSevenDays`); two concurrent scanners send once (`TestReminderTwoScannersSendOnce`); repeated and restarted scans send nothing twice; lease recovery, a live lease kept, and a lease that expires after local midnight closed without a send (`TestReminderLeaseRecovery`, `TestReminderLiveLeaseIsNotReclaimed`, `TestReminderLeaseExpiringAfterMidnightIsClosedNotSent`); transient then success once; permanent reject ends the day; no retry crosses midnight; exhausted attempts stop (`TestReminderExhaustedAttemptsStopTheDay`); catch-up sends only the current state; 7-day cadence; complete then undo with no duplicate; early and late completion for fixed and after-completion recurrence (`TestReminderEarlyAndLateCompletionFixedAndAfterCompletion`); month-end clamp; date change starts a new cycle; an advance record does not change the cadence; reassignment between claim and send (`TestReminderReassignmentBetweenClaimAndSendIsRechecked`); responsible member not opted in; an instance admin without membership gets nothing (`TestReminderInstanceAdminWithoutMembershipGetsNothing`); a former member who created the item gets nothing (`TestReminderFormerMemberWhoCreatedTheItemGetsNothing`); an item's creator and its subject's linked person are not recipients (`TestReminderCreatorAndLinkedPersonAreNotRecipients`); one user in two households; member, account and household removal; a member removed after their digest was claimed (`TestReminderMemberRemovedInsideTheRunGetsNothing`); disabled preference and unverified address; retention; the restricted role; the 08:00 local boundary (`TestReminderRunStartsAtTheLocalEightOClock`).

Not tested: a member removed in the short time between the recipient read and the SMTP send can still get that one digest. A lost or duplicated message in the crash window needs a fault-injecting mail server to test; this ADR documents that window rather than claiming exactly-once delivery.
