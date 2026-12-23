package database_test

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"testing"

	testpostgres "github.com/bigtcze/tendo/backend/internal/testpostgres"
	"github.com/jackc/pgx/v5/pgconn"
)

// tablesSeededByMigration are created by a migration newer than the source
// ledger and receive rows from that migration on purpose. They are exempt from
// the "new tables stay empty" check and are asserted by the tests named here.
var tablesSeededByMigration = map[string]string{
	"instance_admins":                 "022 grants the setup account (TestUpgradeGrantsOnlySetupAccountInstanceAdmin)",
	"mcp_installation_policy":         "032 singleton (TestUpgradeMCPPoliciesAreDefaults)",
	"mcp_account_policies":            "032 one row per account (TestUpgradeMCPPoliciesAreDefaults)",
	"member_person_migration_unlinks": "018 unlink log (TestUpgradeGivesEachMembershipOneCanonicalPerson)",
}

var createTableUpRE = regexp.MustCompile(`CREATE TABLE(?: IF NOT EXISTS)? (?:public\.)?(\w+)`)

// tablesCreatedAfter returns the tables created by migrations newer than ledger,
// read from the up section of each embedded migration file.
func tablesCreatedAfter(t *testing.T, ledger int64) []string {
	t.Helper()
	entries, err := os.ReadDir(migrationsDir)
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".sql") {
			continue
		}
		var version int64
		if _, err := fmt.Sscanf(entry.Name(), "%d_", &version); err != nil {
			t.Fatal(err)
		}
		if version <= ledger {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(migrationsDir, entry.Name()))
		if err != nil {
			t.Fatal(err)
		}
		up := strings.SplitN(string(raw), "-- +goose Down", 2)[0]
		for _, m := range createTableUpRE.FindAllStringSubmatch(up, -1) {
			seen[m[1]] = true
		}
	}
	out := make([]string, 0, len(seen))
	for name := range seen {
		out = append(out, name)
	}
	sort.Strings(out)
	if len(out) == 0 {
		t.Fatalf("no tables created after ledger %d", ledger)
	}
	return out
}

// TestUpgradeNewTablesStayEmptyExceptSeededRows checks that every table a
// migration after the source ledger creates exists and holds no rows, unless
// the migration seeds it on purpose.
func TestUpgradeNewTablesStayEmptyExceptSeededRows(t *testing.T) {
	for _, tc := range upgradeCases {
		t.Run(tc.name, func(t *testing.T) {
			pool := restoreFixture(t, tc.file)
			ctx := upgradeContext(t)
			ledger := int64(countRows(t, ctx, pool, `SELECT coalesce(max(version), 0)::int FROM tendo_schema_migrations`))
			migrateTwice(t, pool, tc.file)
			for _, table := range tablesCreatedAfter(t, ledger) {
				if _, seeded := tablesSeededByMigration[table]; seeded {
					continue
				}
				if n := countRows(t, ctx, pool, "SELECT count(*) FROM public."+table); n != 0 {
					t.Errorf("new table %s has %d rows, want 0", table, n)
				}
			}
		})
	}
}

// TestRuntimeRoleCannotDeleteHouseholds checks, as the serving role, that
// household rows cannot be deleted and remain intact after migration (033).
func TestRuntimeRoleCannotDeleteHouseholds(t *testing.T) {
	for _, tc := range upgradeCases {
		t.Run(tc.name, func(t *testing.T) {
			pool := restoreFixture(t, tc.file)
			ctx := upgradeContext(t)
			migrateTwice(t, pool, tc.file)
			runtime := runtimePoolFor(t, pool)
			var user string
			if err := runtime.QueryRow(ctx, `SELECT current_user`).Scan(&user); err != nil {
				t.Fatal(err)
			}
			if want := testpostgres.MustRuntimeRole(t); user != want {
				t.Fatalf("runtime pool connected as %q, want %q", user, want)
			}
			before := countRows(t, ctx, pool, `SELECT count(*) FROM households`)
			_, err := runtime.Exec(ctx, `DELETE FROM households`)
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != "42501" {
				t.Fatalf("DELETE FROM households err = %v, want insufficient_privilege (42501)", err)
			}
			if after := countRows(t, ctx, pool, `SELECT count(*) FROM households`); after != before {
				t.Fatalf("households rows = %d after refused delete, want %d", after, before)
			}
		})
	}
}

// upgradeSearchCases are the search inputs checked against the migrated v1
// data. The query is the application's own expression on items.search_text.
var upgradeSearchCases = []struct {
	query string
	want  []string
}{
	{query: "vymena filtru", want: []string{"Výměna filtru Škoda 100%_"}},
	{query: "VÝMĚNA FILTRU", want: []string{"Výměna filtru Škoda 100%_"}},
	{query: "100%", want: []string{"Výměna filtru Škoda 100%_"}},
	{query: "1000", want: []string{"Plain 1000 tasks"}},
}

// TestUpgradeSearchIsAccentInsensitive runs the application search over the
// migrated v1 items, including the Unicode item and a literal % in the title.
func TestUpgradeSearchIsAccentInsensitive(t *testing.T) {
	pool := restoreFixture(t, upgradeV1Fixture)
	ctx := upgradeContext(t)
	migrateTwice(t, pool, upgradeV1Fixture)
	runtime := runtimePoolFor(t, pool)
	const search = `SELECT title FROM items WHERE search_text LIKE public.tendo_item_search_pattern($1::text) ESCAPE E'\\' ORDER BY title`
	for _, tc := range upgradeSearchCases {
		got := queryStrings(t, ctx, runtime, search, tc.query)
		if !reflect.DeepEqual(got, tc.want) {
			t.Errorf("search %q = %v, want %v", tc.query, got, tc.want)
		}
	}
}
