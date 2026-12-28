package main

import (
	"os"
	"strings"
	"testing"

	"github.com/bigtcze/tendo/backend/internal/platform/config"
	"github.com/bigtcze/tendo/backend/internal/platform/database"
	"github.com/bigtcze/tendo/backend/internal/testpostgres"
	"github.com/jackc/pgx/v5/pgxpool"
)

// TestStartupRefusesAnElevatedServingPoolBeforeTheSchemaCheck: the role check
// runs before the schema check in verifyRuntimePool. The database is first made
// schema-invalid by a dirty migration ledger, which the schema check alone would
// refuse. The migrator role is then refused with the role message, so the
// refusal can only come from the role check running first. Swapping the two
// checks in startup.go makes this test fail with the schema message.
func TestStartupRefusesAnElevatedServingPoolBeforeTheSchemaCheck(t *testing.T) {
	admin, _ := newOperatorDatabase(t)
	dbName := admin.Config().ConnConfig.Database
	appURL := os.Getenv("TEST_DATABASE_URL")
	adminURL := os.Getenv("TEST_DATABASE_ADMIN_URL")

	runtimePool, err := pgxpool.NewWithConfig(t.Context(), testpostgres.PoolConfigForDatabase(t, appURL, dbName))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(runtimePool.Close)
	if err := verifyRuntimePool(t.Context(), runtimePool); err != nil {
		t.Fatalf("restricted runtime pool refused on a clean schema: %v", err)
	}

	// The database is per run, so the dirty mark is dropped with it.
	if _, err := admin.Exec(t.Context(), `UPDATE tendo_schema_migrations SET dirty=true`); err != nil {
		t.Fatal(err)
	}
	if err := database.ValidateSchema(t.Context(), admin); err == nil {
		t.Fatal("dirty ledger was not refused by the schema check; the order proof would be vacuous")
	}

	elevated, err := pgxpool.NewWithConfig(t.Context(), testpostgres.PoolConfigForDatabase(t, adminURL, dbName))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(elevated.Close)
	err = verifyRuntimePool(t.Context(), elevated)
	if err == nil || err.Error() != "database serving role has elevated privileges or role memberships" {
		t.Fatalf("elevated pool err=%v, want the role refusal, not a schema message", err)
	}
}

// TestOpenRuntimePoolRefusesMalformedDatabaseURLWithoutEchoingIt: a malformed
// runtime DSN fails before any connection and the message carries no part of
// the DSN, so a password embedded in the value cannot reach the operator log.
func TestOpenRuntimePoolRefusesMalformedDatabaseURLWithoutEchoingIt(t *testing.T) {
	const secret = "malformed-runtime-secret"
	cfg := config.Config{DatabaseURL: "postgres://tendo:" + secret + "@%zz/tendo?sslmode=disable%"}
	pool, err := openRuntimePool(t.Context(), cfg)
	if pool != nil {
		pool.Close()
	}
	if err == nil || err.Error() != "invalid database configuration" {
		t.Fatalf("malformed DSN err=%v, want the fixed configuration refusal", err)
	}
	if strings.Contains(err.Error(), secret) {
		t.Fatalf("refusal echoed the DSN secret: %v", err)
	}
}
