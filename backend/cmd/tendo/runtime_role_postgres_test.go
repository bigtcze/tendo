package main

import (
	"os"
	"strings"
	"testing"

	"github.com/bigtcze/tendo/backend/internal/platform/config"
	"github.com/bigtcze/tendo/backend/internal/testpostgres"
	"github.com/jackc/pgx/v5/pgxpool"
)

// TestStartupRefusesAnElevatedServingPoolBeforeTheSchemaCheck: the serving pool
// that main opens is verified against the real database. The restricted runtime
// role is accepted, while the migrator role (administrator-equivalent, owner of
// the schema) is refused with the role message and never reaches the schema
// check, so an elevated connection is not reported as a schema problem.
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
		t.Fatalf("restricted runtime pool refused: %v", err)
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
	for _, leaked := range []string{"postgres://", "postgresql://"} {
		if strings.Contains(err.Error(), leaked) {
			t.Fatalf("refusal leaked connection detail %q: %v", leaked, err)
		}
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
