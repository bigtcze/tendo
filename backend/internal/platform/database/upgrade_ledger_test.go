package database_test

import (
	"reflect"
	"testing"

	"github.com/bigtcze/tendo/backend/internal/platform/database"
	"github.com/jackc/pgx/v5/pgxpool"
)

// upgradeCase is one published source release restored from its dump.
type upgradeCase struct {
	name string
	file string
}

var upgradeCases = []upgradeCase{
	{name: "v1.0.0", file: upgradeV1Fixture},
	{name: "v4.0.0", file: upgradeV4Fixture},
}

// migrateTwice runs Migrate, snapshots the data, runs Migrate again and returns
// the snapshot taken between the two runs so callers can compare them.
func migrateTwice(t *testing.T, pool *pgxpool.Pool, file string) dataSnapshot {
	t.Helper()
	ctx := upgradeContext(t)
	if err := database.Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}
	first := takeSnapshot(t, ctx, pool, file)
	// The second run compares every column, including those the migrations
	// added, so it proves a no-op rather than only a no-op on source columns.
	beforeSecond := fullTableRows(t, ctx, pool)
	if err := database.Migrate(ctx, pool); err != nil {
		t.Fatalf("second migrate: %v", err)
	}
	afterSecond := fullTableRows(t, ctx, pool)
	if !reflect.DeepEqual(beforeSecond, afterSecond) {
		t.Fatalf("second Migrate changed data:\n%s", diffRowMaps(beforeSecond, afterSecond))
	}
	return first
}

// TestMigrateRefusesASchemaNewerThanTheBinaryWithoutWriting pins the downgrade
// guard: a database whose ledger is ahead of this application is refused with
// the newer-schema message, and neither the ledger nor the schema changes.
func TestMigrateRefusesASchemaNewerThanTheBinaryWithoutWriting(t *testing.T) {
	pool := freshMigratedPool(t)
	ctx := upgradeContext(t)
	ahead := newestMigrationVersion(t) + 1
	if _, err := pool.Exec(ctx, `INSERT INTO tendo_schema_migrations(version, dirty) VALUES($1, false)`, ahead); err != nil {
		t.Fatal(err)
	}
	before := ledgerSnapshot(t, ctx, pool)

	err := database.Migrate(ctx, pool)
	if err == nil || err.Error() != "database schema is newer than this application" {
		t.Fatalf("newer ledger err=%v, want the downgrade refusal", err)
	}
	if after := ledgerSnapshot(t, ctx, pool); !reflect.DeepEqual(before, after) {
		t.Fatalf("refused downgrade changed the ledger:\nbefore=%v\nafter=%v", before, after)
	}
}

func TestUpgradeFixturesReachNewestLedgerAndSecondMigrateIsNoop(t *testing.T) {
	for _, tc := range upgradeCases {
		t.Run(tc.name, func(t *testing.T) {
			pool := restoreFixture(t, tc.file)
			ctx := upgradeContext(t)
			before := ledgerSnapshot(t, ctx, pool)
			snapshot := migrateTwice(t, pool, tc.file)
			assertLedgerComplete(t, ctx, pool)
			after := snapshot.ledger
			if len(after) <= len(before) || !reflect.DeepEqual(after[:len(before)], before) {
				t.Fatalf("pre-existing ledger rows changed:\nbefore=%v\nafter=%v", before, after)
			}
		})
	}
}
