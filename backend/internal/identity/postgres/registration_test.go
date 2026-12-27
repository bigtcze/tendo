package postgres

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/household"
	householdpostgres "github.com/bigtcze/tendo/backend/internal/household/postgres"
	householdpostgresdb "github.com/bigtcze/tendo/backend/internal/household/postgres/dbgen"
	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/bigtcze/tendo/backend/internal/platform/database"
	"github.com/jackc/pgx/v5/pgxpool"
)

// registrationRepo builds the repository the way registerAPI does, with a real
// household factory, so onboarding runs the production provisioning graph.
func registrationRepo(app *pgxpool.Pool) *Repository {
	return NewWithInvitations(app, func(queries *householdpostgresdb.Queries) identity.OwnerHouseholdService {
		return household.NewBootstrapService(householdpostgres.NewBootstrapRepository(queries))
	}, memberPeopleFactory, invitationFactory)
}

func registrationEnv(t *testing.T) (context.Context, *pgxpool.Pool, *pgxpool.Pool) {
	t.Helper()
	appURL, adminURL := os.Getenv("TEST_DATABASE_URL"), os.Getenv("TEST_DATABASE_ADMIN_URL")
	if appURL == "" || adminURL == "" {
		t.Fatal("TEST_DATABASE_URL and TEST_DATABASE_ADMIN_URL are required for real PostgreSQL registration tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	t.Cleanup(cancel)
	admin, app := connect(t, ctx, adminURL), connect(t, ctx, appURL)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	return ctx, admin, app
}

// registrationService builds the production registration service over the real
// repository and a real session service, the way main.go composes them.
func registrationService(repo *Repository) (*identity.RegistrationService, error) {
	sessions, err := identity.NewSessionService(repo, time.Now)
	if err != nil {
		return nil, err
	}
	service := identity.NewRegistrationService(repo, sessions, true, func(context.Context) (bool, error) { return true, nil })
	service.SetPasswordHasher(func(string) (string, error) { return "$argon2id$placeholder", nil })
	return service, nil
}

// registerLogin self-registers an account through the production service and
// returns its id. The password hash is a placeholder: this suite exercises the
// persistence, not the password work, which the unit tests cover.
func registerLogin(t *testing.T, ctx context.Context, repo *Repository, login string) string {
	t.Helper()
	service, err := registrationService(repo)
	if err != nil {
		t.Fatal(err)
	}
	session, err := service.Register(ctx, identity.RegistrationInput{Login: login, Password: "correct horse battery"})
	if err != nil {
		t.Fatalf("register %s: %v", login, err)
	}
	return session.Principal.UserID
}

// onboard completes onboarding through the production RegistrationService, so
// the tests run the same provisioning path the HTTP route does.
func onboard(ctx context.Context, repo *Repository, userID, name string) (string, error) {
	service, err := registrationService(repo)
	if err != nil {
		return "", err
	}
	return service.CompleteOnboarding(ctx, userID, household.Bootstrap{Name: name, Timezone: "Europe/Prague"})
}

func countHouseholdsOwnedBy(t *testing.T, ctx context.Context, admin *pgxpool.Pool, userID string) int {
	t.Helper()
	var n int
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM household_memberships WHERE user_id=$1::uuid AND role='admin'`, userID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestRegistrationPostgresOnboardingCreatesOnceAndRetriesAreRefused(t *testing.T) {
	ctx, admin, app := registrationEnv(t)
	repo := registrationRepo(app)
	userID := registerLogin(t, ctx, repo, "reg_retry_"+time.Now().Format("150405.000000"))
	pending := func() bool {
		var p bool
		if err := admin.QueryRow(ctx, `SELECT registration_onboarding_pending FROM user_accounts WHERE id=$1::uuid`, userID).Scan(&p); err != nil {
			t.Fatal(err)
		}
		return p
	}
	if !pending() {
		t.Fatal("freshly registered account must be pending onboarding")
	}
	if _, err := onboard(ctx, repo, userID, "Veselí"); err != nil {
		t.Fatalf("first onboarding: %v", err)
	}
	if pending() {
		t.Fatal("onboarding did not clear the flag")
	}
	if got := countHouseholdsOwnedBy(t, ctx, admin, userID); got != 1 {
		t.Fatalf("admin memberships=%d want 1", got)
	}
	if _, err := onboard(ctx, repo, userID, "Second"); !errors.Is(err, identity.ErrOnboardingComplete) {
		t.Fatalf("retry err=%v want ErrOnboardingComplete", err)
	}
	if got := countHouseholdsOwnedBy(t, ctx, admin, userID); got != 1 {
		t.Fatalf("retry created a duplicate household: admin memberships=%d", got)
	}
}

func TestRegistrationPostgresInterruptedOnboardingLeavesNothingBehind(t *testing.T) {
	ctx, admin, app := registrationEnv(t)
	repo := registrationRepo(app)
	userID := registerLogin(t, ctx, repo, "reg_interrupt_"+time.Now().Format("150405.000000"))
	// A failure after the household row exists must roll back every write.
	boom := errors.New("injected failure")
	err := repo.WithOnboardingTransaction(ctx, userID, func(tx identity.OnboardingTransaction, households identity.OwnerHouseholdService) error {
		if _, _, lockErr := tx.LockPendingOnboarding(ctx, userID); lockErr != nil {
			return lockErr
		}
		if _, createErr := households.CreateOwnerHousehold(ctx, household.Bootstrap{Name: "Ghost", Timezone: "UTC"}, userID); createErr != nil {
			return createErr
		}
		return boom
	})
	if !errors.Is(err, boom) {
		t.Fatalf("err=%v want injected failure", err)
	}
	var stillPending bool
	if err := admin.QueryRow(ctx, `SELECT registration_onboarding_pending FROM user_accounts WHERE id=$1::uuid`, userID).Scan(&stillPending); err != nil {
		t.Fatal(err)
	}
	if !stillPending {
		t.Fatal("interrupted onboarding cleared the flag")
	}
	if got := countHouseholdsOwnedBy(t, ctx, admin, userID); got != 0 {
		t.Fatalf("interrupted onboarding left %d admin memberships", got)
	}
	// The retry after an interruption completes normally, exactly once.
	if _, err := onboard(ctx, repo, userID, "Home"); err != nil {
		t.Fatalf("retry after interruption: %v", err)
	}
	if got := countHouseholdsOwnedBy(t, ctx, admin, userID); got != 1 {
		t.Fatalf("admin memberships after retry=%d want 1", got)
	}
}

func TestRegistrationPostgresDuplicateLoginIsUnavailable(t *testing.T) {
	ctx, _, app := registrationEnv(t)
	repo := registrationRepo(app)
	login := "reg_dup_" + time.Now().Format("150405.000000")
	registerLogin(t, ctx, repo, login)
	service, err := registrationService(repo)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.Register(ctx, identity.RegistrationInput{Login: login, Password: "correct horse battery"}); !errors.Is(err, identity.ErrLoginUnavailable) {
		t.Fatalf("duplicate login err=%v want ErrLoginUnavailable", err)
	}
}

func TestRegistrationPostgresPendingAccountCannotJoinInvitedHousehold(t *testing.T) {
	ctx, admin, app := registrationEnv(t)
	repo := registrationRepo(app)
	userID := registerLogin(t, ctx, repo, "reg_pending_join_"+time.Now().Format("150405.000000"))
	// The shared existing-account lock refuses a pending account before any join
	// write can happen, so no membership row can appear.
	invitations := NewInvitationRepository(app, invitationFactory, memberPeopleFactory)
	err := invitations.WithInvitationTransaction(ctx, func(tx identity.InvitationTransaction) error {
		_, lockErr := tx.LockUser(ctx, userID)
		return lockErr
	})
	if !errors.Is(err, identity.ErrOnboardingRequired) {
		t.Fatalf("pending account lock err=%v want ErrOnboardingRequired", err)
	}
	if got := countHouseholdsOwnedBy(t, ctx, admin, userID); got != 0 {
		t.Fatalf("pending account gained %d admin memberships", got)
	}
}

func TestRegistrationPostgresCompletedAccountCanCreateAndJoinMultipleHouseholds(t *testing.T) {
	ctx, admin, app := registrationEnv(t)
	repo := registrationRepo(app)
	userID := registerLogin(t, ctx, repo, "reg_multi_"+time.Now().Format("150405.000000"))
	first, err := onboard(ctx, repo, userID, "First")
	if err != nil {
		t.Fatalf("first household: %v", err)
	}
	// Onboarding leaves the account unrestricted, so it may hold a second
	// membership through the existing-account rule.
	if first == "" {
		t.Fatal("onboarding returned no household id")
	}
	var pending bool
	if err := admin.QueryRow(ctx, `SELECT registration_onboarding_pending FROM user_accounts WHERE id=$1::uuid`, userID).Scan(&pending); err != nil {
		t.Fatal(err)
	}
	if pending {
		t.Fatal("completed account still reports pending onboarding")
	}
	if got := countHouseholdsOwnedBy(t, ctx, admin, userID); got != 1 {
		t.Fatalf("admin memberships=%d want exactly the onboarding household", got)
	}
	// A real invitation to a second household, created by that household's
	// admin and accepted by the completed account through the production path.
	// The fixture is inserted directly: invitationFixture truncates the shared
	// tables and would remove the account under test.
	stamp := time.Now().Format("150405.000000")
	var ownerID, second string
	if err := admin.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES($1) RETURNING id::text`, "multi_owner_"+stamp).Scan(&ownerID); err != nil {
		t.Fatal(err)
	}
	if err := admin.QueryRow(ctx, `INSERT INTO households(name,timezone) VALUES($1,'UTC') RETURNING id::text`, "Second "+stamp).Scan(&second); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, `INSERT INTO household_memberships(user_id,household_id,role) VALUES($1::uuid,$2::uuid,'admin')`, ownerID, second); err != nil {
		t.Fatal(err)
	}
	invitations, err := identity.NewInvitationService(NewInvitationRepository(app, invitationFactory, memberPeopleFactory), time.Now)
	if err != nil {
		t.Fatal(err)
	}
	invitation, err := invitations.CreateInvitation(ctx, ownerID, second, "multi-household-join-"+stamp)
	if err != nil {
		t.Fatalf("create invitation: %v", err)
	}
	if _, err := invitations.AcceptInvitationExistingAccount(ctx, userID, invitation.Token); err != nil {
		t.Fatalf("accept invitation: %v", err)
	}
	roles := map[string]string{}
	rows, err := admin.Query(ctx, `SELECT household_id::text, role FROM household_memberships WHERE user_id=$1::uuid`, userID)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var h, role string
		if err := rows.Scan(&h, &role); err != nil {
			rows.Close()
			t.Fatal(err)
		}
		roles[h] = role
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if len(roles) != 2 || roles[first] != "admin" || roles[second] != "member" {
		t.Fatalf("memberships=%v want admin in %s and member in %s", roles, first, second)
	}
	sessions, err := identity.NewSessionService(repo, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	if err := sessions.SetDefaultHousehold(ctx, userID, second); err != nil {
		t.Fatalf("switch default: %v", err)
	}
	var def string
	if err := admin.QueryRow(ctx, `SELECT default_household_id::text FROM user_accounts WHERE id=$1::uuid`, userID).Scan(&def); err != nil {
		t.Fatal(err)
	}
	if def != second {
		t.Fatalf("default household=%s want joined household %s", def, second)
	}
}

// A registration whose session cannot be written leaves no account behind: the
// user row, credential and onboarding obligation roll back with the session
// insert, and the same login can register again afterwards. The failure is
// injected with a BEFORE INSERT trigger on user_sessions that raises only for
// logins with this test's prefix, so no other test is affected. The trigger is
// dropped in cleanup even when the test fails part way.
func TestRegistrationPostgresFailedSessionWriteLeavesNoAccount(t *testing.T) {
	ctx, admin, app := registrationEnv(t)
	repo := registrationRepo(app)
	login := "reg_session_fail_" + time.Now().Format("150405.000000")
	service, err := registrationService(repo)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = admin.Exec(ctx, `CREATE OR REPLACE FUNCTION tendo_reg_test_reject_session() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM user_accounts WHERE id = NEW.user_id AND login LIKE 'reg_session_fail_%') THEN
    RAISE EXCEPTION 'injected session failure';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tendo_reg_test_reject_session BEFORE INSERT ON user_sessions FOR EACH ROW EXECUTE FUNCTION tendo_reg_test_reject_session()`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_, _ = admin.Exec(cleanupCtx, `DROP TRIGGER IF EXISTS tendo_reg_test_reject_session ON user_sessions`)
		_, _ = admin.Exec(cleanupCtx, `DROP FUNCTION IF EXISTS tendo_reg_test_reject_session()`)
	})
	if _, err = service.Register(ctx, identity.RegistrationInput{Login: login, Password: "correct horse battery"}); err == nil {
		t.Fatal("expected the injected session write to fail")
	}
	var accounts, credentials int
	if err = admin.QueryRow(ctx, `SELECT count(*) FROM user_accounts WHERE login=$1`, login).Scan(&accounts); err != nil {
		t.Fatal(err)
	}
	if err = admin.QueryRow(ctx, `SELECT count(*) FROM local_credentials WHERE user_id IN (SELECT id FROM user_accounts WHERE login=$1)`, login).Scan(&credentials); err != nil {
		t.Fatal(err)
	}
	if accounts != 0 || credentials != 0 {
		t.Fatalf("failed registration left accounts=%d credentials=%d", accounts, credentials)
	}
	// The login is free again: the failed attempt committed nothing.
	if _, err = admin.Exec(ctx, `DROP TRIGGER tendo_reg_test_reject_session ON user_sessions`); err != nil {
		t.Fatal(err)
	}
	if id := registerLogin(t, ctx, repo, login); id == "" {
		t.Fatal("login was not reusable after the failed registration")
	}
}

