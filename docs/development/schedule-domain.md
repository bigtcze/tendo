# Schedule domain development

This repository includes a pure Go schedule package and a persisted household-scoped items API with optional recurrence policies, completion history, and explicit historical completion initialization. See [API development](api.md), [runtime development](runtime.md), and [runtime configuration](../admin/configuration.md).

## Tooling and checks

The schedule package uses the Go standard library only. It needs the pinned Go toolchain from `mise.toml` (see [install the pinned toolchain](testing.md#install-the-pinned-toolchain)) and a C compiler for race checks. From the repository root:

```sh
mise exec -- bash -c 'cd backend && test -z "$(gofmt -l internal/schedule/*.go)" && go vet ./... && go test -race ./... && go build ./...'
```

## Current schedule behavior

The canonical package is `backend/internal/schedule` (`internal/schedule` from the backend module). `Date` is a validated date-only value in the inclusive range 0001-01-01 through 9999-12-31; scheduling calculations do not represent dates as `time.Time`. `BusinessDate(at, zone)` converts an instant to the local calendar date in a loadable IANA timezone; it explicitly rejects empty and `Local`, while valid loadable names including `UTC` are allowed.

- A cycle is `Cycle{On Date, AnchorDay int}`: the planned attention date plus the day of month the recurrence is anchored to. The anchor is in 1..31, is never below `On.Day()`, and may exceed it only when `On` is the last day of its month (a clamped occurrence). `NextCycle` returns the next cycle and restores the anchor; there is no second arithmetic path.
- Repeat disabled yields no next cycle.
- Day/week units always set the next anchor to the next date's day of month.
- Month/year units with no current cycle, and fluid (`after_completion`) recurrence, add one interval to completion, clamp once, and anchor on the completion day.
- Fixed month/year recurrence never drifts. Occurrence `k` is month of current `On` plus `k*intervalMonths`, on day `min(AnchorDay, daysInMonth)`; the engine takes the smallest `k >= 1` whose occurrence is strictly after completion and keeps `AnchorDay` unchanged. The interval index is computed directly from the month difference, not by an unbounded loop.
- Month/year arithmetic clamps to the last valid day in the target month, per occurrence. Feb 29 + 1 year = Feb 28 in the following non-leap year; with an anchor of 31, Feb 28 clamps and the following occurrence is the 31st again.
- Historical initialization from an explicit `historicalCompletedOn` uses the no-anchor calculation in both recurrence modes and persists the resulting anchor. The resulting past attention date is retained.
- Missing or past/current attention anchors derive as `needs_attention`; future anchors derive as `upcoming`.

Examples (monthly interval): fixed anchor 2026-01-01 completed 2026-03-15 advances to 2026-04-01; fluid completion on 2026-03-15 advances to 2026-04-15. An anchor of 31 taken through Jan 31 → Feb 28 → completion advances to Mar 31, not Mar 28, because the original anchor day is restored rather than chained from the clamped date.

These functions remain pure calculations and do not persist schedule state or implement lifecycle, completion history, or completion transactions. The items API persists recurrence policy separately from the current attention date; the completion transaction that uses these calculations is described in [ADR 0005](../adr/0005-completion-receipts.md).

## Completion undo contract

Undo of a completion is in `backend/internal/item/completion.go` (`planUndo`, `undoable`, `undoAnchor`). The checks run in this order, and the first failure wins:

1. A receipt that is already undone replays unchanged.
2. The item version must match the request's `If-Match` value; otherwise the response is 412 (`ErrVersionMismatch`).
3. An archived item refuses undo (`ErrArchived`).
4. The receipt must be the item's latest active completion (`ErrCompletionNotLatest`).
5. The current schedule state must still match what the receipt produced (`ErrCompletionSuperseded`).

Check 5 compares schedule state only, never the workflow state, so chained undo keeps working. For a recurring receipt, the item must not be done, its current attention date must equal the date the completion produced, and, when the receipt holds the resulting anchor, the current anchor must equal it. For a one-off receipt, the item must be done and its attention date must equal the receipt's cycle date.

A failed check 5 returns HTTP 409 with the problem code `completion_superseded`. The item and the receipt are left unchanged, so an intervening schedule edit is never overwritten. The contract is in `api/openapi.yaml`. Tests: `TestUndoRejectsAttentionEditedAfterCompletion` and `TestUndoRejectsAnchorEditedAfterCompletion` in `backend/internal/item/completion_test.go`, and `TestUndoCompletionSupersededLeavesRowUnchanged` in `backend/internal/item/postgres/anchor_recurrence_test.go`.

On a successful undo, the anchor is restored from the receipt's saved anchor. A legacy receipt with no saved anchor keeps the current anchor when that anchor is still valid for the restored date. Otherwise it uses the restored date's day of month.
