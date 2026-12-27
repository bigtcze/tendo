package identity

import (
	"context"
	"errors"
	"testing"
	"time"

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
	// sessionsWritten counts accounts created together with their first session.
	sessionsWritten int
	lastSession     NewSession
}

func (f *fakeRegistrationRepo) CreateRegisteredAccount(_ context.Context, login, _ string, session NewSession) (string, error) {
	f.created++
	if f.createErr != nil {
		return "", f.createErr
	}
	f.sessionsWritten++
	f.lastSession = session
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
	sessions, err := NewSessionService(&fakeSessionRepo{}, time.Now)
	if err != nil {
		panic(err)
	}
	s := NewRegistrationService(repo, sessions, enabled, func(context.Context) (bool, error) { return setupDone, nil })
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

// A successful registration returns the session the account was committed with:
// the digest written to the repository is the digest of the returned token, so
// the cookie can be looked up. There is no second sign-in step to fail.
func TestRegistrationReturnsSessionCommittedWithAccount(t *testing.T) {
	repo := &fakeRegistrationRepo{}
	s := registrationService(repo, true, true)
	session, err := s.Register(context.Background(), RegistrationInput{Login: "anna", Password: "long enough password"})
	if err != nil {
		t.Fatalf("register: %v", err)
	}
	if repo.sessionsWritten != 1 {
		t.Fatalf("sessions written with account=%d want 1", repo.sessionsWritten)
	}
	if session.Token == "" || session.Principal.UserID != "u-anna" || !session.Principal.OnboardingRequired {
		t.Fatalf("session=%+v", session)
	}
	if session.SignInMethod != SignInPassword {
		t.Fatalf("sign-in method=%q want password", session.SignInMethod)
	}
	if string(repo.lastSession.TokenHash) != string(s.sessions.tokenDigest(session.Token)) {
		t.Fatal("committed session digest does not match the returned token")
	}
	if repo.lastSession.Method != SignInPassword || !repo.lastSession.ExpiresAt.Equal(session.ExpiresAt) {
		t.Fatalf("committed session=%+v", repo.lastSession)
	}
}

// A failure while the account is written leaves no session behind and returns
// no token, so a cookie can never point at a session that was not committed.
func TestRegistrationFailureReturnsNoSession(t *testing.T) {
	repo := &fakeRegistrationRepo{createErr: errors.New("write failed")}
	s := registrationService(repo, true, true)
	session, err := s.Register(context.Background(), RegistrationInput{Login: "anna", Password: "long enough password"})
	if err == nil {
		t.Fatal("expected the write failure")
	}
	if session.Token != "" || repo.sessionsWritten != 0 {
		t.Fatalf("failed registration returned token=%q sessions=%d", session.Token, repo.sessionsWritten)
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
