package database_test

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/database"
	testpostgres "github.com/bigtcze/tendo/backend/internal/testpostgres"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Historical schema fixtures are plain SQL dumps of published releases (see the
// header of each file in testdata/upgrade). Each test restores one dump into a
// fresh database created from template0 and then runs database.Migrate.

const (
	upgradeFixtureDir = "testdata/upgrade"
	upgradeV1Fixture  = "v1.0.0_ledger14.sql"
	upgradeV4Fixture  = "v4.0.0_ledger20.sql"
	// migrationsDir is the package directory holding the embedded migrations.
	migrationsDir = "."
)

// newestMigrationVersion reads the newest migration from the package's *.sql
// files using the same numeric-prefix rule as migrationVersion, so adding a
// migration never requires editing the tests.
func newestMigrationVersion(t *testing.T) int64 {
	t.Helper()
	entries, err := os.ReadDir(migrationsDir)
	if err != nil {
		t.Fatal(err)
	}
	var newest int64
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".sql") {
			continue
		}
		var version int64
		if _, err := fmt.Sscanf(entry.Name(), "%d_", &version); err != nil {
			t.Fatalf("migration filename %q: %v", entry.Name(), err)
		}
		newest = max(newest, version)
	}
	if newest == 0 {
		t.Fatal("no migrations found in package directory")
	}
	return newest
}

// requireAdminURL returns the migrator URL, or skips when no PostgreSQL
// environment is configured (the unit-only gate), as openPool does.
func requireAdminURL(t *testing.T) string {
	t.Helper()
	adminURL := os.Getenv("TEST_DATABASE_ADMIN_URL")
	if adminURL == "" {
		if os.Getenv("TEST_DATABASE_URL") == "" {
			t.Skip("real PostgreSQL integration environment is not configured")
		}
		t.Fatal("TEST_DATABASE_ADMIN_URL is required for upgrade fixture tests")
	}
	return adminURL
}

// newUpgradeDatabase creates an empty, uniquely named database owned by the
// migrator and returns the connection config for it.
func newUpgradeDatabase(t *testing.T) (context.Context, *pgxpool.Config) {
	t.Helper()
	adminURL := requireAdminURL(t)
	ctx := upgradeContext(t)
	base, err := pgxpool.New(ctx, adminURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(base.Close)
	dbName := testpostgres.CreateDatabase(t, ctx, base)
	return ctx, testpostgres.PoolConfigForDatabase(t, adminURL, dbName)
}

// restoreFixture creates a fresh database and restores the named dump into it.
// The dump sets an empty search_path on its session, so it runs on a pool that is
// closed before the returned pool is used; no session state reaches Migrate.
func restoreFixture(t *testing.T, file string) *pgxpool.Pool {
	t.Helper()
	ctx, config := newUpgradeDatabase(t)
	script, err := os.ReadFile(filepath.Join(upgradeFixtureDir, file))
	if err != nil {
		t.Fatal(err)
	}
	restore, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := restore.Exec(ctx, string(script)); err != nil {
		restore.Close()
		t.Fatalf("restore fixture %s: %v", file, err)
	}
	restore.Close()
	return openUpgradePool(t, ctx, config)
}

// freshMigratedPool returns an empty database migrated from scratch: the
// reference schema for TestUpgradeSchemaMatchesFreshInstall.
func freshMigratedPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	ctx, config := newUpgradeDatabase(t)
	pool := openUpgradePool(t, ctx, config)
	if err := database.Migrate(ctx, pool); err != nil {
		t.Fatalf("fresh migrate: %v", err)
	}
	return pool
}

// runtimePoolFor connects as the serving role (TEST_DATABASE_URL) to the same
// database as pool, so grants are exercised the way the application uses them.
func runtimePoolFor(t *testing.T, pool *pgxpool.Pool) *pgxpool.Pool {
	t.Helper()
	runtimeURL := os.Getenv("TEST_DATABASE_URL")
	if runtimeURL == "" {
		t.Fatal("TEST_DATABASE_URL is required for runtime role checks")
	}
	config := testpostgres.PoolConfigForDatabase(t, runtimeURL, pool.Config().ConnConfig.Database)
	return openUpgradePool(t, upgradeContext(t), config)
}

func openUpgradePool(t *testing.T, ctx context.Context, config *pgxpool.Config) *pgxpool.Pool {
	t.Helper()
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func upgradeContext(t *testing.T) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	t.Cleanup(cancel)
	return ctx
}

// assertLedgerComplete checks that every migration from 1 to newest is recorded
// exactly once and clean, with nothing beyond it.
func assertLedgerComplete(t *testing.T, ctx context.Context, pool *pgxpool.Pool) {
	t.Helper()
	newest := newestMigrationVersion(t)
	var count, maxVersion, dirty int
	if err := pool.QueryRow(ctx, `SELECT count(*), coalesce(max(version), 0), count(*) FILTER (WHERE dirty) FROM tendo_schema_migrations`).Scan(&count, &maxVersion, &dirty); err != nil {
		t.Fatal(err)
	}
	if int64(maxVersion) != newest || int64(count) != newest || dirty != 0 {
		t.Fatalf("ledger: rows=%d newest=%d dirty=%d, want rows=%d newest=%d dirty=0", count, maxVersion, dirty, newest, newest)
	}
}

// ledgerSnapshot returns every ledger row ordered by version, so it can be
// compared before and after migration.
func ledgerSnapshot(t *testing.T, ctx context.Context, pool *pgxpool.Pool) []string {
	t.Helper()
	return queryStrings(t, ctx, pool, `SELECT version::text || ':' || dirty::text FROM tendo_schema_migrations ORDER BY version`)
}

// queryStrings runs a query whose rows are single text values and returns them.
func queryStrings(t *testing.T, ctx context.Context, pool *pgxpool.Pool, query string, args ...any) []string {
	t.Helper()
	rows, err := pool.Query(ctx, query, args...)
	if err != nil {
		t.Fatalf("%s: %v", query, err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var value string
		if err := rows.Scan(&value); err != nil {
			t.Fatal(err)
		}
		out = append(out, value)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

// countRows runs a single-value count query.
func countRows(t *testing.T, ctx context.Context, pool *pgxpool.Pool, query string, args ...any) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(ctx, query, args...).Scan(&n); err != nil {
		t.Fatalf("%s: %v", query, err)
	}
	return n
}
