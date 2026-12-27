package identity

import (
	"context"
	"errors"
	"time"

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/bigtcze/tendo/backend/internal/platform/security"
)

// ErrRegistrationDisabled refuses self-registration while TENDO_REGISTRATION_ENABLED
// is not true, or while first-run setup is still required. It maps to the same
// 404 as an unknown route so a closed installation reveals nothing.
var ErrRegistrationDisabled = errors.New("registration disabled")

// ErrOnboardingRequired refuses an existing-account invitation join while the
// account still has to create its first household. It maps to 403
// onboarding_required.
var ErrOnboardingRequired = errors.New("onboarding required")

// ErrOnboardingComplete means the account has already completed onboarding, so
// the household route has nothing to do. Retries land here and never create a
// second household.
var ErrOnboardingComplete = errors.New("onboarding complete")

const registrationTimeout = 5 * time.Second

// RegistrationInput is a self-registration request. Household details are not
// part of it: onboarding creates the household after the account exists.
type RegistrationInput struct{ Login, Password string }

// RegistrationRepository is the persistence port of public registration. It
// keeps the availability decision, which reads the operator setting and the
// installation state, out of the service so the composition root owns it.
type RegistrationRepository interface {
	// CreateRegisteredAccount writes the account, its credential and the
	// onboarding obligation in one transaction. It returns ErrLoginUnavailable
	// for a taken login.
	CreateRegisteredAccount(ctx context.Context, login, passwordHash string) (string, error)
	// WithOnboardingTransaction runs work in one transaction after locking the
	// account row. The work receives the locked state and a household creator.
	WithOnboardingTransaction(ctx context.Context, userID string, work func(OnboardingTransaction, OwnerHouseholdService) error) error
}

// OnboardingTransaction is the subset of persistence onboarding needs. Its
// steps mirror persistSetupOwner so both provisioning paths stay identical.
type OnboardingTransaction interface {
	// LockPendingOnboarding locks the account and returns its login and whether
	// onboarding is still pending. A deleted account is not found.
	LockPendingOnboarding(context.Context, string) (login string, pending bool, err error)
	EnsureMemberPerson(context.Context, string, string, string) error
	SetDefaultHousehold(context.Context, string, string) error
	ClearOnboardingPending(context.Context, string) error
}

// RegistrationService owns public self-registration and the onboarding that
// follows it. The enabled flag comes from configuration; the service itself
// never grants instance administration.
type RegistrationService struct {
	repository   RegistrationRepository
	enabled      bool
	setupDone    func(context.Context) (bool, error)
	hashPassword func(string) (string, error)
}

// NewRegistrationService builds the service. enabled is the TENDO_REGISTRATION_ENABLED
// value. setupDone reports whether first-run setup has completed, so registration
// is refused before setup.
func NewRegistrationService(repository RegistrationRepository, enabled bool, setupDone func(context.Context) (bool, error)) *RegistrationService {
	return &RegistrationService{repository: repository, enabled: enabled, setupDone: setupDone, hashPassword: security.HashPassword}
}

// SetPasswordHasher lets tests replace the slow password hash.
func (s *RegistrationService) SetPasswordHasher(hasher func(string) (string, error)) {
	if hasher != nil {
		s.hashPassword = hasher
	}
}

// Available reports whether public registration accepts requests right now.
func (s *RegistrationService) Available(ctx context.Context) (bool, error) {
	if !s.enabled {
		return false, nil
	}
	bounded, cancel := context.WithTimeout(ctx, registrationTimeout)
	defer cancel()
	done, err := s.setupDone(bounded)
	if err != nil {
		return false, err
	}
	return done, nil
}

// Register creates an account and returns its id. Availability and input are
// checked before any password work, and the password hash runs outside the
// transaction.
func (s *RegistrationService) Register(ctx context.Context, input RegistrationInput) (string, error) {
	available, err := s.Available(ctx)
	if err != nil {
		return "", err
	}
	if !available {
		return "", ErrRegistrationDisabled
	}
	if err := validateCredentials(input.Login, input.Password); err != nil {
		return "", err
	}
	bounded, cancel := context.WithTimeout(ctx, registrationTimeout)
	defer cancel()
	hash, err := s.hashRegistrationPassword(bounded, input.Password)
	if err != nil {
		return "", err
	}
	userID, err := s.repository.CreateRegisteredAccount(bounded, input.Login, hash)
	if err != nil {
		return "", err
	}
	return userID, nil
}

func (s *RegistrationService) hashRegistrationPassword(ctx context.Context, password string) (string, error) {
	hash, err := s.hashPassword(password)
	if errors.Is(err, ErrPasswordWorkLimit) {
		return "", ErrPasswordWorkLimit
	}
	if err != nil {
		return "", errors.New("password hashing failed")
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	return hash, nil
}

// CompleteOnboarding creates the caller's first household. It validates the
// household input exactly as setup does, then runs one transaction that
// requires the pending flag, so a retry after success returns
// ErrOnboardingComplete and creates nothing.
//
// It works whether or not registration is open: an account registered earlier
// must always be able to finish.
func (s *RegistrationService) CompleteOnboarding(ctx context.Context, userID string, input household.Bootstrap) (string, error) {
	name, err := household.Validate(input.Name, input.Timezone)
	if err != nil {
		var validation *household.ValidationError
		if errors.As(err, &validation) {
			return "", &ValidationError{validation.Field, validation.Code}
		}
		return "", err
	}
	bounded, cancel := context.WithTimeout(ctx, registrationTimeout)
	defer cancel()
	var householdID string
	err = s.repository.WithOnboardingTransaction(bounded, userID, func(tx OnboardingTransaction, households OwnerHouseholdService) error {
		login, pending, lockErr := tx.LockPendingOnboarding(bounded, userID)
		if lockErr != nil {
			return lockErr
		}
		if !pending {
			return ErrOnboardingComplete
		}
		created, createErr := households.CreateOwnerHousehold(bounded, household.Bootstrap{Name: name, Timezone: input.Timezone}, userID)
		if createErr != nil {
			return createErr
		}
		householdID = created
		return completeOnboardingWrites(bounded, tx, login, userID, householdID)
	})
	if err != nil {
		return "", err
	}
	return householdID, nil
}

// completeOnboardingWrites performs the steps after the household row exists:
// canonical member person, default household, and clearing the obligation. The
// order matches persistSetupOwner, minus the instance administrator grant.
func completeOnboardingWrites(ctx context.Context, tx OnboardingTransaction, login, userID, householdID string) error {
	if err := tx.EnsureMemberPerson(ctx, householdID, userID, login); err != nil {
		return err
	}
	if err := tx.SetDefaultHousehold(ctx, userID, householdID); err != nil {
		return err
	}
	return tx.ClearOnboardingPending(ctx, userID)
}
