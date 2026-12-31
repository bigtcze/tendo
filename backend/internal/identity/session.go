package identity

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/bigtcze/tendo/backend/internal/platform/ids"
	"github.com/bigtcze/tendo/backend/internal/platform/security"
)

var (
	ErrInvalidCredentials = errors.New("invalid credentials")
	ErrUnauthenticated    = errors.New("unauthenticated")
	// ErrInvalidReference means a referenced resource is malformed, unknown, or
	// outside the caller's membership. It maps to the uniform invalid_reference
	// validation response.
	ErrInvalidReference = errors.New("invalid reference")
	// ErrNotFound is returned by a SessionRepository when no matching row exists.
	// Every other repository error is an infrastructure failure.
	ErrNotFound = errors.New("not found")
	// ErrInvalidSignInMethod refuses a session insert whose kind was not set.
	// It is a programming fault guard: a zero value must never be stored, so an
	// unclassified session cannot exist and every read sees a real kind.
	ErrInvalidSignInMethod = errors.New("invalid sign-in method")
)

// SignInMethod records how a session was established. The kind is authoritative
// for flows that depend on the credential the browser actually proved: a local
// password change is allowed only from SignInPassword (SECURITY "Sessions").
// SignInLegacy marks a session that predates the column and is therefore
// unknown; new code never writes it.
type SignInMethod string

const (
	SignInPassword SignInMethod = "password"
	SignInOIDC     SignInMethod = "oidc"
	SignInLegacy   SignInMethod = "legacy"
)

// Valid reports whether m is one of the values the database accepts.
func (m SignInMethod) Valid() bool {
	switch m {
	case SignInPassword, SignInOIDC, SignInLegacy:
		return true
	}
	return false
}

// SessionLifetime is the fixed absolute lifetime of a session. It is also the
// cookie Max-Age; there is no sliding renewal.
const SessionLifetime = 30 * 24 * time.Hour

const (
	DummyPassword    = "tendo fixed dummy password"
	maxPasswordBytes = 512
	repositoryBudget = 5 * time.Second
	// activityBudget bounds the throttled activity write on its own, so a slow
	// write can never hold a request that already authenticated.
	activityBudget = time.Second
)

// Principal identifies the authenticated user. DefaultHouseholdID is a UI
// convenience only and may be empty; it is never an authorization grant.
// Household access must always be validated against memberships.
//
// InstanceAdmin reports whether the account currently holds the
// installation-wide administrator capability. It is resolved from
// instance_admins on every request and is never cached in the session row. In
// responses it is a UI hint only; backend authorization must inspect this field
// instead of re-implementing the grant lookup.
//
// OnboardingRequired reports that the account was self-registered and has not
// yet created its first household. It is read from the account on every request.
// While it is set the account may only read and end its session, and complete
// onboarding; every other API surface refuses it (see RequireSession).
type Principal struct {
	UserID, Login, DefaultHouseholdID string
	InstanceAdmin                     bool
	OnboardingRequired                bool
}

// Session is the result of a successful login. Token is the only copy of the
// secret and is carried to the client in the cookie.
type Session struct {
	Token        string
	ID           string
	Principal    Principal
	ExpiresAt    time.Time
	SignInMethod SignInMethod
}

// SessionInfo describes an active stored session.
type SessionInfo struct {
	ID           string
	Principal    Principal
	ExpiresAt    time.Time
	SignInMethod SignInMethod
}

type LoginRecord struct {
	Principal    Principal
	PasswordHash string
	// CredentialVersion is the stored version of PasswordHash at the time of
	// the read. Login revalidates both under a share lock before inserting the
	// session, so a password reset cannot be outrun by an in-flight sign-in.
	CredentialVersion int64
}

type NewSession struct {
	UserID string
	// Method is mandatory: a session without a recorded kind would be usable by
	// flows that must only accept a specific one. See SignInMethod.
	Method               SignInMethod
	TokenHash            []byte
	CreatedAt, ExpiresAt time.Time
}

// VerifiedSession is a session insert bound to the exact credential state that
// produced the password verification.
type VerifiedSession struct {
	Session           NewSession
	PasswordHash      string
	CredentialVersion int64
}

// SessionRepository is the single persistence port of the session service.
// Lookups that find nothing return ErrNotFound; any other error is treated as
// an infrastructure failure. CreateVerifiedSession returns ErrInvalidCredentials
// when the stored credential no longer matches the verified one.
type SessionRepository interface {
	FindLogin(ctx context.Context, login string) (LoginRecord, error)
	PruneExpired(ctx context.Context, userID string, now time.Time) error
	CreateVerifiedSession(ctx context.Context, s VerifiedSession) (string, error)
	FindActive(ctx context.Context, tokenHash []byte, now time.Time) (SessionInfo, error)
	DeleteByTokenHash(ctx context.Context, tokenHash []byte) error
	// SetDefaultHousehold selects a household the user already belongs to. It
	// returns ErrInvalidReference for a malformed, unknown, or non-member
	// household and ErrUnauthenticated when the user row no longer exists.
	SetDefaultHousehold(ctx context.Context, userID, householdID string) error
	// RecordAccountActivity stamps the account's last authenticated activity,
	// throttled and skipped when the row is busy (ADR 0030). It does not wait on
	// a row lock.
	RecordAccountActivity(ctx context.Context, userID string, now time.Time) error
}

