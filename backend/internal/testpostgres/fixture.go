package testpostgres

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/database"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// CreateDatabase creates a uniquely named upgrade-fixture database owned by the
// supplied migrator connection and registers ownership-checked cleanup.
func CreateDatabase(t *testing.T, ctx context.Context, admin *pgxpool.Pool) string {
	t.Helper()
	var role string
	if err := admin.QueryRow(ctx, `SELECT current_user`).Scan(&role); err != nil {
		t.Fatal(err)
	}
	if configured := os.Getenv("TEST_DATABASE_MIGRATOR_ROLE"); configured == "" || configured != role {
		t.Fatalf("upgrade fixtures require TEST_DATABASE_MIGRATOR_ROLE to match current_user; current_user=%q configured=%q", role, configured)
	}
	var random [12]byte
	if _, err := rand.Read(random[:]); err != nil {
		t.Fatal(err)
	}
	var migratorOID uint32
	if err := admin.QueryRow(ctx, `SELECT oid FROM pg_roles WHERE rolname=$1`, role).Scan(&migratorOID); err != nil {
		t.Fatalf("capture upgrade fixture migrator OID: %v", err)
	}
	dbName := "tendo_upgrade_" + hex.EncodeToString(random[:])
	if _, err := admin.Exec(ctx, `CREATE DATABASE `+pgx.Identifier{dbName}.Sanitize()+` TEMPLATE template0`); err != nil {
		t.Fatalf("create upgrade fixture database: %v", err)
	}
	var oid uint32
	if err := admin.QueryRow(ctx, `SELECT oid FROM pg_database WHERE datname=$1 AND datdba=(SELECT oid FROM pg_roles WHERE rolname=current_user)`, dbName).Scan(&oid); err != nil {
		t.Fatalf("verify upgrade fixture ownership: %v", err)
	}
	adminConfig := admin.Config().Copy()
	t.Cleanup(func() {
		dropOwnedFixture(t, adminConfig, dbName, oid, migratorOID)
	})
	fixtureConfig := admin.Config().Copy()
	fixtureConfig.ConnConfig.Database = dbName
	fixture, err := pgxpool.NewWithConfig(ctx, fixtureConfig)
	if err != nil {
		t.Fatalf("connect upgrade fixture database: %v", err)
	}
	if _, err := fixture.Exec(ctx, `REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT USAGE ON SCHEMA public TO tendo`); err != nil {
		fixture.Close()
		t.Fatalf("restrict upgrade fixture public schema: %v", err)
	}
	fixture.Close()
	return dbName
}

func dropOwnedFixture(t *testing.T, adminConfig *pgxpool.Config, dbName string, oid, migratorOID uint32) {
	t.Helper()
	cleanupCtx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cleanupAdmin, err := pgxpool.NewWithConfig(cleanupCtx, adminConfig)
	if err != nil {
		t.Errorf("connect for cleanup of owned fixture %s: %v", dbName, err)
		return
	}
	defer cleanupAdmin.Close()
	var currentRoleOID uint32
	if err := cleanupAdmin.QueryRow(cleanupCtx, `SELECT oid FROM pg_roles WHERE rolname=current_user`).Scan(&currentRoleOID); err != nil {
		t.Errorf("verify fixture cleanup migrator: %v", err)
		return
	}
	if currentRoleOID != migratorOID {
		t.Errorf("refusing cleanup for %s: migrator OID changed from %d to %d", dbName, migratorOID, currentRoleOID)
		return
	}
	var currentOID uint32
	if err := cleanupAdmin.QueryRow(cleanupCtx, `SELECT oid FROM pg_database WHERE datname=$1`, dbName).Scan(&currentOID); err != nil {
		t.Errorf("lookup owned fixture %s during cleanup: %v", dbName, err)
		return
	}
	if currentOID != oid {
		t.Errorf("refusing to drop fixture %s: database OID changed from %d to %d", dbName, oid, currentOID)
		return
	}
	var ownerOID uint32
	if err := cleanupAdmin.QueryRow(cleanupCtx, `SELECT datdba FROM pg_database WHERE oid=$1`, oid).Scan(&ownerOID); err != nil || ownerOID != migratorOID {
		t.Errorf("refusing to drop fixture %s: database ownership changed (owner oid %d, expected %d, lookup error %v)", dbName, ownerOID, migratorOID, err)
		return
	}
	if err := dropOwnedDatabase(cleanupCtx, cleanupAdmin, dbName); err != nil {
		t.Errorf("drop owned fixture %s failed: %v", dbName, err)
	}
}

