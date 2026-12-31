package identity

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/security"
)

type fakeSessionRepo struct {
	activityCalls int
	activityUser  string
	activityAt    time.Time
	activityErr   error
	// activityBudgeted records whether the activity write got a deadline no
	// more than activityBudget away, so the one-second bound is observable.
	activityBudgeted bool
	logins           map[string]LoginRecord
	sessions         map[string]SessionInfo // keyed by string(digest)
	created          []NewSession
	pruned           []string
	prunedAt         []time.Time
	findCalls        int
	deleteCall       int
	writes           int
	findErr          error
	defaultCalls     int
	defaultUser      string
	defaultHouse     string
	defaultErr       error
	// defaultDeadline records whether SetDefaultHousehold received a bounded
	// context, so the service budget is observable.
	defaultDeadline bool
}

func newFakeSessionRepo() *fakeSessionRepo {
	return &fakeSessionRepo{logins: map[string]LoginRecord{}, sessions: map[string]SessionInfo{}}
}

func (f *fakeSessionRepo) FindLogin(_ context.Context, login string) (LoginRecord, error) {
	r, ok := f.logins[login]
	if !ok {
		return LoginRecord{}, ErrNotFound
	}
	return r, nil
}
func (f *fakeSessionRepo) PruneExpired(_ context.Context, userID string, now time.Time) error {
	f.writes++
	f.pruned = append(f.pruned, userID)
	f.prunedAt = append(f.prunedAt, now)
	return nil
}
func (f *fakeSessionRepo) CreateVerifiedSession(_ context.Context, v VerifiedSession) (string, error) {
	matched := false
	for _, record := range f.logins {
		if record.Principal.UserID == v.Session.UserID && record.PasswordHash == v.PasswordHash && record.CredentialVersion == v.CredentialVersion {
			matched = true
			break
		}
	}
	if !matched {
		return "", ErrInvalidCredentials
	}
	f.created = append(f.created, v.Session)
	f.writes++
	id := "session-id"
	f.sessions[string(v.Session.TokenHash)] = SessionInfo{ID: id, ExpiresAt: v.Session.ExpiresAt, Principal: Principal{UserID: v.Session.UserID, Login: "owner_1", DefaultHouseholdID: "house-1"}}
	return id, nil
}
func (f *fakeSessionRepo) FindActive(_ context.Context, hash []byte, now time.Time) (SessionInfo, error) {
	f.findCalls++
	if f.findErr != nil {
		return SessionInfo{}, f.findErr
	}
	s, ok := f.sessions[string(hash)]
	if !ok || !s.ExpiresAt.After(now) {
		return SessionInfo{}, ErrNotFound
	}
	return s, nil
}

// RecordAccountActivity records the last stamp it was asked for and returns the
// configured error, so the service guard and error mapping are observable.
func (f *fakeSessionRepo) RecordAccountActivity(ctx context.Context, userID string, now time.Time) error {
	f.activityCalls++
	f.activityUser, f.activityAt = userID, now
	if deadline, ok := ctx.Deadline(); ok {
		f.activityBudgeted = time.Until(deadline) <= activityBudget
	}
	return f.activityErr
}
func (f *fakeSessionRepo) DeleteByTokenHash(_ context.Context, hash []byte) error {
	f.deleteCall++
	delete(f.sessions, string(hash))
	return nil
}

func (f *fakeSessionRepo) SetDefaultHousehold(ctx context.Context, userID, householdID string) error {
	f.defaultCalls++
	f.defaultUser, f.defaultHouse = userID, householdID
	_, f.defaultDeadline = ctx.Deadline()
	return f.defaultErr
}

const testPassword = "correct horse battery"