type SessionService struct {
	repository     SessionRepository
	clock          func() time.Time
	dummyHash      string
	verifyPassword func(string, string) (bool, error)
	// algorithm digests the stored session token (TENDO_TOKEN_DIGEST).
	algorithm security.TokenDigest
}

// NewSessionService builds the service. A nil clock means time.Now.
func NewSessionService(repository SessionRepository, clock func() time.Time) (*SessionService, error) {
	if repository == nil {
		return nil, errors.New("session repository is required")
	}
	if clock == nil {
		clock = time.Now
	}
	dummy, err := sharedDummyHash()
	if err != nil {
		return nil, err
	}
	return &SessionService{repository: repository, clock: clock, dummyHash: dummy, verifyPassword: security.VerifyPassword}, nil
}

// sharedDummyHash is the one process-wide hash of DummyPassword. Session and OIDC
// services both use it to equalize timing for unknown accounts. It is derived on
// first use, and a failed derivation is cached like a successful one.
var sharedDummyHash = sync.OnceValues(func() (string, error) {
	return security.HashPassword(DummyPassword)
})

func (s *SessionService) SetPasswordVerifier(verifier func(string, string) (bool, error)) {
	if verifier != nil {
		s.verifyPassword = verifier
	}
}

// now is UTC truncated to whole seconds so the value persisted at login and
// the value later read back and serialized are identical.
func (s *SessionService) now() time.Time { return s.clock().UTC().Truncate(time.Second) }

// SetTokenDigest selects the algorithm that digests session tokens at rest.
// The zero value is SHA-256. Every service that digests a credential must be
// given the same value, or a token issued by one cannot be found by another.
func (s *SessionService) SetTokenDigest(algorithm security.TokenDigest) { s.algorithm = algorithm }

func (s *SessionService) tokenDigest(token string) []byte {
	return s.algorithm.Sum([]byte(token))
}

// VerifyCurrentPassword verifies a known local credential without performing login or creating a session.
func (s *SessionService) VerifyCurrentPassword(hash, password string) error {
	if !validPasswordInput(password) {
		return ErrInvalidCredentials
	}
	valid, err := s.verifyPassword(hash, password)
	return credentialOutcome(valid, err)
}

// credentialOutcome maps a stored-hash verification. A corrupt stored hash
// stays externally indistinguishable from a mismatch (ErrInvalidCredentials)
// but also matches security.ErrInvalidPasswordHash so adapters can surface
// the integrity fault operationally.
func credentialOutcome(valid bool, err error) error {
	switch {
	case errors.Is(err, ErrPasswordWorkLimit):
		return ErrPasswordWorkLimit
	case errors.Is(err, security.ErrInvalidPasswordHash):
		return fmt.Errorf("%w: %w", ErrInvalidCredentials, security.ErrInvalidPasswordHash)
	case err != nil || !valid:
		return ErrInvalidCredentials
	}
	return nil
}

// Login verifies the password without holding any lock (Argon2 is slow), then
// re-reads the credential under a share lock in one transaction with the
// session insert. A password reset that lands in between makes the revalidation
// fail exactly like a wrong password instead of leaving a session that outlives
// the reset.
func (s *SessionService) Login(ctx context.Context, login, password string) (Session, error) {
	if !utf8.ValidString(login) || !loginPattern.MatchString(login) || !utf8.ValidString(password) || len(password) == 0 || len(password) > maxPasswordBytes {
		return Session{}, ErrInvalidCredentials
	}
	ctx, cancel := context.WithTimeout(ctx, repositoryBudget)
	defer cancel()
	record, err := s.repository.FindLogin(ctx, login)
	if errors.Is(err, ErrNotFound) {
		_, verifyErr := s.verifyPassword(s.dummyHash, password)
		if errors.Is(verifyErr, ErrPasswordWorkLimit) {
			return Session{}, ErrPasswordWorkLimit
		}
		return Session{}, ErrInvalidCredentials
	}
	if err != nil {
		return Session{}, errors.New("session persistence failed")
	}
	if err := credentialOutcome(s.verifyPassword(record.PasswordHash, password)); err != nil {
		return Session{}, err
	}
	token, session, err := s.newPasswordSession(record.Principal.UserID)
	if err != nil {
		return Session{}, err
	}
	if err := s.repository.PruneExpired(ctx, record.Principal.UserID, session.CreatedAt); err != nil {
		return Session{}, errors.New("session persistence failed")
	}
	id, err := s.repository.CreateVerifiedSession(ctx, VerifiedSession{
		Session:           session,
		PasswordHash:      record.PasswordHash,
		CredentialVersion: record.CredentialVersion,
	})
	if errors.Is(err, ErrInvalidCredentials) {
		return Session{}, ErrInvalidCredentials
	}
	if err != nil {
		return Session{}, errors.New("session persistence failed")
	}
	return Session{Token: token, ID: id, Principal: record.Principal, ExpiresAt: session.ExpiresAt, SignInMethod: SignInPassword}, nil
}

