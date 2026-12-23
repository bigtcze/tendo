package database_test

import (
	"context"
	"reflect"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Schedule checks for migration 021. The generic snapshot already proves that
// attention dates, versions, done state and receipts are unchanged (those
// columns are not excluded). These tests assert the anchor values the migration
// must recover, and that it invents none.

// expectedAnchors are the attention_anchor_day values per item title after
// migration 021. The fixture items are:
//   - "Anchor exact monthly": 31 Jan chain, recovered exactly to 31.
//   - "Anchor ambiguous monthly": discontinuous chain (edited after completion),
//     so no receipt proves 31 and the anchor is 28. Both fixtures
//     predate migration 021, so neither recorded an anchor itself.
//   - "Anchor yearly leap day": Feb 29 source, recovered to 29.
//   - other items: the stored attention day as a conservative backfill.
var expectedAnchors = map[string]map[string]string{
	"v1.0.0": {
		"Anchor exact monthly":     "31",
		"Anchor ambiguous monthly": "28",
		"Anchor yearly leap day":   "29",
		"Book dental check":        "1",
		"Car inspection":           "1",
		"Paint the fence":          "1",
		"Water the plants":         "12",
	},
	"v4.0.0": {
		"Anchor exact monthly":     "31",
		"Anchor ambiguous monthly": "28",
		"Anchor yearly leap day":   "29",
		"Book dental check":        "1",
		"Car inspection":           "1",
		"Paint the fence":          "1",
		"Water the plants":         "12",
	},
}

// TestUpgradeRecoversScheduleAnchors checks each item's anchor value, that the
// anchor invariant holds, and that no legacy receipt has an invented anchor.
func TestUpgradeRecoversScheduleAnchors(t *testing.T) {
	for _, tc := range upgradeCases {
		t.Run(tc.name, func(t *testing.T) {
			pool := restoreFixture(t, tc.file)
			ctx := upgradeContext(t)
			migrateTwice(t, pool, tc.file)
			got := keyValues(t, ctx, pool, `SELECT title, coalesce(attention_anchor_day::text, '-') FROM items WHERE attention_on IS NOT NULL OR attention_anchor_day IS NOT NULL`)
			if !reflect.DeepEqual(got, expectedAnchors[tc.name]) {
				t.Errorf("anchors = %v, want %v", got, expectedAnchors[tc.name])
			}
			checkAnchorInvariant(t, ctx, pool)
			checkNoReceiptAnchors(t, ctx, pool)
		})
	}
}

// checkAnchorInvariant requires an anchor exactly when an attention date exists,
// and never earlier than the stored day (the migration only recovers later days).
func checkAnchorInvariant(t *testing.T, ctx context.Context, pool *pgxpool.Pool) {
	t.Helper()
	var bad int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM items WHERE (attention_on IS NULL) <> (attention_anchor_day IS NULL) OR attention_anchor_day < extract(day FROM attention_on)`).Scan(&bad); err != nil {
		t.Fatal(err)
	}
	if bad != 0 {
		t.Fatalf("%d items break the anchor invariant", bad)
	}
}

// checkNoReceiptAnchors requires that legacy receipts carry no anchor: migration
// 021 may not invent one.
func checkNoReceiptAnchors(t *testing.T, ctx context.Context, pool *pgxpool.Pool) {
	t.Helper()
	var n int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM item_completions WHERE cycle_anchor_day IS NOT NULL OR next_anchor_day IS NOT NULL`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("migration invented anchors on %d legacy receipts", n)
	}
}