func newSessionFixture(t *testing.T) (*SessionService, *fakeSessionRepo, *time.Time) {
	t.Helper()
	hash, err := security.HashPassword(testPassword)
	if err != nil {
		t.Fatal(err)
	}
	repo := newFakeSessionRepo()
	repo.logins["owner_1"] = LoginRecord{Principal: Principal{UserID: "user-1", Login: "owner_1", DefaultHouseholdID: "house-1"}, PasswordHash: hash}
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	service, err := NewSessionService(repo, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	return service, repo, &now
}

func TestLoginStoresOnlyDigestAndExpiresInThirtyDays(t *testing.T) {
	service, repo, now := newSessionFixture(t)
	session, err := service.Login(context.Background(), "owner_1", testPassword)
	if err != nil {
		t.Fatal(err)
	}
	if len(session.Token) != 43 {
		t.Fatalf("token length %d", len(session.Token))
	}
	if len(repo.created) != 1 {
		t.Fatalf("created %d sessions", len(repo.created))
	}
	stored := repo.created[0]
	sum := sha256.Sum256([]byte(session.Token))
	if !bytes.Equal(stored.TokenHash, sum[:]) || bytes.Equal(stored.TokenHash, []byte(session.Token)) {
		t.Fatal("stored value is not the SHA-256 digest of the token")
	}
	if !stored.ExpiresAt.Equal(now.Add(30*24*time.Hour)) || !session.ExpiresAt.Equal(stored.ExpiresAt) || !stored.CreatedAt.Equal(*now) {
		t.Fatalf("created=%v expires=%v", stored.CreatedAt, stored.ExpiresAt)
	}
	if len(repo.pruned) != 1 || repo.pruned[0] != "user-1" || !repo.prunedAt[0].Equal(*now) {
		t.Fatalf("prune calls=%v", repo.pruned)
	}
	if session.Principal.DefaultHouseholdID != "house-1" || session.ID != "session-id" {
		t.Fatalf("session=%+v", session)
	}
	other, err := service.Login(context.Background(), "owner_1", testPassword)
	if err != nil || other.Token == session.Token {
		t.Fatalf("tokens must be unique: err=%v", err)
	}
}

func TestLoginFailuresAreIndistinguishableAndCreateNothing(t *testing.T) {
	service, repo, _ := newSessionFixture(t)
	for name, c := range map[string][2]string{
		"unknown login":  {"nobody_1", testPassword},
		"wrong password": {"owner_1", "another wrong password"},
		"bad login":      {"BAD LOGIN", testPassword},
		"short password": {"owner_1", "short"},
		"huge password":  {"owner_1", strings.Repeat("a", 513)},
		"invalid utf8":   {"owner_1", "\xff\xfe invalid utf8 pass"},
	} {
		_, err := service.Login(context.Background(), c[0], c[1])
		if err != ErrInvalidCredentials {
			t.Errorf("%s: err=%v, want ErrInvalidCredentials", name, err)
		}
	}
	if len(repo.created) != 0 || len(repo.pruned) != 0 {
		t.Fatalf("failed logins touched sessions: %d created %d pruned", len(repo.created), len(repo.pruned))
	}
}

// The 512 password limit is in UTF-8 bytes, as the API documents, not code points.
func TestLoginPasswordLimitCountsUTF8Bytes(t *testing.T) {
	service, _, _ := newSessionFixture(t)
	var verified []string
	service.SetPasswordVerifier(func(_, password string) (bool, error) {
		verified = append(verified, password)
		return true, nil
	})
	atLimit := strings.Repeat("😀", 128)         // 128 code points, 512 bytes
	overLimit := strings.Repeat("😀", 128) + "a" // 129 code points, 513 bytes
	if _, err := service.Login(context.Background(), "owner_1", atLimit); err != nil {
		t.Fatalf("512-byte password rejected: %v", err)
	}
	if _, err := service.Login(context.Background(), "owner_1", overLimit); err != ErrInvalidCredentials {
		t.Fatalf("513-byte password: err=%v, want ErrInvalidCredentials", err)
	}
	if len(verified) != 1 || verified[0] != atLimit {
		t.Fatalf("over-limit password reached hashing: %d verifications", len(verified))
	}
}

func TestLoginDistinguishesCorruptPasswordHashFromMismatch(t *testing.T) {
	service, repo, _ := newSessionFixture(t)
	record := repo.logins["owner_1"]
	record.PasswordHash = "corrupt-hash-secret"
	repo.logins["owner_1"] = record

	_, err := service.Login(context.Background(), "owner_1", testPassword)
	if !errors.Is(err, security.ErrInvalidPasswordHash) || !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("corrupt hash error=%v, want ErrInvalidCredentials wrapping ErrInvalidPasswordHash", err)
	}

	record.PasswordHash, _ = security.HashPassword(testPassword)
	repo.logins["owner_1"] = record
	_, err = service.Login(context.Background(), "owner_1", "incorrect password")
	if err != ErrInvalidCredentials || errors.Is(err, security.ErrInvalidPasswordHash) {
		t.Fatalf("mismatch error=%v, want only ErrInvalidCredentials", err)
	}
}