// dropOwnedDatabase drops a fixture database owned by the non-superuser
// migrator. DROP ... WITH (FORCE) refuses with 42501 when an autovacuum worker
// (which runs as the bootstrap superuser) is connected to the fixture, because
// a non-superuser may not terminate superuser processes. Plain DROP DATABASE
// cancels autovacuum workers itself and waits briefly for other sessions, so it
// is used as the fallback; while the database is still in use (55006) the
// attempt is retried until the context deadline.
func dropOwnedDatabase(ctx context.Context, admin execer, dbName string) error {
	name := pgx.Identifier{dbName}.Sanitize()
	for {
		_, err := admin.Exec(ctx, `DROP DATABASE `+name+` WITH (FORCE)`)
		if err == nil {
			return nil
		}
		if sqlState(err) == "42501" {
			// Only FORCE's superuser-termination refusal is retried; a
			// permission error from plain DROP is a real failure.
			if _, err = admin.Exec(ctx, `DROP DATABASE `+name); err == nil {
				return nil
			}
		}
		if sqlState(err) != "55006" {
			return err
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("%w (last error: %v)", ctx.Err(), err)
		case <-time.After(250 * time.Millisecond):
		}
	}
}

type execer interface {
	Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
}

func sqlState(err error) string {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return pgErr.Code
	}
	return ""
}

// RevertVersion17SQL reverses migration 017 and removes its ledger row so an
// upgrade fixture can present the exact version 16 schema before migrating
// forward again. It restores the legacy owner role value and check constraint.
// The reversal body is derived from the embedded migration's actual Down
// section so it cannot drift from the shipped schema.
var RevertVersion17SQL = revertVersion17SQL()

// RevertVersion18SQL reverses migration 018 and removes its ledger row so an
// upgrade fixture can present the exact version 17 schema before migrating
// forward again. The migration is intentionally non-destructive on Down, so
// provisioned person rows and unlinked duplicates are retained.
var RevertVersion18SQL = revertVersion18SQL()

// RevertVersion19SQL reverses migration 019 and removes its ledger row so an
// upgrade fixture can present the exact version 18 schema before migrating
// forward again.
var RevertVersion19SQL = revertVersion19SQL()

// RevertVersion42SQL reverses migration 042 and removes its ledger row so an
// upgrade fixture can present the exact version 41 schema before migrating
// forward again.
var RevertVersion42SQL = revertVersion42SQL()

// RevertVersion41SQL reverses migrations 042 and 041 and removes both ledger
// rows so an upgrade fixture can present the exact version 40 schema before
// migrating forward again. Every RevertVersionN includes the later migrations,
// because the chain runs in one transaction and the ledger must match.
var RevertVersion41SQL = RevertVersion42SQL + " ; " + revertVersion41SQL()

// RevertVersion40SQL reverses migrations 041 and 040 and removes both ledger
// rows so an upgrade fixture can present the exact version 39 schema before
// migrating forward again. The Down of 040 refuses once the feature has been used.
var RevertVersion40SQL = RevertVersion41SQL + " ; " + revertVersion40SQL()

// RevertVersion39SQL reverses migrations 041, 040 and 039 and removes their
// ledger rows so an upgrade fixture can present the exact version 38 schema
// before migrating forward again. Every RevertVersionN includes the later migrations,
// because the chain runs in one transaction and the ledger must match.
var RevertVersion39SQL = RevertVersion40SQL + " ; " + revertVersion39SQL()

// RevertVersion38SQL reverses migrations 039 and 038 and removes both ledger
// rows so an upgrade fixture can present the exact version 37 schema before
// migrating forward again. Every RevertVersionN includes the later migrations,
// because the chain runs in one transaction and the ledger must match.
var RevertVersion38SQL = RevertVersion39SQL + " ; " + revertVersion38SQL()

// RevertVersion37SQL reverses migrations 038 and 037 and removes both ledger
// rows so an upgrade fixture can present the exact version 36 schema before
// migrating forward again.
var RevertVersion37SQL = RevertVersion38SQL + " ; " + revertVersion37SQL()

// RevertVersion36SQL reverses migrations 037 and 036 and removes both ledger
// rows so an upgrade fixture can present the exact version 35 schema before
// migrating forward again. Every RevertVersionN includes the later migrations,
// because the chain runs in one transaction and the ledger must match.
var RevertVersion36SQL = RevertVersion37SQL + " ; " + revertVersion36SQL()

// RevertVersion35SQL reverses migrations 036 and 035 and removes both ledger
// rows so an upgrade fixture can present the exact version 34 schema before
// migrating forward again. Every RevertVersionN includes the later migrations,
// because the chain runs in one transaction and the ledger must match.
var RevertVersion35SQL = RevertVersion36SQL + " ; " + revertVersion35SQL()

