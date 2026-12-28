package postgres

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/item"
	"github.com/bigtcze/tendo/backend/internal/platform/database"
	"github.com/bigtcze/tendo/backend/internal/schedule"
	"github.com/jackc/pgx/v5/pgxpool"
)

// installUndoFailure makes one table's UPDATE raise after the caller's earlier
// writes in the same transaction. The trigger is dropped at cleanup so the
// per-run database stays usable for later subtests.
func installUndoFailure(t *testing.T, ctx context.Context, admin *pgxpool.Pool, table, name string) {
	t.Helper()
	_, err := admin.Exec(ctx, `
CREATE FUNCTION `+name+`() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'forced undo failure on `+table+`';
END;
$$;
CREATE TRIGGER `+name+`
BEFORE UPDATE ON `+table+`
FOR EACH ROW EXECUTE FUNCTION `+name+`();`)
	if err != nil {
		t.Fatalf("install undo failure on %s: %v", table, err)
	}
	t.Cleanup(func() {
		if _, err := admin.Exec(context.Background(), `DROP TRIGGER `+name+` ON `+table+`; DROP FUNCTION `+name+`()`); err != nil {
			t.Errorf("remove undo failure on %s: %v", table, err)
		}
	})
}

// TestUndoCompletionRollbackLeavesItemAndReceiptUnchanged: an undo that fails
// at either write must not leave a half-undone history. A failed receipt write
// keeps the receipt active and the item untouched. A failed item write after
// the receipt was marked must roll the receipt mark back too.
func TestUndoCompletionRollbackLeavesItemAndReceiptUnchanged(t *testing.T) {
	ctx := context.Background()
	appURL, adminURL := integrationURLs(t)
	admin, app := pool(t, ctx, adminURL), pool(t, ctx, appURL)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, table, trigger string
	}{
		{name: "receipt write fails", table: "item_completions", trigger: "tendo_undo_fail_receipt"},
		{name: "item write fails after receipt marked", table: "items", trigger: "tendo_undo_fail_item"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newCompletionFixture(t, ctx, admin, app)
			repo := f.repo
			anchor, _ := schedule.NewDate(2026, time.March, 1)
			next, _ := schedule.NewDate(2027, time.March, 1)
			policy := &schedule.Policy{Enabled: true, Interval: schedule.Interval{Value: 1, Unit: schedule.UnitYear}, Mode: schedule.ModeFixed}
			i := f.create(t, "undo rollback "+tc.name, &anchor, policy)
			receiptFor := func(cur item.Item, key string) item.Completion {
				return item.Completion{HouseholdID: f.household, ItemID: i.ID, CompletedByUserID: f.actor, CompletedOn: f.today, CycleAttentionOn: cur.AttentionOn, Recurrence: cur.Recurrence, PriorWorkflowState: cur.WorkflowState, NextAttentionOn: &next, ItemVersionBefore: cur.Version, IdempotencyKey: key}
			}
			completed, _, err := repo.Complete(ctx, f.household, i.ID, "undo-rollback", [32]byte{3}, func(cur item.Item, _ *item.Completion) (item.CompletionPlan, error) {
				changed := cur
				changed.AttentionOn = &next
				changed.Version++
				return item.CompletionPlan{Receipt: receiptFor(cur, "undo-rollback"), Item: changed}, nil
			})
			if err != nil {
				t.Fatal(err)
			}
			before, err := repo.Get(ctx, f.household, i.ID)
			if err != nil {
				t.Fatal(err)
			}

			installUndoFailure(t, ctx, admin, tc.table, tc.trigger)
			_, err = repo.UndoCompletion(ctx, f.household, i.ID, completed.ID, func(current item.Item, receipt item.Completion, _ *int64) (item.CompletionUndoPlan, error) {
				changed := current
				changed.AttentionOn = receipt.CycleAttentionOn
				changed.Version++
				return item.CompletionUndoPlan{Receipt: receipt, Item: changed, Apply: true, UndoneAt: time.Now().UTC(), UndoneByUserID: f.actor}, nil
			})
			if !errors.Is(err, errPersistence) {
				t.Fatalf("undo err=%v, want the persistence refusal", err)
			}

			after, err := repo.Get(ctx, f.household, i.ID)
			if err != nil || after.Version != before.Version || after.AttentionOn == nil || *after.AttentionOn != *before.AttentionOn {
				t.Fatalf("item after failed undo=%+v err=%v, want unchanged %+v", after, err, before)
			}
			var undone int
			if err := admin.QueryRow(ctx, `SELECT count(*) FROM item_completions WHERE id=$1::uuid AND undone_at IS NOT NULL`, completed.ID).Scan(&undone); err != nil || undone != 0 {
				t.Fatalf("receipt marked undone by a failed undo: count=%d err=%v", undone, err)
			}
		})
	}
}
