package database_test

import (
	"context"
	"reflect"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Data checks for the v1 and v4 fixtures. Each check reads the migrated database
// and compares it with an expectation recorded from the fixture rows in the
// dump headers (see testdata/upgrade).

// TestUpgradeKeepsEveryOriginalRow compares every original row of each
// application table before and after migration, so no ID, value or count
// changes except rows a migration adds on purpose.
func TestUpgradeKeepsEveryOriginalRow(t *testing.T) {
	for _, tc := range upgradeCases {
		t.Run(tc.name, func(t *testing.T) {
			pool := restoreFixture(t, tc.file)
			ctx := upgradeContext(t)
			before := takeSnapshot(t, ctx, pool, tc.file)
			snapshot := migrateTwice(t, pool, tc.file)
			for _, table := range sourceTables(t, tc.file) {
				checkOriginalRowsKept(t, before.tables[table], snapshot.tables[table], table)
			}
		})
	}
}

// checkOriginalRowsKept requires every original row to appear unchanged. Rows
// may be added (the migration-created subjects and policies) but never removed
// or edited. Subject rows gained by 018 are the only additions allowed here.
func checkOriginalRowsKept(t *testing.T, before, after []string, table string) {
	t.Helper()
	seen := map[string]bool{}
	for _, row := range after {
		seen[row] = true
	}
	for _, row := range before {
		if !seen[row] {
			t.Errorf("%s: original row changed or removed:\n  before %s", table, row)
		}
	}
	if table != "subjects" && len(after) != len(before) {
		t.Errorf("%s rows = %d, want %d", table, len(after), len(before))
	}
}

// expectedPersons is the canonical person for every membership after 018, in
// terms of the membership role and the person's name. v1 has one duplicate
// link, which keeps the earlier-created subject. v4 adds no persons.
var expectedPersons = map[string]map[string]string{
	"v1.0.0": {
		"owner_fixture":  "owner_fixture",
		"member_fixture": "Výměna filtru Škoda",
		"bob_fixture":    "bob_fixture",
	},
	"v4.0.0": {
		"owner_fixture":   "owner_fixture",
		"member_fixture":  "member_fixture",
		"bob_fixture":     "bob_fixture",
		"coadmin_fixture": "coadmin_fixture",
	},
}

// TestUpgradeGivesEachMembershipOneCanonicalPerson checks the person linked to
// every membership, by name, and that the v1 duplicate is logged and unlinked.
func TestUpgradeGivesEachMembershipOneCanonicalPerson(t *testing.T) {
	for _, tc := range upgradeCases {
		t.Run(tc.name, func(t *testing.T) {
			pool := restoreFixture(t, tc.file)
			ctx := upgradeContext(t)
			migrateTwice(t, pool, tc.file)
			got := map[string]string{}
			for _, row := range queryStrings(t, ctx, pool, `SELECT u.login || '|' || count(s.id) || '|' || coalesce(max(s.name), '') FROM household_memberships m JOIN user_accounts u ON u.id = m.user_id LEFT JOIN subjects s ON s.household_id = m.household_id AND s.linked_user_id = m.user_id GROUP BY u.login`) {
				fields := strings.SplitN(row, "|", 3)
				if len(fields) != 3 || fields[1] != "1" {
					t.Errorf("membership row %q: want exactly one linked person", row)
					continue
				}
				got[fields[0]] = fields[2]
			}
			if !reflect.DeepEqual(got, expectedPersons[tc.name]) {
				t.Errorf("canonical persons = %v, want %v", got, expectedPersons[tc.name])
			}
			checkUnlinkLog(t, ctx, pool, tc.name)
		})
	}
}

// checkUnlinkLog requires v1 to log exactly the duplicate and v4 to log none.
func checkUnlinkLog(t *testing.T, ctx context.Context, pool *pgxpool.Pool, source string) {
	t.Helper()
	logged := queryStrings(t, ctx, pool, `SELECT s.name || '|' || u.login FROM member_person_migration_unlinks l JOIN subjects s ON s.id = l.subject_id JOIN user_accounts u ON u.id = l.user_id`)
	want := []string{"Member duplicate person|member_fixture"}
	if source == "v4.0.0" {
		want = nil
	}
	if !reflect.DeepEqual(logged, want) {
		t.Errorf("unlink log = %v, want %v", logged, want)
	}
}