// newPasswordSession mints a local-password session for userID: a fresh random
// token, its digest under the configured algorithm, and the standard lifetime.
// Login and public registration both create their session through it, so the
// token and digest rules exist once. The caller persists the returned row.
func (s *SessionService) newPasswordSession(userID string) (string, NewSession, error) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", NewSession{}, errors.New("session token generation failed")
	}
	token := base64.RawURLEncoding.EncodeToString(raw[:])
	now := s.now()
	return token, NewSession{UserID: userID, Method: SignInPassword, TokenHash: s.tokenDigest(token), CreatedAt: now, ExpiresAt: now.Add(SessionLifetime)}, nil
}

// Lookup returns the active session for a cookie token. It returns
// ErrUnauthenticated only when the token is malformed, unknown, or expired;
// repository failures are returned as other errors.
func (s *SessionService) Lookup(ctx context.Context, token string) (SessionInfo, error) {
	if !validToken(token) {
		return SessionInfo{}, ErrUnauthenticated
	}
	ctx, cancel := context.WithTimeout(ctx, repositoryBudget)
	defer cancel()
	info, err := s.repository.FindActive(ctx, s.tokenDigest(token), s.now())
	if errors.Is(err, ErrNotFound) {
		return SessionInfo{}, ErrUnauthenticated
	}
	if err != nil {
		return SessionInfo{}, errors.New("session persistence failed")
	}
	return info, nil
}

// Authenticate is Lookup reduced to the principal.
func (s *SessionService) Authenticate(ctx context.Context, token string) (Principal, error) {
	info, err := s.Lookup(ctx, token)
	return info.Principal, err
}

// SetDefaultHousehold records the caller's account-wide default household. The
// value is a navigation hint, never an authorization grant: only an existing
// membership in the referenced household is accepted, and every protected
// operation re-authorizes against memberships. The last write wins; there is no
// precondition or If-Match.
func (s *SessionService) SetDefaultHousehold(ctx context.Context, userID, householdID string) error {
	if !ids.IsCanonicalUUID(userID) {
		return ErrUnauthenticated
	}
	if !ids.IsCanonicalUUID(householdID) {
		return ErrInvalidReference
	}
	ctx, cancel := context.WithTimeout(ctx, repositoryBudget)
	defer cancel()
	switch err := s.repository.SetDefaultHousehold(ctx, userID, householdID); {
	case errors.Is(err, ErrUnauthenticated):
		return ErrUnauthenticated
	case errors.Is(err, ErrInvalidReference):
		return ErrInvalidReference
	case err != nil:
		return errors.New("session persistence failed")
	}
	return nil
}

// RecordActivity stamps the caller's last authenticated activity (ADR 0030). The
// HTTP layer calls it only after a successful authentication; Lookup stays
// read-only. A failure is returned for the caller to record, never to refuse.
func (s *SessionService) RecordActivity(ctx context.Context, userID string) error {
	return recordAccountActivity(ctx, s.repository.RecordAccountActivity, userID, s.now)
}

// recordAccountActivity is the one guard and budget both credential seams use:
// a malformed account ID is refused before any write, and the write gets its
// own short budget so it can never hold a request that already authenticated.
func recordAccountActivity(ctx context.Context, record func(context.Context, string, time.Time) error, userID string, now func() time.Time) error {
	if !ids.IsCanonicalUUID(userID) {
		return ErrUnauthenticated
	}
	ctx, cancel := context.WithTimeout(ctx, activityBudget)
	defer cancel()
	if err := record(ctx, userID, now()); err != nil {
		// The cause stays in the repository; the seam reports one fixed message.
		return errors.New("session persistence failed")
	}
	return nil
}

// Logout deletes the session; it is idempotent and ignores malformed tokens.
func (s *SessionService) Logout(ctx context.Context, token string) error {
	if !validToken(token) {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, repositoryBudget)
	defer cancel()
	if err := s.repository.DeleteByTokenHash(ctx, s.tokenDigest(token)); err != nil {
		return errors.New("session persistence failed")
	}
	return nil
}

func validToken(t string) bool {
	_, ok := decodeToken(t)
	return ok
}

func decodeToken(t string) ([]byte, bool) {
	if len(t) != 43 {
		return nil, false
	}
	b, err := base64.RawURLEncoding.DecodeString(t)
	if err != nil || len(b) != 32 || base64.RawURLEncoding.EncodeToString(b) != t {
		return nil, false
	}
	return b, true
}