// RevertVersion34SQL reverses migrations 036, 035 and 034 and removes their ledger
// rows so an upgrade fixture can present the exact version 33 schema before
// migrating forward again.
var RevertVersion34SQL = RevertVersion35SQL + " ; " + revertVersion34SQL()

// RevertVersion33SQL reverses migrations 034 and 033 and removes both ledger
// rows so an upgrade fixture can present the exact version 32 schema before
// migrating forward again.
var RevertVersion33SQL = RevertVersion34SQL + " ; " + revertVersion33SQL()

// RevertVersion32SQL reverses migrations 034, 033 and 032 and removes their
// ledger rows so an upgrade fixture can present the exact version 31 schema before
// migrating forward again.
var RevertVersion32SQL = RevertVersion33SQL + " ; " + revertVersion32SQL()

// RevertVersion31SQL reverses migrations 034, 033, 032 and 031 and removes their
// ledger rows so an upgrade fixture can present the exact version 30 schema before
// migrating forward again.
var RevertVersion31SQL = RevertVersion32SQL + " ; " + revertVersion31SQL()

// RevertVersion30SQL reverses migrations 034, 033, 032, 031 and 030 and removes their
// ledger rows so an upgrade fixture can present the exact version 29 schema before
// migrating forward again.
var RevertVersion30SQL = RevertVersion31SQL + " ; " + revertVersion30SQL()

// RevertVersion29SQL reverses migrations 034, 033, 032, 031, 030 and 029 and removes their
// ledger rows so an upgrade fixture can present the exact version 28 schema before
// migrating forward again.
var RevertVersion29SQL = RevertVersion30SQL + " ; " + revertVersion29SQL()

// RevertVersion28SQL reverses migrations 034, 033, 032, 031, 030, 029 and 028 and removes their
// ledger rows so an upgrade fixture can present the exact version 27 schema
// before migrating forward again.
var RevertVersion28SQL = RevertVersion29SQL + " ; " + revertVersion28SQL()

// RevertVersion27SQL reverses migrations 034, 033, 032, 031, 030, 029, 028 and 027, removing their
// ledger rows so an upgrade fixture can present the exact version 26 schema
// before migrating forward again.
var RevertVersion27SQL = RevertVersion28SQL + " ; " + revertVersion27SQL()

// RevertVersion26SQL reverses migrations 034, 033, 032, 031, 030, 029, 028, 027 and 026, removing
// their ledger rows so an upgrade fixture can present the exact version 25
// schema before migrating forward again.
var RevertVersion26SQL = RevertVersion27SQL + " ; " + revertVersion26SQL()

// RevertVersion25SQL reverses migrations 034, 033, 032, 031, 030, 029, 028, 027, 026 and 025,
// removing all ledger rows so an upgrade fixture can present the exact version
// 24 schema before migrating forward again.
var RevertVersion25SQL = RevertVersion26SQL + " ; " + revertVersion25SQL()

// RevertVersion24SQL reverses migrations 034, 033, 032, 031, 030, 029, 028, 027, 026, 025 and 024,
// removing all ledger rows so an upgrade fixture can present the exact version
// 23 schema before migrating forward again.
var RevertVersion24SQL = RevertVersion25SQL + " ; " + revertVersion24SQL()

// RevertVersion23SQL reverses migrations 034, 033, 032, 031, 030, 029, 028, 027, 026, 025, 024 and
// 023, removing their ledger rows so an upgrade fixture can present the exact
// version 22 schema before migrating forward again.
var RevertVersion23SQL = RevertVersion24SQL + " ; " + revertVersion23SQL()

// RevertVersion22SQL reverses migrations 034, 033, 032, 031, 030, 029, 028, 027, 026, 025, 024, 023
// and 022, removing their ledger rows so an upgrade fixture can present the
// exact version 21 schema before migrating forward again.
var RevertVersion22SQL = RevertVersion23SQL + " ; " + revertVersion22SQL()

// RevertVersion21SQL reverses migrations 034, 033, 032, 031, 030, 029, 028, 027, 026, 025, 024, 023,
// 022 and 021, removing their ledger rows so an upgrade fixture can present the
// exact version 20 schema before migrating forward again.
var RevertVersion21SQL = RevertVersion22SQL + " ; " + revertVersion21SQL()

