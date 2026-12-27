package postgres

import (
	"context"
	"errors"
	"time"

	householddb "github.com/bigtcze/tendo/backend/internal/household/postgres/dbgen"
	"github.com/bigtcze/tendo/backend/internal/identity"
	identitydb "github.com/bigtcze/tendo/backend/internal/identity/postgres/dbgen"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
)

var _ identity.RegistrationRepository = (*Repository)(nil)

// CreateRegisteredAccount writes the account, its credential, the onboarding
// obligation and the first session in one transaction. The session takes effect
// only with the commit, so the account never exists without a session and a
// failure leaves nothing behind. The session row is inserted with the same
// columns as a password login's session, but without its credential-version
// check: the account was created in this transaction, so no earlier credential
// can have changed. A taken login maps to ErrLoginUnavailable so the
// registration response matches invitation acceptance.
func (r *Repository) CreateRegisteredAccount(ctx context.Context, login, passwordHash string, session identity.NewSession) (string, error) {
	method, err := signInMethodParam(session.Method)
	if err != nil {
		return "", err
	}
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return "", err
	}
	defer func() {
		rollbackCtx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_ = tx.Rollback(rollbackCtx)
	}()
	queries := identitydb.New(tx)
	userID, err := queries.CreateRegisteredUser(ctx, login)
	if err != nil {
		return "", registrationLoginError(err)
	}
	var id pgtype.UUID
	if err := id.Scan(userID); err != nil {
		return "", err
	}
	if err := queries.CreateLocalCredential(ctx, identitydb.CreateLocalCredentialParams{UserID: id, PasswordHash: passwordHash}); err != nil {
		return "", err
	}
	if _, err := queries.CreateSession(ctx, identitydb.CreateSessionParams{UserID: id, TokenHash: session.TokenHash, CreatedAt: timestamptz(session.CreatedAt), ExpiresAt: timestamptz(session.ExpiresAt), SignInMethod: method}); err != nil {
		return "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return "", err
	}
	return userID, nil
}

// registrationLoginError maps the unique login violation to the shared
// login_unavailable outcome. Other errors stay infrastructure failures.
func registrationLoginError(err error) error {
	var postgresError *pgconn.PgError
	if errors.As(err, &postgresError) && postgresError.Code == "23505" && postgresError.ConstraintName == "user_accounts_login_key" {
		return identity.ErrLoginUnavailable
	}
	return err
}

// WithOnboardingTransaction runs the first-household work in one transaction.
// The account row is locked first, so two concurrent completions serialize and
// the second one observes the cleared flag.
func (r *Repository) WithOnboardingTransaction(ctx context.Context, userID string, work func(identity.OnboardingTransaction, identity.OwnerHouseholdService) error) error {
	if r.factory == nil || r.memberPersonFactory == nil {
		return errors.New("onboarding transaction unavailable")
	}
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return errors.New("onboarding transaction failed")
	}
	defer func() {
		rollbackCtx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_ = tx.Rollback(rollbackCtx)
	}()
	provisioner := r.memberPersonFactory(tx)
	onboarding := &onboardingTransaction{queries: identitydb.New(tx), memberPersons: provisioner}
	households := r.factory(householddb.New(tx))
	if err = work(onboarding, households); err != nil {
		return err
	}
	if err = tx.Commit(ctx); err != nil {
		return errors.New("onboarding persistence failed")
	}
	return nil
}

type onboardingTransaction struct {
	queries       *identitydb.Queries
	memberPersons identity.MemberPersonProvisioner
}

func (t *onboardingTransaction) LockPendingOnboarding(ctx context.Context, userID string) (string, bool, error) {
	var id pgtype.UUID
	if err := id.Scan(userID); err != nil {
		return "", false, identity.ErrUnauthenticated
	}
	row, err := t.queries.LockPendingOnboarding(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, identity.ErrUnauthenticated
	}
	if err != nil {
		return "", false, err
	}
	return row.Login, row.RegistrationOnboardingPending, nil
}

func (t *onboardingTransaction) EnsureMemberPerson(ctx context.Context, householdID, userID, name string) error {
	return t.memberPersons.EnsureMemberPerson(ctx, householdID, userID, name)
}

func (t *onboardingTransaction) SetDefaultHousehold(ctx context.Context, userID, householdID string) error {
	var user, household pgtype.UUID
	if err := user.Scan(userID); err != nil {
		return err
	}
	if err := household.Scan(householdID); err != nil {
		return err
	}
	return t.queries.SetDefaultHousehold(ctx, identitydb.SetDefaultHouseholdParams{ID: user, DefaultHouseholdID: household})
}

// ClearOnboardingPending clears the obligation. Zero rows means another request
// already completed onboarding, which the caller reports as onboarding_complete.
func (t *onboardingTransaction) ClearOnboardingPending(ctx context.Context, userID string) error {
	var id pgtype.UUID
	if err := id.Scan(userID); err != nil {
		return err
	}
	rows, err := t.queries.ClearOnboardingPending(ctx, id)
	if err != nil {
		return err
	}
	if rows == 0 {
		return identity.ErrOnboardingComplete
	}
	return nil
}
