package database_test

import (
	"context"
	"reflect"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Explicit checks for the columns the generic snapshot excludes. Each rule is
// asserted with its exact expected value, so an exclusion never hides a change.

// expectedRoles maps each login to its role after migration. v1 had owner and
// member; 017 renames owner to admin. v4 already had admin, so its roles stay.
var expectedRoles = map[string]map[string]string{
	"v1.0.0": {"owner_fixture": "admin", "member_fixture": "member", "bob_fixture": "member"},
	"v4.0.0": {"owner_fixture": "admin", "member_fixture": "member", "bob_fixture": "member", "coadmin_fixture": "admin"},
}

// expectedMembershipVersions are the membership versions after migration. v1
// has no version column (017 adds it at 1); v4 keeps the versions it recorded.
var expectedMembershipVersions = map[string]map[string]string{
	"v1.0.0": {"owner_fixture": "1", "member_fixture": "1", "bob_fixture": "1"},
	"v4.0.0": {"owner_fixture": "1", "member_fixture": "1", "bob_fixture": "1", "coadmin_fixture": "2"},
}

// expectedDigests maps each invitation creation key to whether it keeps a
// token digest after migration. Only the pending invitation keeps one (ADR 0024).
var expectedDigests = map[string]map[string]string{
	"v1.0.0": {
		"fixture-member": "false", "fixture-bob": "false", "fixture-pending": "true",
		"fixture-revoked": "false", "fixture-expired": "false",
	},
	"v4.0.0": {
		"fixture-member": "false", "fixture-bob": "false", "fixture-coadmin": "false",
		"fixture-pending": "true", "fixture-revoked": "false", "fixture-expired": "false",
	},
}

// TestUpgradeRolesAndMembershipVersions checks owner->admin and that memberships
// keep the versions the source recorded.
func TestUpgradeRolesAndMembershipVersions(t *testing.T) {
	for _, tc := range upgradeCases {
		t.Run(tc.name, func(t *testing.T) {
			pool := restoreFixture(t, tc.file)
			ctx := upgradeContext(t)
			migrateTwice(t, pool, tc.file)
			roles := keyValues(t, ctx, pool, `SELECT u.login, m.role FROM household_memberships m JOIN user_accounts u ON u.id = m.user_id`)
			if !reflect.DeepEqual(roles, expectedRoles[tc.name]) {
				t.Errorf("roles = %v, want %v", roles, expectedRoles[tc.name])
			}
			versions := keyValues(t, ctx, pool, `SELECT u.login, m.version::text FROM household_memberships m JOIN user_accounts u ON u.id = m.user_id`)
			if !reflect.DeepEqual(versions, expectedMembershipVersions[tc.name]) {
				t.Errorf("membership versions = %v, want %v", versions, expectedMembershipVersions[tc.name])
			}
		})
	}
}

// TestUpgradeInvitationDigests checks that each invitation keeps all of its
// rows and creation keys, that only the pending invitation keeps a digest, and
// that the pending digest is byte-identical to the one the source recorded.
func TestUpgradeInvitationDigests(t *testing.T) {
	for _, tc := range upgradeCases {
		t.Run(tc.name, func(t *testing.T) {
			pool := restoreFixture(t, tc.file)
			ctx := upgradeContext(t)
			const pendingDigest = `SELECT encode(token_hash, 'hex') FROM household_invitations WHERE creation_key = 'fixture-pending'`
			before := queryStrings(t, ctx, pool, pendingDigest)
			migrateTwice(t, pool, tc.file)
			got := keyValues(t, ctx, pool, `SELECT creation_key, (token_hash IS NOT NULL)::text FROM household_invitations`)
			if !reflect.DeepEqual(got, expectedDigests[tc.name]) {
				t.Errorf("invitation digests = %v, want %v", got, expectedDigests[tc.name])
			}
			if after := queryStrings(t, ctx, pool, pendingDigest); !reflect.DeepEqual(after, before) || len(before) != 1 {
				t.Errorf("pending invitation digest changed: before %v after %v", before, after)
			}
		})
	}
}

// keyValues runs a two-column query and maps the first column to the second.
func keyValues(t *testing.T, ctx context.Context, pool *pgxpool.Pool, query string) map[string]string {
	t.Helper()
	rows, err := pool.Query(ctx, query)
	if err != nil {
		t.Fatalf("%s: %v", query, err)
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var key, value string
		if err := rows.Scan(&key, &value); err != nil {
			t.Fatal(err)
		}
		if _, dup := out[key]; dup {
			t.Fatalf("duplicate key %q from %s", key, query)
		}
		out[key] = value
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}
