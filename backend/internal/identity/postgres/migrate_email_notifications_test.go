package postgres

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/database"
	testpostgres "github.com/bigtcze/tendo/backend/internal/testpostgres"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Migration 035 (#841) on a database of its own: up, down, up again; the
// constraints it promises; the runtime role's least privilege; and cascade on
// account deletion. Each test creates its own database, so none touches the
// shared test database.

func notificationMigrationFixture(t *testing.T) (context.Context, *pgxpool.Pool) {
	t.Helper()
	adminURL := os.Getenv("TEST_DATABASE_ADMIN_URL")
	if adminURL == "" {
		t.Fatal("TEST_DATABASE_ADMIN_URL is required for real PostgreSQL migration tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	t.Cleanup(cancel)
	base, err := pgxpool.New(ctx, adminURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(base.Close)
	dbName := testpostgres.CreateDatabase(t, ctx, base)
	pool, err := pgxpool.NewWithConfig(ctx, testpostgres.PoolConfigForDatabase(t, adminURL, dbName))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return ctx, pool
}

func requireSQLState(t *testing.T, err error, state string) {
	t.Helper()
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != state {
		t.Fatalf("err=%v want SQLSTATE %s", err, state)
	}
}

func TestMigrationThirtyFiveUpDownUpRestoresTheSchema(t *testing.T) {
	ctx, admin := notificationMigrationFixture(t)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	requireNotificationTables(t, ctx, admin, true)
	if _, err := admin.Exec(ctx, testpostgres.RevertVersion35SQL); err != nil {
		t.Fatalf("down 35: %v", err)
	}
	requireNotificationTables(t, ctx, admin, false)
	var version int
	if err := admin.QueryRow(ctx, `SELECT max(version) FROM tendo_schema_migrations`).Scan(&version); err != nil || version != 34 {
		t.Fatalf("ledger after down=%d err=%v want 34", version, err)
	}
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatalf("up again: %v", err)
	}
	requireNotificationTables(t, ctx, admin, true)
	if err := admin.QueryRow(ctx, `SELECT max(version) FROM tendo_schema_migrations`).Scan(&version); err != nil || version != 35 {
		t.Fatalf("ledger after up=%d err=%v want 35", version, err)
	}
}

func requireNotificationTables(t *testing.T, ctx context.Context, admin *pgxpool.Pool, want bool) {
	t.Helper()
	var n int
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('email_notification_settings','email_notification_verifications')`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if want && n != 2 || !want && n != 0 {
		t.Fatalf("notification tables present=%d want %v", n, want)
	}
}

func TestMigrationThirtyFiveConstraints(t *testing.T) {
	ctx, admin := notificationMigrationFixture(t)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	var user string
	if err := admin.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES('nt_constraints') RETURNING id::text`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	cases := map[string]string{
		"language outside en/cs":         `INSERT INTO email_notification_settings(user_id, language) VALUES('` + user + `', 'de')`,
		"address without verified time":  `INSERT INTO email_notification_settings(user_id, address) VALUES('` + user + `', 'a@example.test')`,
		"verified time without address":  `INSERT INTO email_notification_settings(user_id, address_verified_at, language) VALUES('` + user + `', now(), 'en')`,
		"uppercase domain":               `INSERT INTO email_notification_settings(user_id, address, address_verified_at) VALUES('` + user + `', 'a@Example.test', now())`,
		"address with surrounding space": `INSERT INTO email_notification_settings(user_id, address, address_verified_at) VALUES('` + user + `', ' a@example.test', now())`,
		"version zero":                   `INSERT INTO email_notification_settings(user_id, version) VALUES('` + user + `', 0)`,
	}
	for name, sql := range cases {
		_, err := admin.Exec(ctx, sql)
		if err == nil {
			t.Fatalf("%s was accepted", name)
		}
		requireSQLState(t, err, "23514")
	}
	if _, err := admin.Exec(ctx, `INSERT INTO email_notification_verifications(user_id, address, code_hash, created_at, expires_at, attempts) VALUES($1::uuid, 'a@example.test', $2, $3, $4, 6)`, user, make([]byte, 32), now, now.Add(10*time.Minute)); err == nil {
		t.Fatal("attempts above 5 accepted")
	} else {
		requireSQLState(t, err, "23514")
	}
	if _, err := admin.Exec(ctx, `INSERT INTO email_notification_verifications(user_id, address, code_hash, created_at, expires_at) VALUES($1::uuid, 'a@example.test', $2, $3, $4)`, user, make([]byte, 31), now, now.Add(10*time.Minute)); err == nil {
		t.Fatal("a code digest of 31 bytes accepted")
	} else {
		requireSQLState(t, err, "23514")
	}
	if _, err := admin.Exec(ctx, `INSERT INTO email_notification_verifications(user_id, address, code_hash, created_at, expires_at) VALUES($1::uuid, 'a@example.test', $2, $3, $4)`, user, make([]byte, 32), now, now.Add(16*time.Minute)); err == nil {
		t.Fatal("a challenge lasting more than 15 minutes accepted")
	} else {
		requireSQLState(t, err, "23514")
	}
	// The address is deliberately not unique: two accounts may hold the same
	// notification address, so the table cannot act as an enumeration oracle.
	if _, err := admin.Exec(ctx, `INSERT INTO user_accounts(login) VALUES('nt_constraints_twin')`); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, `INSERT INTO email_notification_settings(user_id, language, address, address_verified_at) SELECT id, 'en', 'shared@example.test', now() FROM user_accounts WHERE login IN ('nt_constraints','nt_constraints_twin')`); err != nil {
		t.Fatalf("the same address on two accounts must be allowed: %v", err)
	}
}

// The runtime role reads and writes the notification rows, but it cannot change
// the sign-in identity columns of user_accounts or write oidc_identities through
// this feature. Those columns stay owned by the sign-in code paths.
func TestMigrationThirtyFiveRuntimeGrantsAreLeastPrivilege(t *testing.T) {
	ctx, admin := notificationMigrationFixture(t)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	var table bool
	if err := admin.QueryRow(ctx, `SELECT has_table_privilege('tendo','email_notification_settings','SELECT')`).Scan(&table); err != nil {
		t.Fatal(err)
	}
	if !table {
		t.Fatal("runtime role cannot read email_notification_settings")
	}
	// user_accounts keeps its pre-#841 runtime grants (migration 001); the sign-in
	// paths rely on them. This migration adds no grant on user_accounts, and the
	// notification code never writes user_accounts.email (see the store tests).
	for _, priv := range []string{"UPDATE", "INSERT", "DELETE", "SELECT"} {
		var got bool
		if err := admin.QueryRow(ctx, `SELECT has_table_privilege('tendo','email_notification_verifications',$1)`, priv).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if priv == "UPDATE" {
			if got {
				t.Fatal("whole-table UPDATE on verifications must not be granted; only named columns are")
			}
			continue
		}
		if !got {
			t.Fatalf("runtime role lacks %s on email_notification_verifications", priv)
		}
	}
	var oidc bool
	if err := admin.QueryRow(ctx, `SELECT has_table_privilege('tendo','oidc_identities','UPDATE')`).Scan(&oidc); err != nil || oidc {
		t.Fatalf("runtime role must not update oidc_identities: %v", err)
	}
	var user string
	if err := admin.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES('nt_grants') RETURNING id::text`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	// Exercise the grants as the runtime role itself, over the same database.
	appURL := os.Getenv("TEST_DATABASE_URL")
	if appURL == "" {
		t.Fatal("TEST_DATABASE_URL is required to exercise the runtime role")
	}
	conn, err := pgx.ConnectConfig(ctx, testpostgres.PoolConfigForDatabase(t, appURL, databaseNameOf(t, ctx, admin)).ConnConfig)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	var role string
	if err := conn.QueryRow(ctx, `SELECT current_user`).Scan(&role); err != nil || role != testpostgres.MustRuntimeRole(t) {
		t.Fatalf("runtime connection user=%q err=%v", role, err)
	}
	if _, err := conn.Exec(ctx, `INSERT INTO email_notification_verifications(user_id, address, code_hash, created_at, expires_at) VALUES($1::uuid, 'g@example.test', $2, now(), now()+interval '5 minutes')`, user, make([]byte, 32)); err != nil {
		t.Fatalf("runtime role cannot write its own verification row: %v", err)
	}
	if _, err := conn.Exec(ctx, `UPDATE email_notification_verifications SET user_id=$1::uuid WHERE user_id=$1::uuid`, user); err == nil {
		t.Fatal("runtime role changed the primary key column of a verification row")
	} else {
		requireSQLState(t, err, "42501")
	}
	// oidc_identities keeps its grant from migration 011 (SELECT, INSERT for the
	// sign-in linking path). Migration 035 adds nothing on it, so the runtime role
	// still cannot update or delete an identity.
	if _, err := conn.Exec(ctx, `UPDATE oidc_identities SET subject=subject WHERE user_id=$1::uuid`, user); err == nil {
		t.Fatal("runtime role updated an oidc identity")
	} else {
		requireSQLState(t, err, "42501")
	}
}

// databaseNameOf returns the name of the database the admin pool is connected to.
func databaseNameOf(t *testing.T, ctx context.Context, pool *pgxpool.Pool) string {
	t.Helper()
	var name string
	if err := pool.QueryRow(ctx, `SELECT current_database()`).Scan(&name); err != nil {
		t.Fatal(err)
	}
	return name
}

// Deleting an account cascades to both notification tables, and to nothing else.
func TestMigrationThirtyFiveCascadesOnAccountDeletion(t *testing.T) {
	ctx, admin := notificationMigrationFixture(t)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	var gone, kept string
	if err := admin.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES('nt_cascade_gone') RETURNING id::text`).Scan(&gone); err != nil {
		t.Fatal(err)
	}
	if err := admin.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES('nt_cascade_kept') RETURNING id::text`).Scan(&kept); err != nil {
		t.Fatal(err)
	}
	for _, user := range []string{gone, kept} {
		if _, err := admin.Exec(ctx, `INSERT INTO email_notification_settings(user_id, language) VALUES($1::uuid,'en')`, user); err != nil {
			t.Fatal(err)
		}
		if _, err := admin.Exec(ctx, `INSERT INTO email_notification_verifications(user_id, address, code_hash, created_at, expires_at) VALUES($1::uuid, 'c@example.test', $2, now(), now()+interval '5 minutes')`, user, make([]byte, 32)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := admin.Exec(ctx, `DELETE FROM user_accounts WHERE id=$1::uuid`, gone); err != nil {
		t.Fatal(err)
	}
	var settings, verifications int
	if err := admin.QueryRow(ctx, `SELECT (SELECT count(*) FROM email_notification_settings WHERE user_id=$1::uuid), (SELECT count(*) FROM email_notification_verifications WHERE user_id=$1::uuid)`, gone).Scan(&settings, &verifications); err != nil {
		t.Fatal(err)
	}
	if settings != 0 || verifications != 0 {
		t.Fatalf("cascade left rows settings=%d verifications=%d", settings, verifications)
	}
	var keptSettings, keptVerifications int
	if err := admin.QueryRow(ctx, `SELECT (SELECT count(*) FROM email_notification_settings WHERE user_id=$1::uuid), (SELECT count(*) FROM email_notification_verifications WHERE user_id=$1::uuid)`, kept).Scan(&keptSettings, &keptVerifications); err != nil {
		t.Fatal(err)
	}
	if keptSettings != 1 || keptVerifications != 1 {
		t.Fatalf("deleting one account removed another's rows: settings=%d verifications=%d", keptSettings, keptVerifications)
	}
}