func TestLoginPropagatesRepositoryFailureWithoutCredentialError(t *testing.T) {
	service, repo, _ := newSessionFixture(t)
	delete(repo.logins, "owner_1")
	failing := &failingLoginRepo{fakeSessionRepo: repo}
	service.repository = failing
	_, err := service.Login(context.Background(), "owner_1", testPassword)
	if err == nil || errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("err=%v, want infrastructure error", err)
	}
}

type failingLoginRepo struct{ *fakeSessionRepo }

func (f *failingLoginRepo) FindLogin(context.Context, string) (LoginRecord, error) {
	return LoginRecord{}, errors.New("db down")
}

// SetDefaultHousehold is validated in the service: malformed identifiers never
// reach persistence, repository sentinels pass through, and any other failure
// stays opaque. The repository call is bounded by the service budget.
func TestSetDefaultHouseholdValidatesBeforeRepositoryAndKeepsFailuresOpaque(t *testing.T) {
	const userID = "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b60"
	const householdID = "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b61"
	infrastructure := errors.New("dial tcp 10.9.8.7:5432: connection refused")
	for _, tc := range []struct {
		name      string
		user      string
		household string
		repoErr   error
		want      error
		calls     int
	}{
		{"empty user", "", householdID, nil, ErrUnauthenticated, 0},
		{"malformed user", "user-1", householdID, nil, ErrUnauthenticated, 0},
		{"empty household", userID, "", nil, ErrInvalidReference, 0},
		{"malformed household", userID, "house-1", nil, ErrInvalidReference, 0},
		{"invalid reference sentinel", userID, householdID, ErrInvalidReference, ErrInvalidReference, 1},
		{"vanished user sentinel", userID, householdID, ErrUnauthenticated, ErrUnauthenticated, 1},
		{"infrastructure failure", userID, householdID, infrastructure, nil, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			service, repo, _ := newSessionFixture(t)
			repo.defaultErr = tc.repoErr
			err := service.SetDefaultHousehold(context.Background(), tc.user, tc.household)
			if repo.defaultCalls != tc.calls {
				t.Fatalf("repository calls=%d want %d", repo.defaultCalls, tc.calls)
			}
			if tc.calls > 0 {
				if repo.defaultUser != tc.user || repo.defaultHouse != tc.household {
					t.Fatalf("repository saw user=%q household=%q", repo.defaultUser, repo.defaultHouse)
				}
				if !repo.defaultDeadline {
					t.Fatal("repository call had no deadline")
				}
			}
			if tc.want != nil {
				if err != tc.want {
					t.Fatalf("err=%v want %v", err, tc.want)
				}
				return
			}
			if err == nil {
				t.Fatal("infrastructure failure was not reported")
			}
			if errors.Is(err, ErrUnauthenticated) || errors.Is(err, ErrInvalidReference) {
				t.Fatalf("infrastructure failure leaked a sentinel: %v", err)
			}
			if strings.Contains(err.Error(), "10.9.8.7") || strings.Contains(err.Error(), "5432") {
				t.Fatalf("infrastructure failure leaked its cause: %v", err)
			}
		})
	}
}