// RevertVersion20SQL reverses migrations 034, 033, 032, 031, 030, 029, 028, 027, 026, 025, 024, 023,
// 022, 021 and then 020, removing their ledger rows so fixtures written before
// 021 keep presenting the exact version 19 schema.
var RevertVersion20SQL = RevertVersion21SQL + " ; " + revertVersion20SQL()

func revertVersion42SQL() string {
	down, err := database.MigrationDownSQL(42)
	if err != nil {
		panic("revert version 42 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=42"
}

func revertVersion41SQL() string {
	down, err := database.MigrationDownSQL(41)
	if err != nil {
		panic("revert version 41 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=41"
}

func revertVersion40SQL() string {
	down, err := database.MigrationDownSQL(40)
	if err != nil {
		panic("revert version 40 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=40"
}

func revertVersion39SQL() string {
	down, err := database.MigrationDownSQL(39)
	if err != nil {
		panic("revert version 39 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=39"
}

func revertVersion38SQL() string {
	down, err := database.MigrationDownSQL(38)
	if err != nil {
		panic("revert version 38 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=38"
}

func revertVersion37SQL() string {
	down, err := database.MigrationDownSQL(37)
	if err != nil {
		panic("revert version 37 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=37"
}

func revertVersion36SQL() string {
	down, err := database.MigrationDownSQL(36)
	if err != nil {
		panic("revert version 36 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=36"
}

func revertVersion35SQL() string {
	down, err := database.MigrationDownSQL(35)
	if err != nil {
		panic("revert version 35 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=35"
}

func revertVersion34SQL() string {
	down, err := database.MigrationDownSQL(34)
	if err != nil {
		panic("revert version 34 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=34"
}

func revertVersion33SQL() string {
	down, err := database.MigrationDownSQL(33)
	if err != nil {
		panic("revert version 33 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=33"
}

func revertVersion32SQL() string {
	down, err := database.MigrationDownSQL(32)
	if err != nil {
		panic("revert version 32 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=32"
}

func revertVersion31SQL() string {
	down, err := database.MigrationDownSQL(31)
	if err != nil {
		panic("revert version 31 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=31"
}

func revertVersion30SQL() string {
	down, err := database.MigrationDownSQL(30)
	if err != nil {
		panic("revert version 30 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=30"
}

func revertVersion29SQL() string {
	down, err := database.MigrationDownSQL(29)
	if err != nil {
		panic("revert version 29 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=29"
}

func revertVersion28SQL() string {
	down, err := database.MigrationDownSQL(28)
	if err != nil {
		panic("revert version 28 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=28"
}

func revertVersion27SQL() string {
	down, err := database.MigrationDownSQL(27)
	if err != nil {
		panic("revert version 27 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=27"
}

func revertVersion26SQL() string {
	down, err := database.MigrationDownSQL(26)
	if err != nil {
		panic("revert version 26 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=26"
}

func revertVersion25SQL() string {
	down, err := database.MigrationDownSQL(25)
	if err != nil {
		panic("revert version 25 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=25"
}

func revertVersion24SQL() string {
	down, err := database.MigrationDownSQL(24)
	if err != nil {
		panic("revert version 24 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=24"
}

func revertVersion23SQL() string {
	down, err := database.MigrationDownSQL(23)
	if err != nil {
		panic("revert version 23 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=23"
}

func revertVersion22SQL() string {
	down, err := database.MigrationDownSQL(22)
	if err != nil {
		panic("revert version 22 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=22"
}

func revertVersion21SQL() string {
	down, err := database.MigrationDownSQL(21)
	if err != nil {
		panic("revert version 21 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=21"
}

func revertVersion20SQL() string {
	down, err := database.MigrationDownSQL(20)
	if err != nil {
		panic("revert version 20 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=20"
}

func revertVersion19SQL() string {
	down, err := database.MigrationDownSQL(19)
	if err != nil {
		panic("revert version 19 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=19"
}

func revertVersion18SQL() string {
	down, err := database.MigrationDownSQL(18)
	if err != nil {
		panic("revert version 18 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=18"
}

func revertVersion17SQL() string {
	down, err := database.MigrationDownSQL(17)
	if err != nil {
		panic("revert version 17 SQL unavailable: " + err.Error())
	}
	return down + " DELETE FROM tendo_schema_migrations WHERE version=17"
}

func PoolConfigForDatabase(t *testing.T, url, database string) *pgxpool.Config {
	t.Helper()
	config, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.Database = database
	return config
}

func MustRuntimeRole(t *testing.T) string {
	t.Helper()
	role := os.Getenv("TEST_DATABASE_RUNTIME_ROLE")
	if role == "" {
		t.Fatal("TEST_DATABASE_RUNTIME_ROLE is required")
	}
	return role
}
