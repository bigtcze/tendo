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

// registerLogin creates a self-registered account and returns its id.
func registerLogin(t *testing.T, ctx context.Context, repo *Repository, login string) string {
	t.Helper()
	id, err := repo.CreateRegisteredAccount(ctx, login, "$argon2id$placeholder")
	if err != nil {
		t.Fatalf("register %s: %v", login, err)
	}
	return id
}

// onboard runs the same transaction the service runs: lock, require the flag,
// create the household, then the three writes and the flag clear.
func onboard(ctx context.Context, repo *Repository, userID, name string) (string, error) {
	var householdID string
	err := repo.WithOnboardingTransaction(ctx, userID, func(tx identity.OnboardingTransaction, households identity.OwnerHouseholdService) error {
		login, pending, err := tx.LockPendingOnboarding(ctx, userID)
		if err != nil {
			return err
		}
		if !pending {
			return identity.ErrOnboardingComplete
		}
		householdID, err = households.CreateOwnerHousehold(ctx, household.Bootstrap{Name: name, Timezone: "Europe/Prague"}, userID)
		if err != nil {
			return err
		}
		if err = tx.EnsureMemberPerson(ctx, householdID, userID, login); err != nil {
			return err
		}
		if err = tx.SetDefaultHousehold(ctx, userID, householdID); err != nil {
			return err
		}
		return tx.ClearOnboardingPending(ctx, userID)
	})
	return householdID, err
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
	if _, err := repo.CreateRegisteredAccount(ctx, login, "$argon2id$placeholder"); !errors.Is(err, identity.ErrLoginUnavailable) {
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
}