func TestAuthenticateAndLogout(t *testing.T) {
	service, repo, now := newSessionFixture(t)
	session, err := service.Login(context.Background(), "owner_1", testPassword)
	if err != nil {
		t.Fatal(err)
	}
	principal, err := service.Authenticate(context.Background(), session.Token)
	if err != nil || principal.UserID != "user-1" || principal.DefaultHouseholdID != "house-1" || principal.Login != "owner_1" {
		t.Fatalf("principal=%+v err=%v", principal, err)
	}
	repo.findCalls = 0
	for _, bad := range []string{"", "short", strings.Repeat("a", 42), strings.Repeat("a", 44), strings.Repeat("!", 43), strings.Repeat("a", 42) + "=", strings.Repeat("+", 43), strings.Repeat("a", 43)} {
		if _, err := service.Authenticate(context.Background(), bad); err != ErrUnauthenticated {
			t.Errorf("token %q: err=%v", bad, err)
		}
	}
	// 43 'a' characters decode to 32 bytes only with non-zero trailing bits rejected by strict decoding.
	if repo.findCalls != 0 {
		t.Fatalf("malformed tokens reached the repository %d times", repo.findCalls)
	}
	unknown := strings.Repeat("A", 42) + "Q"
	if _, err := service.Authenticate(context.Background(), unknown); err != ErrUnauthenticated {
		t.Fatalf("unknown token err=%v", err)
	}
	if repo.findCalls != 1 {
		t.Fatalf("well-formed unknown token should query once, got %d", repo.findCalls)
	}
	*now = now.Add(30 * 24 * time.Hour)
	if _, err := service.Authenticate(context.Background(), session.Token); err != ErrUnauthenticated {
		t.Fatalf("session at exact expiry err=%v", err)
	}
	*now = now.Add(-time.Second)
	if _, err := service.Authenticate(context.Background(), session.Token); err != nil {
		t.Fatalf("session one second before expiry err=%v", err)
	}
	if err := service.Logout(context.Background(), session.Token); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Authenticate(context.Background(), session.Token); err != ErrUnauthenticated {
		t.Fatalf("revoked session err=%v", err)
	}
	if err := service.Logout(context.Background(), session.Token); err != nil {
		t.Fatalf("second logout: %v", err)
	}
	deletes := repo.deleteCall
	if err := service.Logout(context.Background(), "malformed"); err != nil || repo.deleteCall != deletes {
		t.Fatalf("malformed logout err=%v deletes=%d->%d", err, deletes, repo.deleteCall)
	}
}

func TestAuthenticateInfrastructureErrorIsNotUnauthenticated(t *testing.T) {
	service, repo, _ := newSessionFixture(t)
	repo.findErr = errors.New("db down")
	_, err := service.Authenticate(context.Background(), strings.Repeat("A", 42)+"Q")
	if err == nil || errors.Is(err, ErrUnauthenticated) {
		t.Fatalf("err=%v", err)
	}
}

func TestSubsecondClockIsTruncatedForPersistenceAndLookup(t *testing.T) {
	service, repo, now := newSessionFixture(t)
	*now = time.Date(2026, 1, 2, 3, 4, 5, 987654321, time.FixedZone("x", 3600))
	session, err := service.Login(context.Background(), "owner_1", testPassword)
	if err != nil {
		t.Fatal(err)
	}
	want := time.Date(2026, 1, 2, 2, 4, 5, 0, time.UTC).Add(SessionLifetime)
	stored := repo.created[0]
	if !session.ExpiresAt.Equal(want) || !stored.ExpiresAt.Equal(want) || stored.CreatedAt.Nanosecond() != 0 {
		t.Fatalf("session=%v stored=%v", session.ExpiresAt, stored)
	}
	info, err := service.Lookup(context.Background(), session.Token)
	if err != nil || !info.ExpiresAt.Equal(session.ExpiresAt) || info.ID != session.ID {
		t.Fatalf("info=%+v err=%v", info, err)
	}
}

