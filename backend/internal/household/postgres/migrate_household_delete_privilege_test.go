package postgres

import (
	"context"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/database"
	testpostgres "github.com/bigtcze/tendo/backend/internal/testpostgres"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// householdCascadeTables are the relations whose rows reference a household
// with ON DELETE CASCADE. Deleting the household as the table owner would take
// all of them, including the append-only audit tables the runtime role can
// never delete from directly.
var householdCascadeTables = []string{
	"household_memberships", "subjects", "items", "item_completions",
	"household_invitations", "household_role_changes", "household_member_removals",
	"household_member_assignments", "household_creations", "password_reset_tokens",
	"mcp_household_policies",
}

// requireRuntimeHouseholdDelete asserts whether the runtime role holds DELETE
// on households, and that it never holds TRUNCATE.
func requireRuntimeHouseholdDelete(t *testing.T, ctx context.Context, admin *pgxpool.Pool, want bool) {
	t.Helper()
	var del, trunc bool
	if err := admin.QueryRow(ctx, `SELECT has_table_privilege('tendo','households','DELETE'),
		has_table_privilege('tendo','households','TRUNCATE')`).Scan(&del, &trunc); err != nil {
		t.Fatal(err)
	}
	if del != want || trunc {
		t.Fatalf("tendo households DELETE=%v TRUNCATE=%v, want DELETE=%v TRUNCATE=false", del, trunc, want)
	}
}

// householdCascadeCounts returns the row count of every cascade table for one
// household.
func householdCascadeCounts(t *testing.T, ctx context.Context, admin *pgxpool.Pool, household string) map[string]int {
	t.Helper()
	counts := make(map[string]int, len(householdCascadeTables)+1)
	counts["households"] = migrationInt(t, ctx, admin, `SELECT count(*) FROM households WHERE id=$1::uuid`, household)
	for _, table := range householdCascadeTables {
		counts[table] = migrationInt(t, ctx, admin, `SELECT count(*) FROM `+pgx.Identifier{table}.Sanitize()+` WHERE household_id=$1::uuid`, household)
	}
	return counts
}

// TestMigrationThirtyThreeRuntimeRoleCannotDeleteHouseholds covers migration
// 033 (#458 A1). No application path deletes a household, but the v1 setup
// granted the runtime role DELETE on households. Because ON DELETE CASCADE runs
// with the owner's rights, that grant let the runtime role wipe a household's
// items, completion history and audit tables in one statement. After 033 the
// runtime role is refused and every row survives. Down restores the v32 grant
// exactly and Up removes it again.
func TestMigrationThirtyThreeRuntimeRoleCannotDeleteHouseholds(t *testing.T) {
	admin := migrationFixture(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	requireSchemaVersion(t, ctx, admin, 42)
	requireRuntimeHouseholdDelete(t, ctx, admin, false)
	// The list is complete: every direct ON DELETE CASCADE reference to
	// households is in it (item_completions cascades through items).
	direct := migrationString(t, ctx, admin, `SELECT string_agg(conrelid::regclass::text, ',' ORDER BY conrelid::regclass::text)
		FROM pg_constraint WHERE contype='f' AND confrelid='households'::regclass AND confdeltype='c'`)
	if want := "household_creations,household_invitations,household_member_assignments,household_member_removals,household_memberships,household_role_changes,items,mcp_household_policies,password_reset_tokens,reminder_household_runs,subjects"; direct != want {
		t.Fatalf("households cascade references=%s want %s", direct, want)
	}

	// A household with history: members, a subject, an item, a completion,
	// an invitation and one row in each audit table the cascade would reach.
	house := insertMigrationHousehold(t, ctx, admin, "migration 033 house")
	owner := insertMigrationAccount(t, ctx, admin, "migration_033_owner")
	member := insertMigrationAccount(t, ctx, admin, "migration_033_member")
	fingerprint := `decode(repeat('ab',32),'hex')`
	seed := pgx.NamedArgs{"house": house, "owner": owner, "member": member}
	for _, statement := range []string{
		`INSERT INTO household_memberships(user_id,household_id,role) VALUES (@owner::uuid,@house::uuid,'admin'),(@member::uuid,@house::uuid,'member')`,
		`INSERT INTO mcp_household_policies(household_id,read_allowed,write_allowed) VALUES (@house::uuid,false,true)`,
		`INSERT INTO subjects(household_id,type,name) VALUES (@house::uuid,'home','Flat')`,
		`INSERT INTO items(household_id,subject_id,title) SELECT @house::uuid,id,'Filter' FROM subjects WHERE household_id=@house::uuid`,
		`INSERT INTO item_completions(household_id,item_id,completed_on,completed_by_user_id,prior_workflow_state,item_version_before,idempotency_key,request_fingerprint)
		 SELECT @house::uuid,id,DATE '2026-01-01',@owner::uuid,'open',1,'migration-033',` + fingerprint + ` FROM items WHERE household_id=@house::uuid`,
		`INSERT INTO household_invitations(household_id,created_by_user_id,token_hash,creation_key,created_at,expires_at)
		 VALUES (@house::uuid,@owner::uuid,` + fingerprint + `,'migration-033',now(),now()+interval '1 day')`,
		`INSERT INTO household_role_changes(household_id,target_user_id,actor_user_id,previous_role,new_role,changed_at)
		 VALUES (@house::uuid,@member::uuid,@owner::uuid,'admin','member',now())`,
		`INSERT INTO household_member_removals(household_id,target_user_id,actor_user_id,previous_role,removed_at,actor_authority)
		 VALUES (@house::uuid,@member::uuid,@owner::uuid,'member',now(),'household_admin')`,
		`INSERT INTO household_member_assignments(household_id,target_user_id,actor_user_id,role,actor_authority,assigned_at)
		 VALUES (@house::uuid,@member::uuid,@owner::uuid,'member','instance_admin',now())`,
		`INSERT INTO household_creations(household_id,actor_user_id,creation_key,request_fingerprint,created_at)
		 VALUES (@house::uuid,@owner::uuid,'migration-033',` + fingerprint + `,now())`,
		`INSERT INTO password_reset_tokens(household_id,target_user_id,created_by_user_id,token_hash,created_at,expires_at)
		 VALUES (@house::uuid,@member::uuid,@owner::uuid,decode(repeat('cd',32),'hex'),now(),now()+interval '1 hour')`,
	} {
		if _, err := admin.Exec(ctx, statement, seed); err != nil {
			t.Fatalf("seed %q: %v", statement, err)
		}
	}
	before := householdCascadeCounts(t, ctx, admin, house)
	for table, count := range before {
		if count == 0 {
			t.Fatalf("seed left %s empty", table)
		}
	}

	// The runtime role is refused, and nothing is removed.
	err := asRuntimeRole(t, ctx, admin, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `DELETE FROM households WHERE id=$1::uuid`, house)
		return err
	})
	requireSQLState(t, "42501", err)
	after := householdCascadeCounts(t, ctx, admin, house)
	for table, count := range before {
		if after[table] != count {
			t.Fatalf("%s rows after refused delete=%d want %d", table, after[table], count)
		}
	}

	// The account DELETE the OIDC discard path keeps cannot reach history
	// either: completions and audits reference accounts without ON DELETE.
	// Only these non-history references follow an account delete; a history
	// table added here would let the runtime role erase it. The notification
	// tables (#841) hold settings and a pending code, not history, so they
	// follow the account too.
	accountCascades := migrationString(t, ctx, admin, `SELECT string_agg(c.conrelid::regclass::text || '.' || a.attname, ',' ORDER BY c.conrelid::regclass::text, a.attname)
		FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
		WHERE c.contype='f' AND c.confrelid='user_accounts'::regclass AND c.confdeltype IN ('c','n','d')`)
	if want := "email_notification_settings.user_id,email_notification_verifications.user_id,household_memberships.user_id,local_credentials.user_id,mcp_account_policies.user_id,oidc_flows.user_id,oidc_identities.user_id,password_reset_tokens.target_user_id,user_sessions.user_id"; accountCascades != want {
		t.Fatalf("user_accounts delete-following references=%s want %s", accountCascades, want)
	}
	err = asRuntimeRole(t, ctx, admin, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `DELETE FROM user_accounts WHERE id=$1::uuid`, owner)
		return err
	})
	requireSQLState(t, "23503", err)
	if got := householdCascadeCounts(t, ctx, admin, house); got["household_memberships"] != before["household_memberships"] || got["item_completions"] != before["item_completions"] {
		t.Fatalf("rows after refused account delete=%v want %v", got, before)
	}

	// Down gives back exactly the v32 grant; Up takes it away again. The rollback
	// also reverts 039, which refuses while a household value exists, so the
	// seeded policy row goes first. The cascade inventory above already covered it.
	if _, err := admin.Exec(ctx, `DELETE FROM mcp_household_policies WHERE household_id=$1::uuid`, house); err != nil {
		t.Fatal(err)
	}
	delete(before, "mcp_household_policies")
	if _, err := admin.Exec(ctx, testpostgres.RevertVersion33SQL); err != nil {
		t.Fatalf("reverse 033: %v", err)
	}
	requireSchemaVersion(t, ctx, admin, 32)
	requireRuntimeHouseholdDelete(t, ctx, admin, true)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatalf("re-apply 033: %v", err)
	}
	requireSchemaVersion(t, ctx, admin, 42)
	requireRuntimeHouseholdDelete(t, ctx, admin, false)
	final := householdCascadeCounts(t, ctx, admin, house)
	for table, count := range before {
		if final[table] != count {
			t.Fatalf("%s rows after Down/Up=%d want %d", table, final[table], count)
		}
	}
}
