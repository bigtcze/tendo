package database_test

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// dataSnapshot is the schema-visible state the upgrade tests compare: the
// migration ledger and, for each application table, every row restricted to the
// columns the source release had. Columns a migration adds are excluded, so a
// new column never registers as a change, while any change to an original
// value does.
type dataSnapshot struct {
	ledger []string
	tables map[string][]string
}

// ledgerTable is compared through ledgerSnapshot, because migrations append to it.
const ledgerTable = "tendo_schema_migrations"

// snapshotExclusions lists, per fixture, the source columns a migration is
// allowed to change; the named test asserts each change. Nothing else is excluded.
//   - household_memberships.role: 017 renames owner to admin (TestUpgradeRolesAndMembershipVersions).
//   - household_invitations.token_hash: 031 clears digests (TestUpgradeInvitationDigests).
//   - subjects.linked_user_id/version/updated_at: 018 unlinks the v1 duplicate and bumps
//     it (TestUpgradeGivesEachMembershipOneCanonicalPerson).
var snapshotExclusions = map[string]map[string][]string{
	upgradeV1Fixture: {
		"household_memberships": {"role"},
		"household_invitations": {"token_hash"},
		"subjects":              {"linked_user_id", "version", "updated_at"},
	},
	upgradeV4Fixture: {
		"household_invitations": {"token_hash"},
	},
}

var createTableRE = regexp.MustCompile(`(?s)CREATE TABLE public\.(\w+) \((.*?)\n\);`)

// sourceTables returns every application table in the dump, so a table cannot
// be left out of the comparison by accident.
func sourceTables(t *testing.T, file string) []string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(upgradeFixtureDir, file))
	if err != nil {
		t.Fatal(err)
	}
	var tables []string
	for _, m := range createTableRE.FindAllStringSubmatch(string(raw), -1) {
		if m[1] != ledgerTable {
			tables = append(tables, m[1])
		}
	}
	if len(tables) == 0 {
		t.Fatalf("%s has no application tables", file)
	}
	return tables
}

// sourceColumns returns the column names a table had in the dump, read from its
// CREATE TABLE. Each dump is parsed, not assumed, so the list cannot drift.
func sourceColumns(t *testing.T, file, table string) []string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(upgradeFixtureDir, file))
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range createTableRE.FindAllStringSubmatch(string(raw), -1) {
		if m[1] != table {
			continue
		}
		var cols []string
		for _, line := range strings.Split(m[2], "\n") {
			line = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(line), ","))
			if line == "" || strings.HasPrefix(line, "CONSTRAINT") {
				continue
			}
			cols = append(cols, strings.Fields(line)[0])
		}
		return cols
	}
	t.Fatalf("%s has no CREATE TABLE for %s", file, table)
	return nil
}

// withoutExcluded drops the named columns, keeping the source order.
func withoutExcluded(cols, excluded []string) []string {
	skip := map[string]bool{}
	for _, c := range excluded {
		skip[c] = true
	}
	out := cols[:0:0]
	for _, c := range cols {
		if !skip[c] {
			out = append(out, c)
		}
	}
	return out
}

// takeSnapshot reads the ledger and each source table, projecting the given
// source columns. Rows are ordered by the table's primary key, so an order change
// alone cannot hide or fake a difference.
func takeSnapshot(t *testing.T, ctx context.Context, pool *pgxpool.Pool, file string) dataSnapshot {
	t.Helper()
	snap := dataSnapshot{ledger: ledgerSnapshot(t, ctx, pool), tables: map[string][]string{}}
	for _, table := range sourceTables(t, file) {
		cols := withoutExcluded(sourceColumns(t, file, table), snapshotExclusions[file][table])
		projection := make([]string, len(cols))
		for i, c := range cols {
			projection[i] = fmt.Sprintf("%q", c)
		}
		query := fmt.Sprintf(`SELECT row_to_json(t)::text FROM (SELECT %s FROM public.%s ORDER BY 1) t`,
			strings.Join(projection, ", "), table)
		snap.tables[table] = queryStrings(t, ctx, pool, query)
	}
	return snap
}

// fullTableRows returns every column of every table in the database, including
// those the migrations created. Used for the second-Migrate no-op check.
func fullTableRows(t *testing.T, ctx context.Context, pool *pgxpool.Pool) map[string][]string {
	t.Helper()
	out := map[string][]string{}
	for _, table := range queryStrings(t, ctx, pool, `SELECT tablename::text FROM pg_tables WHERE schemaname = 'public'`) {
		rows := queryStrings(t, ctx, pool, fmt.Sprintf(`SELECT row_to_json(t)::text FROM public.%q t`, table))
		sort.Strings(rows)
		out[table] = rows
	}
	return out
}

// diffRowMaps names each table whose full rows differ between two runs.
func diffRowMaps(before, after map[string][]string) string {
	var b strings.Builder
	for _, table := range sortedKeysOf(before) {
		if !reflect.DeepEqual(before[table], after[table]) {
			fmt.Fprintf(&b, "%s: %d rows -> %d rows (values differ)\n", table, len(before[table]), len(after[table]))
		}
	}
	return b.String()
}

func sortedKeysOf(m map[string][]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}
