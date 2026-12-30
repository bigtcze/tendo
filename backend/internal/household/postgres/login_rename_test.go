package postgres

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/household"
	householddb "github.com/bigtcze/tendo/backend/internal/household/postgres/dbgen"
	identitypostgres "github.com/bigtcze/tendo/backend/internal/identity/postgres"
	"github.com/bigtcze/tendo/backend/internal/platform/database"
)

// loginRenameFixture wires household.LoginRenameService exactly as cmd/tendo does
// (ADR 0028): the household-owned rename transaction and the identity-owned
// renamer on the same transaction. Every effect is the real PostgreSQL adapter.
type loginRenameFixture struct {
	*adminCenterFixture
	renames *household.LoginRenameService
}

func newLoginRenameFixture(t *testing.T) (context.Context, *loginRenameFixture) {
	t.Helper()
	appURL, adminURL := os.Getenv("TEST_DATABASE_URL"), os.Getenv("TEST_DATABASE_ADMIN_URL")
	if appURL == "" || adminURL == "" {
		t.Fatal("TEST_DATABASE_URL and TEST_DATABASE_ADMIN_URL are required for real PostgreSQL login rename tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	t.Cleanup(cancel)
	admin, app := connect(t, ctx, adminURL), connect(t, ctx, appURL)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	base := newAdminCenterFixture(t, ctx, admin, app)
	base.prepare()
	t.Cleanup(base.reset)
	clock := func() time.Time { return time.Date(2026, 5, 4, 10, 0, 0, 0, time.UTC) }
	renames := household.NewLoginRenameService(NewLoginRenameRepository(app, func(tx householddb.DBTX) household.AccountLoginRenamer {
		return identitypostgres.NewAccountRenamer(tx)
	}), clock)
	return ctx, &loginRenameFixture{adminCenterFixture: base, renames: renames}
}

// renameAuditRows counts the append-only rename audit rows of an account.
func (f *loginRenameFixture) renameAuditRows(userID string) int {
	f.t.Helper()
	return f.scalarInt(`SELECT count(*) FROM login_renames WHERE user_id=$1::uuid`, userID)
}

// accountSnapshot captures every fact a rename must leave untouched: the ID,
// the email, the sign-in bindings, the memberships and the sessions.
type accountSnapshot struct {
	id, email, sessions, identities, memberships string
}

func (f *loginRenameFixture) snapshot(userID string) accountSnapshot {
	f.t.Helper()
	return accountSnapshot{
		id:          f.scalarString(`SELECT id::text FROM user_accounts WHERE id=$1::uuid`, userID),
		email:       f.scalarString(`SELECT COALESCE(email,'') FROM user_accounts WHERE id=$1::uuid`, userID),
		sessions:    f.scalarString(`SELECT COALESCE(string_agg(token_hash::text, ',' ORDER BY token_hash::text),'') FROM user_sessions WHERE user_id=$1::uuid`, userID),
		identities:  f.scalarString(`SELECT COALESCE(string_agg(issuer||'|'||subject, ',' ORDER BY issuer, subject),'') FROM oidc_identities WHERE user_id=$1::uuid`, userID),
		memberships: f.scalarString(`SELECT COALESCE(string_agg(household_id::text||':'||role, ',' ORDER BY household_id::text),'') FROM household_memberships WHERE user_id=$1::uuid`, userID),
	}
}

// ssoAccount is an account with an OIDC identity and no local password: the
// only kind a rename may touch.
func (f *loginRenameFixture) ssoAccount(login string) string {
	f.t.Helper()
	userID := f.newUserWithLogin(login)
	if _, err := f.admin.Exec(f.ctx, `INSERT INTO oidc_identities(issuer, subject, user_id, created_at)
		VALUES('https://issuer.test', $1, $2::uuid, now())`, "subject-"+login, userID); err != nil {
		f.t.Fatal(err)
	}
	return userID
}

// TestLoginRenameSameAccountRaceAgainstPostgres queues two renames of one account
// behind its row lock (ADR 0028). Both read the same stored login and send the
// same currentLogin with different targets. The lock makes the order
// deterministic: the first rename holds the account row, the second waits on it.
// Once the first commits, the second re-reads the winner's login under the lock
// and must answer login_changed, so exactly one rename succeeds, the final login
// is the winner's, and exactly one audit row exists.
func TestLoginRenameSameAccountRaceAgainstPostgres(t *testing.T) {
	ctx, f := newLoginRenameFixture(t)
	f.prepare()
	actor := f.newUserWithLogin("rename_same_actor")
	f.grantInstanceAdmin(actor)
	target := f.ssoAccount("same.original")

	// Hold the account row FOR NO KEY UPDATE, the lock LockRenameableAccount takes.
	holder, err := f.app.Begin(f.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = holder.Rollback(context.Background()) }()
	if _, err := holder.Exec(f.ctx, `SELECT 1 FROM user_accounts WHERE id=$1::uuid FOR NO KEY UPDATE`, target); err != nil {
		t.Fatalf("hold the account row: %v", err)
	}

	type outcome struct {
		result household.LoginRenameResult
		err    error
	}
	results := make([]outcome, 2)
	done := make(chan struct{}, 2)
	start := func(i int, login string) {
		go func() {
			results[i].result, results[i].err = f.renames.RenameLogin(ctx, actor, target, login, "same.original")
			done <- struct{}{}
		}()
	}
	// Both goroutines queue behind the held row: the first is observably waiting before the second starts, and the
	// second before the holder commits, so neither can run ahead of the lock.
	start(0, "same.first")
	waitForAppLockWaiters(t, f.ctx, f.app, 1)
	start(1, "same.second")
	waitForAppLockWaiters(t, f.ctx, f.app, 2)
	if err := holder.Commit(f.ctx); err != nil {
		t.Fatalf("release the account row: %v", err)
	}
	<-done
	<-done

	var winner string
	var succeeded, refused int
	for i, r := range results {
		switch {
		case r.err == nil && r.result.Changed:
			succeeded++
			winner = []string{"same.first", "same.second"}[i]
		case errors.Is(r.err, household.ErrLoginChanged):
			refused++
		default:
			t.Fatalf("unexpected outcome result=%+v err=%v", r.result, r.err)
		}
	}
	if succeeded != 1 || refused != 1 {
		t.Fatalf("succeeded=%d refused=%d want exactly one of each", succeeded, refused)
	}
	if got := f.loginOf(target); got != winner {
		t.Fatalf("final login=%q want the winner %q", got, winner)
	}
	if n := f.renameAuditRows(target); n != 1 {
		t.Fatalf("audit rows=%d want 1", n)
	}
}

// TestLoginRenameAgainstPostgres covers the rename end to end on real
// PostgreSQL: the grant gate, the success path and its audit row, the
// idempotent replay, the stored-login precondition, the password refusal, the
// uniqueness refusal, the invalid and unknown inputs, and the untouched facts.
func TestLoginRenameAgainstPostgres(t *testing.T) {
	ctx, f := newLoginRenameFixture(t)
	f.prepare()

	t.Run("without the grant the rename refuses and changes nothing", func(t *testing.T) {
		f.prepare()
		actor := f.newUserWithLogin("rename_gate_actor")
		target := f.ssoAccount("rename_gate_target")
		before := f.snapshot(target)

		_, err := f.renames.RenameLogin(ctx, actor, target, "rename.gate.new", "rename_gate_target")
		if !errors.Is(err, household.ErrInstanceAdminRequired) {
			t.Fatalf("err=%v want instance_admin_required", err)
		}
		_, err = f.renames.RenameLogin(ctx, "not-a-uuid", target, "rename.gate.new", "rename_gate_target")
		if !errors.Is(err, household.ErrInstanceAdminRequired) {
			t.Fatalf("malformed actor err=%v want instance_admin_required", err)
		}
		if got := f.loginOf(target); got != "rename_gate_target" {
			t.Fatalf("refused rename changed login to %q", got)
		}
		if f.snapshot(target) != before || f.renameAuditRows(target) != 0 {
			t.Fatal("refused rename changed account facts or wrote an audit row")
		}
	})

	t.Run("an SSO-only account renames once and writes one audit row", func(t *testing.T) {
		f.prepare()
		actor := f.newUserWithLogin("rename_ok_actor")
		f.grantInstanceAdmin(actor)
		target := f.ssoAccount("member-generated01")
		house := f.newHousehold("rename household")
		f.join(target, house, household.RoleMember)
		f.setDefault(target, house)
		before := f.snapshot(target)

		result, err := f.renames.RenameLogin(ctx, actor, target, "anna.novak", "member-generated01")
		if err != nil {
			t.Fatal(err)
		}
		if !result.Changed || result.Login != "anna.novak" || result.UserID != target {
			t.Fatalf("result=%+v", result)
		}
		if got := f.loginOf(target); got != "anna.novak" {
			t.Fatalf("stored login=%q", got)
		}
		if after := f.snapshot(target); after != before {
			t.Fatalf("rename changed account facts: before=%+v after=%+v", before, after)
		}
		if n := f.renameAuditRows(target); n != 1 {
			t.Fatalf("audit rows=%d want 1", n)
		}
		var actorStored string
		if err := f.admin.QueryRow(ctx, `SELECT actor_user_id::text FROM login_renames WHERE user_id=$1::uuid`, target).Scan(&actorStored); err != nil || actorStored != actor {
			t.Fatalf("audit actor=%q err=%v", actorStored, err)
		}
	})

	t.Run("a repeat with the same login is an idempotent success with no audit row", func(t *testing.T) {
		f.prepare()
		actor := f.newUserWithLogin("rename_idem_actor")
		f.grantInstanceAdmin(actor)
		target := f.ssoAccount("idem.target")

		if _, err := f.renames.RenameLogin(ctx, actor, target, "idem.renamed", "idem.target"); err != nil {
			t.Fatal(err)
		}
		result, err := f.renames.RenameLogin(ctx, actor, target, "idem.renamed", "idem.renamed")
		if err != nil {
			t.Fatalf("replay err=%v", err)
		}
		if result.Changed || result.Login != "idem.renamed" {
			t.Fatalf("replay result=%+v", result)
		}
		if n := f.renameAuditRows(target); n != 1 {
			t.Fatalf("audit rows=%d want 1 after a replay", n)
		}
	})

	t.Run("a stored login other than the one read is login_changed and changes nothing", func(t *testing.T) {
		f.prepare()
		actor := f.newUserWithLogin("rename_stale_actor")
		f.grantInstanceAdmin(actor)
		target := f.ssoAccount("stale.original")
		if _, err := f.admin.Exec(f.ctx, `UPDATE user_accounts SET login='stale.changed' WHERE id=$1::uuid`, target); err != nil {
			t.Fatal(err)
		}
		before := f.snapshot(target)

		_, err := f.renames.RenameLogin(ctx, actor, target, "stale.new", "stale.original")
		if !errors.Is(err, household.ErrLoginChanged) {
			t.Fatalf("err=%v want login_changed", err)
		}
		if got := f.loginOf(target); got != "stale.changed" {
			t.Fatalf("stale rename changed login to %q", got)
		}
		if f.snapshot(target) != before || f.renameAuditRows(target) != 0 {
			t.Fatal("stale rename changed facts or wrote an audit row")
		}
	})

	t.Run("an account with a local password is refused and changes nothing", func(t *testing.T) {
		f.prepare()
		actor := f.newUserWithLogin("rename_pw_actor")
		f.grantInstanceAdmin(actor)
		target := f.newUserWithLogin("local.password.user")
		f.password(target)
		before := f.snapshot(target)

		_, err := f.renames.RenameLogin(ctx, actor, target, "local.renamed", "local.password.user")
		if !errors.Is(err, household.ErrLoginNotRenameable) {
			t.Fatalf("err=%v want login_not_renameable", err)
		}
		if got := f.loginOf(target); got != "local.password.user" {
			t.Fatalf("password account renamed to %q", got)
		}
		if f.snapshot(target) != before || f.renameAuditRows(target) != 0 {
			t.Fatal("refused password rename changed facts or wrote an audit row")
		}
	})

	t.Run("a login another live account holds is login_unavailable and changes nothing", func(t *testing.T) {
		f.prepare()
		actor := f.newUserWithLogin("rename_taken_actor")
		f.grantInstanceAdmin(actor)
		target := f.ssoAccount("taken.source")
		f.newUserWithLogin("taken.holder")
		before := f.snapshot(target)

		_, err := f.renames.RenameLogin(ctx, actor, target, "taken.holder", "taken.source")
		if !errors.Is(err, household.ErrLoginUnavailable) {
			t.Fatalf("err=%v want login_unavailable", err)
		}
		if got := f.loginOf(target); got != "taken.source" {
			t.Fatalf("taken rename changed login to %q", got)
		}
		if f.snapshot(target) != before || f.renameAuditRows(target) != 0 {
			t.Fatal("taken rename changed facts or wrote an audit row")
		}
	})

	t.Run("a deleted account is not found and never renamed", func(t *testing.T) {
		f.prepare()
		actor := f.newUserWithLogin("rename_deleted_actor")
		f.grantInstanceAdmin(actor)
		target := f.ssoAccount("deleted.target")
		if _, err := f.admin.Exec(f.ctx, `UPDATE user_accounts SET login='~deleted-' || replace(id::text,'-',''), deleted_at=now(),
			email=NULL, default_household_id=NULL WHERE id=$1::uuid`, target); err != nil {
			t.Fatal(err)
		}

		_, err := f.renames.RenameLogin(ctx, actor, target, "revived.name", "deleted.target")
		if !errors.Is(err, household.ErrNotFound) {
			t.Fatalf("err=%v want not_found", err)
		}
		if f.renameAuditRows(target) != 0 {
			t.Fatal("deleted account wrote a rename audit row")
		}
	})

	t.Run("an unknown account is not found", func(t *testing.T) {
		f.prepare()
		actor := f.newUserWithLogin("rename_unknown_actor")
		f.grantInstanceAdmin(actor)
		_, err := f.renames.RenameLogin(ctx, actor, "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b62", "anyone.new", "anyone")
		if !errors.Is(err, household.ErrNotFound) {
			t.Fatalf("err=%v want not_found", err)
		}
	})

	t.Run("a malformed account identifier is an invalid reference", func(t *testing.T) {
		f.prepare()
		actor := f.newUserWithLogin("rename_bad_id_actor")
		f.grantInstanceAdmin(actor)
		_, err := f.renames.RenameLogin(ctx, actor, "not-a-uuid", "anyone.new", "anyone")
		var validation *household.ValidationError
		if !errors.As(err, &validation) || validation.Field != "userId" || validation.Code != "invalid_reference" {
			t.Fatalf("err=%v want invalid_reference on userId", err)
		}
	})

	t.Run("a login outside the pattern is an invalid format and changes nothing", func(t *testing.T) {
		f.prepare()
		actor := f.newUserWithLogin("rename_fmt_actor")
		f.grantInstanceAdmin(actor)
		target := f.ssoAccount("format.source")
		for _, bad := range []string{"Anna Novak", "ab", "a@example.com", "-leading", strings.Repeat("a", 65)} {
			_, err := f.renames.RenameLogin(ctx, actor, target, bad, "format.source")
			var validation *household.ValidationError
			if !errors.As(err, &validation) || validation.Field != "login" || validation.Code != "invalid_format" {
				t.Fatalf("login %q err=%v want invalid_format on login", bad, err)
			}
		}
		if got := f.loginOf(target); got != "format.source" {
			t.Fatalf("invalid format changed login to %q", got)
		}
	})

	t.Run("a rename blocked behind a held login is login_unavailable once the holder commits", func(t *testing.T) {
		f.prepare()
		actor := f.newUserWithLogin("rename_race_actor")
		f.grantInstanceAdmin(actor)
		first := f.ssoAccount("race.first")
		second := f.ssoAccount("race.second")

		// Deterministic interleaving: an open transaction takes the shared login
		// (its unique index entry) by renaming the first account, without
		// committing. The second rename then blocks on user_accounts_login_key.
		// Committing the holder makes the second rename's write violate the
		// index, which must surface as login_unavailable.
		holder, err := f.app.Begin(f.ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = holder.Rollback(context.Background()) }()
		if _, err := holder.Exec(f.ctx, `UPDATE user_accounts SET login='race.shared' WHERE id=$1::uuid`, first); err != nil {
			t.Fatalf("hold the shared login: %v", err)
		}

		var result error
		done := make(chan struct{})
		go func() {
			defer close(done)
			_, result = f.renames.RenameLogin(ctx, actor, second, "race.shared", "race.second")
		}()
		waitForAppLockWaiters(t, f.ctx, f.app, 1)
		if err := holder.Commit(f.ctx); err != nil {
			t.Fatalf("release the shared login: %v", err)
		}
		<-done
		if !errors.Is(result, household.ErrLoginUnavailable) {
			t.Fatalf("blocked rename err=%v want login_unavailable", result)
		}
		if got := f.loginOf(second); got != "race.second" {
			t.Fatalf("refused rename changed login to %q", got)
		}
		if n := f.renameAuditRows(second); n != 0 {
			t.Fatalf("refused rename wrote %d audit rows", n)
		}
		holders := f.scalarInt(`SELECT count(*) FROM user_accounts WHERE login='race.shared' AND deleted_at IS NULL`)
		if holders != 1 {
			t.Fatalf("live holders of race.shared=%d want 1", holders)
		}
	})
}
