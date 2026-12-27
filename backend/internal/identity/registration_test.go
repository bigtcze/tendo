package identity

import (
	"context"
	"errors"
	"testing"

	"github.com/bigtcze/tendo/backend/internal/household"
)

type fakeRegistrationRepo struct {
	created     int
	createErr   error
	onboardRuns int
	pending     bool
	login       string
	// households counts households created by onboarding transactions.
	households int
}

func (f *fakeRegistrationRepo) CreateRegisteredAccount(_ context.Context, login, _ string) (string, error) {
	f.created++
	if f.createErr != nil {
		return "", f.createErr
	}
	return "u-" + login, nil
}

type fakeOnboardingTx struct {
	repo *fakeRegistrationRepo
}

func (t fakeOnboardingTx) LockPendingOnboarding(context.Context, string) (string, bool, error) {
	return t.repo.login, t.repo.pending, nil
}
func (t fakeOnboardingTx) EnsureMemberPerson(context.Context, string, string, string) error {
	return nil
}
func (t fakeOnboardingTx) SetDefaultHousehold(context.Context, string, string) error { return nil }
func (t fakeOnboardingTx) ClearOnboardingPending(context.Context, string) error {
	t.repo.pending = false
	return nil
}

type fakeHouseholds struct{ created int }

func (h *fakeHouseholds) CreateOwnerHousehold(context.Context, household.Bootstrap, string) (string, error) {
	h.created++
	return "h-1", nil
}

func (f *fakeRegistrationRepo) WithOnboardingTransaction(ctx context.Context, _ string, work func(OnboardingTransaction, OwnerHouseholdService) error) error {
	f.onboardRuns++
	households := &fakeHouseholds{}
	err := work(fakeOnboardingTx{repo: f}, households)
	f.households += households.created
	return err
}

func registrationService(repo *fakeRegistrationRepo, enabled bool, setupDone bool) *RegistrationService {
	s := NewRegistrationService(repo, enabled, func(context.Context) (bool, error) { return setupDone, nil })
	s.SetPasswordHasher(func(string) (string, error) { return "hash", nil })
	return s
}

func TestRegistrationRefusedWhenDisabledBeforeAnyWork(t *testing.T) {
	repo := &fakeRegistrationRepo{}
	s := registrationService(repo, false, true)
	if _, err := s.Register(context.Background(), RegistrationInput{Login: "anna", Password: "long enough password"}); !errors.Is(err, ErrRegistrationDisabled) {
		t.Fatalf("err=%v want ErrRegistrationDisabled", err)
	}
	if repo.created != 0 {
		t.Fatal("disabled registration wrote an account")
	}
}

func TestRegistrationRefusedBeforeFirstRunSetup(t *testing.T) {
	repo := &fakeRegistrationRepo{}
	s := registrationService(repo, true, false)
	if _, err := s.Register(context.Background(), RegistrationInput{Login: "anna", Password: "long enough password"}); !errors.Is(err, ErrRegistrationDisabled) {
		t.Fatalf("err=%v want ErrRegistrationDisabled before setup", err)
	}
	if repo.created != 0 {
		t.Fatal("registration before setup wrote an account")
	}
}

func TestRegistrationAvailableOnlyWhenEnabledAndSetupDone(t *testing.T) {
	for _, tc := range []struct {
		enabled, setup, want bool
	}{
		{false, false, false}, {false, true, false}, {true, false, false}, {true, true, true},
	} {
		s := registrationService(&fakeRegistrationRepo{}, tc.enabled, tc.setup)
		got, err := s.Available(context.Background())
		if err != nil || got != tc.want {
			t.Fatalf("enabled=%v setup=%v: got %v,%v want %v", tc.enabled, tc.setup, got, err, tc.want)
		}
	}
}

func TestRegistrationRejectsInvalidCredentialsWithoutWriting(t *testing.T) {
	repo := &fakeRegistrationRepo{}
	s := registrationService(repo, true, true)
	_, err := s.Register(context.Background(), RegistrationInput{Login: "A", Password: "short"})
	var validation *ValidationError
	if !errors.As(err, &validation) {
		t.Fatalf("err=%v want validation error", err)
	}
	if repo.created != 0 {
		t.Fatal("invalid credentials wrote an account")
	}
}

func TestRegistrationLoginTakenMapsToUnavailable(t *testing.T) {
	repo := &fakeRegistrationRepo{createErr: ErrLoginUnavailable}
	s := registrationService(repo, true, true)
	if _, err := s.Register(context.Background(), RegistrationInput{Login: "anna", Password: "long enough password"}); !errors.Is(err, ErrLoginUnavailable) {
		t.Fatalf("err=%v want ErrLoginUnavailable", err)
	}
}

func TestOnboardingCreatesHouseholdOnceThenRefusesRetry(t *testing.T) {
	repo := &fakeRegistrationRepo{pending: true, login: "anna"}
	s := registrationService(repo, false, true)
	input := household.Bootstrap{Name: "  Veselí  ", Timezone: "Europe/Prague"}

	if _, err := s.CompleteOnboarding(context.Background(), "u-anna", input); err != nil {
		t.Fatalf("first completion: %v", err)
	}
	if repo.households != 1 {
		t.Fatalf("households after first completion=%d want 1", repo.households)
	}
	// The flag is now cleared. The retry must be refused by the pending gate
	// and must not create a second household.
	_, err := s.CompleteOnboarding(context.Background(), "u-anna", input)
	if !errors.Is(err, ErrOnboardingComplete) {
		t.Fatalf("retry err=%v want ErrOnboardingComplete", err)
	}
	if repo.households != 1 {
		t.Fatalf("retry created households: total=%d want 1", repo.households)
	}
}

func TestOnboardingWorksWhenRegistrationClosed(t *testing.T) {
	repo := &fakeRegistrationRepo{pending: true, login: "anna"}
	s := registrationService(repo, false, true)
	if _, err := s.CompleteOnboarding(context.Background(), "u-anna", household.Bootstrap{Name: "Home", Timezone: "UTC"}); err != nil {
		t.Fatalf("closed registration must not block onboarding: %v", err)
	}
}

func TestOnboardingValidatesHouseholdBeforeTransaction(t *testing.T) {
	repo := &fakeRegistrationRepo{pending: true, login: "anna"}
	s := registrationService(repo, true, true)
	_, err := s.CompleteOnboarding(context.Background(), "u-anna", household.Bootstrap{Name: "   ", Timezone: "Europe/Prague"})
	var validation *ValidationError
	if !errors.As(err, &validation) {
		t.Fatalf("err=%v want validation error", err)
	}
	if repo.onboardRuns != 0 {
		t.Fatal("invalid household opened a transaction")
	}
}