func TestLoginAllowsPrincipalWithoutDefaultHousehold(t *testing.T) {
	service, repo, _ := newSessionFixture(t)
	record := repo.logins["owner_1"]
	record.Principal.DefaultHouseholdID = ""
	repo.logins["owner_1"] = record
	session, err := service.Login(context.Background(), "owner_1", testPassword)
	if err != nil || session.Principal.DefaultHouseholdID != "" {
		t.Fatalf("session=%+v err=%v", session, err)
	}
}

func TestVerifyCurrentPasswordClassifiesStoredHash(t *testing.T) {
	service, _, _ := newSessionFixture(t)
	hash, err := security.HashPassword(testPassword)
	if err != nil {
		t.Fatal(err)
	}
	if err := service.VerifyCurrentPassword(hash, testPassword); err != nil {
		t.Fatalf("valid password error=%v", err)
	}
	if err := service.VerifyCurrentPassword(hash, "incorrect password"); err != ErrInvalidCredentials {
		t.Fatalf("mismatch error=%v, want exactly ErrInvalidCredentials", err)
	}
	err = service.VerifyCurrentPassword("corrupt-hash-secret", testPassword)
	if !errors.Is(err, ErrInvalidCredentials) || !errors.Is(err, security.ErrInvalidPasswordHash) || strings.Contains(err.Error(), "corrupt-hash-secret") {
		t.Fatalf("corrupt hash error=%v, want invalid credentials wrapping the integrity fault", err)
	}
	service.SetPasswordVerifier(func(string, string) (bool, error) { return false, ErrPasswordWorkLimit })
	if err := service.VerifyCurrentPassword(hash, testPassword); err != ErrPasswordWorkLimit {
		t.Fatalf("work limit error=%v", err)
	}
}

// ADR 0030: the service stamps only a canonical account ID, with the clock's
// instant, and maps a failed write to the fixed message. A malformed ID is
// refused before the repository is asked.
func TestSessionRecordActivityGuardAndErrorMapping(t *testing.T) {
	const user = "0198a2f0-0000-7000-8000-000000000001"
	t.Run("canonical account stamps with the service clock", func(t *testing.T) {
		service, repo, now := newSessionFixture(t)
		if err := service.RecordActivity(context.Background(), user); err != nil {
			t.Fatal(err)
		}
		if repo.activityCalls != 1 || repo.activityUser != user || !repo.activityAt.Equal(*now) {
			t.Fatalf("calls=%d user=%q at=%v; want one stamp for %s at %v", repo.activityCalls, repo.activityUser, repo.activityAt, user, *now)
		}
		// The write is bounded by its own one-second budget, so it can never hold
		// a request that already authenticated (ADR 0030).
		if !repo.activityBudgeted {
			t.Fatal("activity write had no deadline within activityBudget")
		}
	})
	t.Run("malformed account is refused before any write", func(t *testing.T) {
		service, repo, _ := newSessionFixture(t)
		if err := service.RecordActivity(context.Background(), "not-a-uuid"); !errors.Is(err, ErrUnauthenticated) {
			t.Fatalf("err=%v; want ErrUnauthenticated", err)
		}
		if repo.activityCalls != 0 {
			t.Fatalf("malformed account reached the repository %d times", repo.activityCalls)
		}
	})
	t.Run("repository failure maps to the fixed message", func(t *testing.T) {
		service, repo, _ := newSessionFixture(t)
		repo.activityErr = errors.New("connection reset by peer: internal detail")
		err := service.RecordActivity(context.Background(), user)
		if err == nil || err.Error() != "session persistence failed" {
			t.Fatalf("err=%v; want the fixed persistence message without the cause", err)
		}
	})
}
