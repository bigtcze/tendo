package database_test

import (
	"context"
	"reflect"
	"sort"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// schemaQueries describe the schema the application depends on, as stable text
// ordered by name, so a migrated database and a freshly migrated one can be
// compared entry by entry. Names are fully qualified where a name could clash.
var schemaQueries = map[string]string{
	"columns": `SELECT c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' null=' || (NOT a.attnotnull)::text || ' default=' || coalesce(pg_get_expr(d.adbin, d.adrelid), '-') || ' collate=' || coalesce(co.collname, '-')
FROM pg_attribute a
JOIN pg_class c ON c.oid = a.attrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
LEFT JOIN pg_collation co ON co.oid = a.attcollation
WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY 1`,
	// Constraint text is compared with parentheses and whitespace removed. The
	// fixture's CHECK expressions were deparsed by PostgreSQL 18 (pg_dump) and
	// the fresh database's by PostgreSQL 19, which groups the same AND
	// conjuncts differently. Removing only parentheses and spaces keeps every
	// column name, operator and literal, so a changed conjunct still fails. It
	// cannot detect an AND/OR precedence-only change.
	"constraints": `SELECT c.relname || '.' || con.conname || ' ' || regexp_replace(pg_get_constraintdef(con.oid), '[() \t\n]', '', 'g')
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
ORDER BY 1`,
	"indexes": `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY indexname`,
	"triggers": `SELECT c.relname || '.' || t.tgname || ' ' || pg_get_triggerdef(t.oid)
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND NOT t.tgisinternal
ORDER BY 1`,
	"functions": `SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || md5(pg_get_functiondef(p.oid))
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
ORDER BY 1`,
	"grants": `SELECT coalesce(table_name, '') || ' ' || grantee || ' ' || privilege_type || ' ' || is_grantable
FROM information_schema.table_privileges
WHERE table_schema = 'public' AND grantee = 'tendo'
ORDER BY 1`,
	"column_grants": `SELECT table_name || '.' || column_name || ' ' || grantee || ' ' || privilege_type
FROM information_schema.column_privileges
WHERE table_schema = 'public' AND grantee = 'tendo'
ORDER BY 1`,
}

// TestUpgradeSchemaMatchesFreshInstall compares the migrated fixture schema
// with a freshly migrated empty database. Nothing is filtered: every difference
// is reported, and any difference is a finding to resolve, not an exception to
// add here.
func TestUpgradeSchemaMatchesFreshInstall(t *testing.T) {
	for _, tc := range upgradeCases {
		t.Run(tc.name, func(t *testing.T) {
			upgraded := restoreFixture(t, tc.file)
			ctx := upgradeContext(t)
			migrateTwice(t, upgraded, tc.file)
			fresh := freshMigratedPool(t)
			freshCtx := upgradeContext(t)
			var diffs []string
			for _, name := range sortedKeys(schemaQueries) {
				got := schemaRows(t, ctx, upgraded, schemaQueries[name])
				want := schemaRows(t, freshCtx, fresh, schemaQueries[name])
				diffs = append(diffs, diffLists(name, got, want)...)
			}
			if len(diffs) > 0 {
				t.Fatalf("migrated schema differs from fresh install (%d):\n%s", len(diffs), strings.Join(diffs, "\n"))
			}
		})
	}
}

func schemaRows(t *testing.T, ctx context.Context, pool *pgxpool.Pool, query string) []string {
	t.Helper()
	rows := queryStrings(t, ctx, pool, query)
	sort.Strings(rows)
	return rows
}

func sortedKeys(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// diffLists reports the entries present on only one side, as "+" (fresh only)
// or "-" (migrated only), labelled with the schema area.
func diffLists(area string, migrated, fresh []string) []string {
	if reflect.DeepEqual(migrated, fresh) {
		return nil
	}
	count := map[string]int{}
	for _, row := range migrated {
		count[row]++
	}
	for _, row := range fresh {
		count[row]--
	}
	var out []string
	for row, n := range count {
		switch {
		case n > 0:
			out = append(out, area+" - "+row)
		case n < 0:
			out = append(out, area+" + "+row)
		}
	}
	sort.Strings(out)
	return out
}
