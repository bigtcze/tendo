package postgres

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/database"
	"github.com/bigtcze/tendo/backend/internal/testpostgres"
)

// Migration 040 adds the consent mark and the household_admin authority. Its
// Down cannot represent either fact in the earlier schema, so it must refuse
// once either exists and succeed on an unused database (ADR 0029).
func TestMigrationFortyDownRefusesOnceDirectAddExists(t *testing.T) {
	admin := migrationFixture(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	user := insertMigrationAccount(t, ctx, admin, "direct_040_user")
	actor := insertMigrationAccount(t, ctx, admin, "direct_040_actor")
	house := insertMigrationHousehold(t, ctx, admin, "direct_040_house")
	if _, err := admin.Exec(ctx, `INSERT INTO household_memberships(user_id, household_id, role) VALUES ($1::uuid, $2::uuid, 'member'), ($3::uuid, $2::uuid, 'admin')`, user, house, actor); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name, set, reset string
		args             []any
	}{
		{"marked membership",
			`UPDATE household_memberships SET added_directly=true WHERE user_id=$1::uuid`,
			`UPDATE household_memberships SET added_directly=false WHERE user_id=$1::uuid`, []any{user}},
		{"household_admin assignment",
			`INSERT INTO household_member_assignments(household_id,target_user_id,actor_user_id,role,actor_authority,assigned_at)
			 VALUES ($1::uuid,$2::uuid,$3::uuid,'member','household_admin',now())`,
			`DELETE FROM household_member_assignments WHERE actor_authority='household_admin'`, []any{house, user, actor}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := execWithArgs(ctx, admin, tc.set, tc.args...); err != nil {
				t.Fatalf("set: %v", err)
			}
			_, err := admin.Exec(ctx, testpostgres.RevertVersion40SQL)
			if err == nil || !strings.Contains(err.Error(), "migration 040 cannot be reversed") {
				t.Fatalf("Down err=%v want refusal", err)
			}
			requireSchemaVersion(t, ctx, admin, 40)
			if err := execWithArgs(ctx, admin, tc.reset, tc.args...); err != nil {
				t.Fatalf("reset: %v", err)
			}
		})
	}

	if _, err := admin.Exec(ctx, testpostgres.RevertVersion40SQL); err != nil {
		t.Fatalf("Down on an unused 040: %v", err)
	}
	requireSchemaVersion(t, ctx, admin, 39)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatalf("re-apply 040: %v", err)
	}
	requireSchemaVersion(t, ctx, admin, 40)
}