// A successful registration commits a session that the production lookup
// accepts, and it reports the pending onboarding state.
func TestRegistrationPostgresSuccessYieldsUsableSession(t *testing.T) {
	ctx, _, app := registrationEnv(t)
	repo := registrationRepo(app)
	service, err := registrationService(repo)
	if err != nil {
		t.Fatal(err)
	}
	login := "reg_usable_" + time.Now().Format("150405.000000")
	session, err := service.Register(ctx, identity.RegistrationInput{Login: login, Password: "correct horse battery"})
	if err != nil {
		t.Fatalf("register: %v", err)
	}
	sessions, err := identity.NewSessionService(repo, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	info, err := sessions.Lookup(ctx, session.Token)
	if err != nil {
		t.Fatalf("committed session did not resolve: %v", err)
	}
	if info.Principal.UserID != session.Principal.UserID || info.Principal.Login != login || !info.Principal.OnboardingRequired {
		t.Fatalf("lookup principal=%+v", info.Principal)
	}
	if info.SignInMethod != identity.SignInPassword {
		t.Fatalf("sign-in method=%q", info.SignInMethod)
	}
}

// Two completions of the same pending account create exactly one household. The
// first completion holds the account lock at a known point, so the second is
// forced to wait behind it; it must then observe the cleared flag and create
// nothing. Only the first creates a household, and the outcome is deterministic.
func TestRegistrationPostgresConcurrentCompletionCreatesOneHousehold(t *testing.T) {
	ctx, admin, app := registrationEnv(t)
	repo := registrationRepo(app)
	userID := registerLogin(t, ctx, repo, "reg_concurrent_"+time.Now().Format("150405.000000"))
	service, err := registrationService(repo)
	if err != nil {
		t.Fatal(err)
	}
	locked := make(chan struct{})
	release := make(chan struct{})
	firstDone := make(chan error, 1)
	go func() {
		firstDone <- repo.WithOnboardingTransaction(ctx, userID, func(tx identity.OnboardingTransaction, households identity.OwnerHouseholdService) error {
			login, pending, lockErr := tx.LockPendingOnboarding(ctx, userID)
			if lockErr != nil {
				return lockErr
			}
			if !pending {
				return identity.ErrOnboardingComplete
			}
			created, createErr := households.CreateOwnerHousehold(ctx, household.Bootstrap{Name: "First", Timezone: "Europe/Prague"}, userID)
			if createErr != nil {
				return createErr
			}
			if createErr = tx.EnsureMemberPerson(ctx, created, userID, login); createErr != nil {
				return createErr
			}
			if createErr = tx.SetDefaultHousehold(ctx, userID, created); createErr != nil {
				return createErr
			}
			// Hold the lock and the uncommitted household at this point until the
			// second completion has started and is blocked behind the lock.
			close(locked)
			<-release
			return tx.ClearOnboardingPending(ctx, userID)
		})
	}()
	<-locked
	secondDone := make(chan error, 1)
	go func() {
		_, err := service.CompleteOnboarding(ctx, userID, household.Bootstrap{Name: "Second", Timezone: "Europe/Prague"})
		secondDone <- err
	}()
	// Release the first completion only once the second is blocked on a lock.
	// Without this wait the test could pass without ever racing the two.
	deadline := time.Now().Add(5 * time.Second)
	for {
		var waiting int
		if err := app.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND pid<>pg_backend_pid()`).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
		if waiting > 0 {
			break
		}
		if time.Now().After(deadline) {
			close(release)
			if err := <-firstDone; err != nil {
				t.Logf("first completion: %v", err)
			}
			t.Fatal("second completion never waited behind the account lock")
		}
		time.Sleep(10 * time.Millisecond)
	}
	close(release)
	if err := <-firstDone; err != nil {
		t.Fatalf("first completion: %v", err)
	}
	if err := <-secondDone; !errors.Is(err, identity.ErrOnboardingComplete) {
		t.Fatalf("second completion err=%v want ErrOnboardingComplete", err)
	}
	if got := countHouseholdsOwnedBy(t, ctx, admin, userID); got != 1 {
		t.Fatalf("admin memberships=%d want exactly one household", got)
	}
}
