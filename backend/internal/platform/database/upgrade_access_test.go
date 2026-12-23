package database_test

import (
	"context"
	"reflect"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Access and identity checks after the historical upgrade: instance
// administration, carried sessions, email inference and the MCP policy rows.

// TestUpgradeGrantsOnlySetupAccountInstanceAdmin checks that the setup account
// (the owner created in the single setup transaction) is the only instance
// administrator, with the v4 bootstrap grant source (migration 022).
func TestUpgradeGrantsOnlySetupAccountInstanceAdmin(t *testing.T) {
	for _, tc := range upgradeCases {
		t.Run(tc.name, func(t *testing.T) {
			pool := restoreFixture(t, tc.file)
			ctx := upgradeContext(t)
			migrateTwice(t, pool, tc.file)
			got := keyValues(t, ctx, pool, `SELECT u.login, a.grant_source FROM instance_admins a JOIN user_accounts u ON u.id = a.user_id`)
			want := map[string]string{"owner_fixture": "v4_bootstrap_migration"}
			if !reflect.DeepEqual(got, want) {
				t.Errorf("instance admins = %v, want %v", got, want)
			}
		})
	}
}

// TestUpgradeCarriedSessionsAreLegacyAndEmailUninferred checks that sessions
// carried from the source are marked legacy, and that no email or verification
// is inferred for any existing account.
func TestUpgradeCarriedSessionsAreLegacyAndEmailUninferred(t *testing.T) {
	for _, tc := range upgradeCases {
		t.Run(tc.name, func(t *testing.T) {
			pool := restoreFixture(t, tc.file)
			ctx := upgradeContext(t)
			migrateTwice(t, pool, tc.file)
			methods := queryStrings(t, ctx, pool, `SELECT sign_in_method FROM user_sessions ORDER BY id`)
			if want := []string{"legacy", "legacy"}; !reflect.DeepEqual(methods, want) {
				t.Errorf("session sign-in methods = %v, want %v", methods, want)
			}
			if n := countRows(t, ctx, pool, `SELECT count(*) FROM user_accounts WHERE email IS NOT NULL OR email_verified_at IS NOT NULL OR email_source IS NOT NULL OR email_issuer IS NOT NULL`); n != 0 {
				t.Errorf("%d accounts gained an inferred email", n)
			}
		})
	}
}

// expectedMCPInstallation is the default installation policy row after 032.
const expectedMCPInstallation = "true|true|tendo:read,tendo:write|1"

// TestUpgradeMCPPoliciesAreDefaults checks the single installation policy row,
// one default account policy per account, and that no policy event was written.
func TestUpgradeMCPPoliciesAreDefaults(t *testing.T) {
	for _, tc := range upgradeCases {
		t.Run(tc.name, func(t *testing.T) {
			pool := restoreFixture(t, tc.file)
			ctx := upgradeContext(t)
			migrateTwice(t, pool, tc.file)
			rows := queryStrings(t, ctx, pool, `SELECT enabled::text || '|' || default_account_enabled::text || '|' || array_to_string(default_max_scopes, ',') || '|' || version::text FROM mcp_installation_policy`)
			if !reflect.DeepEqual(rows, []string{expectedMCPInstallation}) {
				t.Errorf("installation policy rows = %v, want [%s]", rows, expectedMCPInstallation)
			}
			checkAccountPolicies(t, ctx, pool)
			if n := countRows(t, ctx, pool, `SELECT count(*) FROM mcp_policy_events`); n != 0 {
				t.Errorf("mcp_policy_events = %d, want 0", n)
			}
		})
	}
}

// checkAccountPolicies requires exactly one default account policy per account.
func checkAccountPolicies(t *testing.T, ctx context.Context, pool *pgxpool.Pool) {
	t.Helper()
	accounts := countRows(t, ctx, pool, `SELECT count(*) FROM user_accounts`)
	policies := countRows(t, ctx, pool, `SELECT count(*) FROM mcp_account_policies`)
	defaults := countRows(t, ctx, pool, `SELECT count(*) FROM mcp_account_policies WHERE user_enabled AND user_scopes = ARRAY['tendo:read','tendo:write']::text[] AND admin_enabled IS NULL AND admin_max_scopes IS NULL AND version = 1`)
	if policies != accounts || defaults != accounts {
		t.Errorf("account policies = %d (defaults %d) for %d accounts, want one default each", policies, defaults, accounts)
	}
}
