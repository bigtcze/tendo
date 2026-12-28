package main

import (
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/bigtcze/tendo/backend/internal/platform/config"
	"github.com/bigtcze/tendo/backend/internal/platform/database"
	"github.com/bigtcze/tendo/backend/internal/testpostgres"
	"github.com/jackc/pgx/v5/pgxpool"
)

// freshAdminDatabaseURL creates an empty database owned by the administrator
// role and returns its administrator URL. Nothing is migrated, so the migrate
// command starts from a database with no ledger.
func freshAdminDatabaseURL(t *testing.T) string {
	t.Helper()
	adminURL := os.Getenv("TEST_DATABASE_ADMIN_URL")
	if adminURL == "" {
		t.Skip("real PostgreSQL integration environment is not configured")
	}
	ctx := t.Context()
	base, err := pgxpool.New(ctx, adminURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(base.Close)
	dbName := testpostgres.CreateDatabase(t, ctx, base)
	u, err := url.Parse(adminURL)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + dbName
	return u.String()
}

func ledgerState(t *testing.T, databaseURL string) (maxVersion int64, dirty bool) {
	t.Helper()
	pool, err := pgxpool.New(t.Context(), databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := pool.QueryRow(t.Context(), `SELECT COALESCE(max(version),0), COALESCE(bool_or(dirty),false) FROM tendo_schema_migrations`).Scan(&maxVersion, &dirty); err != nil {
		t.Fatal(err)
	}
	return maxVersion, dirty
}

// TestMigrateCommandAppliesTheSchemaAndRefusesADirtyLedger: the migrate
// subcommand brings an empty administrator database to the complete current
// schema. A later run over a dirty ledger is refused with the dirty message and
// leaves the ledger exactly as it was.
func TestMigrateCommandAppliesTheSchemaAndRefusesADirtyLedger(t *testing.T) {
	databaseURL := freshAdminDatabaseURL(t)
	t.Setenv("DATABASE_URL", databaseURL)

	if err := migrate(); err != nil {
		t.Fatalf("migrate on an empty database: %v", err)
	}
	pool, err := pgxpool.New(t.Context(), databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := database.ValidateSchema(t.Context(), pool); err != nil {
		t.Fatalf("schema after migrate command is not current: %v", err)
	}
	version, dirty := ledgerState(t, databaseURL)
	if version == 0 || dirty {
		t.Fatalf("ledger after migrate command version=%d dirty=%v, want a complete clean ledger", version, dirty)
	}

	if _, err := pool.Exec(t.Context(), `UPDATE tendo_schema_migrations SET dirty=true WHERE version=$1`, version); err != nil {
		t.Fatal(err)
	}
	err = migrate()
	if err == nil || err.Error() != "database has a dirty migration" {
		t.Fatalf("dirty ledger err=%v, want the dirty-migration refusal", err)
	}
	if v, d := ledgerState(t, databaseURL); v != version || !d {
		t.Fatalf("refused migrate changed the ledger: version=%d dirty=%v", v, d)
	}
}

// TestMigrateCommandRefusesBeforeTouchingTheDatabase: the migrate subcommand
// refuses a missing, malformed or unreachable DATABASE_URL with a fixed
// message. The DSN's password never appears in the error. No database is
// needed for these cases.
func TestMigrateCommandRefusesBeforeTouchingTheDatabase(t *testing.T) {
	const secret = "migrate-dsn-secret"
	for _, tc := range []struct {
		name, databaseURL, want string
	}{
		{name: "missing DATABASE_URL", databaseURL: "", want: "DATABASE_URL is required"},
		{name: "malformed DSN", databaseURL: "postgres://tendo:" + secret + "@%zz/tendo?sslmode=disable%", want: "migration database initialization failed"},
		{name: "unreachable database", databaseURL: "postgres://tendo:" + secret + "@127.0.0.1:1/tendo?sslmode=disable", want: "migration database unavailable"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("DATABASE_URL", tc.databaseURL)
			err := migrate()
			if err == nil || err.Error() != tc.want {
				t.Fatalf("err=%v, want %q", err, tc.want)
			}
			if strings.Contains(err.Error(), secret) {
				t.Fatalf("refusal echoed the DSN password: %v", err)
			}
		})
	}
}

// TestStartupAdministratorPoolRefusesWithoutEchoingTheDSN: the administrator
// pool used by the role and migration startup steps refuses a malformed or
// unreachable administrator URL with a fixed message and no DSN text.
func TestStartupAdministratorPoolRefusesWithoutEchoingTheDSN(t *testing.T) {
	const secret = "admin-dsn-secret"
	for _, tc := range []struct {
		name, adminURL, want string
	}{
		{name: "malformed administrator URL", adminURL: "postgres://admin:" + secret + "@%zz/tendo?sslmode=disable%", want: "invalid database administrator configuration"},
		{name: "unreachable administrator database", adminURL: "postgres://admin:" + secret + "@127.0.0.1:1/tendo?sslmode=disable", want: "database administrator connection failed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := config.Config{DatabaseAdminURL: tc.adminURL, DatabaseURL: "postgres://tendo:unused@127.0.0.1:1/tendo?sslmode=disable"}
			err := prepareDatabase(t.Context(), cfg)
			if err == nil || err.Error() != tc.want {
				t.Fatalf("err=%v, want %q", err, tc.want)
			}
			if strings.Contains(err.Error(), secret) {
				t.Fatalf("refusal echoed the administrator password: %v", err)
			}
		})
	}
}
