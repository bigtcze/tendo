package postgres

import (
	"context"
	"errors"
	"time"

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/bigtcze/tendo/backend/internal/identity"
	identitydb "github.com/bigtcze/tendo/backend/internal/identity/postgres/dbgen"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
)

var _ identity.SessionRepository = (*Repository)(nil)
var _ household.LoginLookup = (*Repository)(nil)
var _ household.SignInMethodsLookup = (*Repository)(nil)

func timestamptz(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }

func (r *Repository) LoginsByUserIDs(ctx context.Context, ids []string) (map[string]string, error) {
	uuids := make([]pgtype.UUID, 0, len(ids))
	for _, id := range ids {
		var u pgtype.UUID
		if e := u.Scan(id); e != nil {
			return nil, e
		}
		uuids = append(uuids, u)
	}
	rows, e := identitydb.New(r.pool).MemberLogins(ctx, uuids)
	if e != nil {
		return nil, e
	}
	out := make(map[string]string, len(rows))
	for _, row := range rows {
		out[row.UserID] = row.Login
	}
	return out, nil
}

// PhotoRevisionsByUserIDs returns the stored photo revision of each listed
// account for the configured issuer. An account without a photo is absent.
func (r *Repository) PhotoRevisionsByUserIDs(ctx context.Context, issuer string, ids []string) (map[string]string, error) {
	uuids := make([]pgtype.UUID, 0, len(ids))
	for _, id := range ids {
		var u pgtype.UUID
		if e := u.Scan(id); e != nil {
			return nil, e
		}
		uuids = append(uuids, u)
	}
	rows, e := identitydb.New(r.pool).PhotoRevisionsByUserIDs(ctx, identitydb.PhotoRevisionsByUserIDsParams{Issuer: issuer, Column2: uuids})
	if e != nil {
		return nil, e
	}
	out := make(map[string]string, len(rows))
	for _, row := range rows {
		if row.Revision.Valid {
			out[row.UserID] = row.Revision.String
		}
	}
	return out, nil
}

func (r *Repository) SignInMethodsByUserIDs(ctx context.Context, ids []string) (map[string]household.SignInMethods, error) {
	uuids := make([]pgtype.UUID, 0, len(ids))
	for _, id := range ids {
		var u pgtype.UUID
		if e := u.Scan(id); e != nil {
			return nil, e
		}
		uuids = append(uuids, u)
	}
	rows, e := identitydb.New(r.pool).SignInMethodsByUserIDs(ctx, uuids)
	if e != nil {
		return nil, e
	}
	out := make(map[string]household.SignInMethods, len(rows))
	for _, row := range rows {
		out[row.UserID] = household.SignInMethods{Password: row.Password, OIDC: row.Oidc}
	}
	return out, nil
}

func (r *Repository) FindLogin(ctx context.Context, login string) (identity.LoginRecord, error) {
	row, err := identitydb.New(r.pool).FindLogin(ctx, login)
	if errors.Is(err, pgx.ErrNoRows) {
		return identity.LoginRecord{}, identity.ErrNotFound
	}
	if err != nil {
		return identity.LoginRecord{}, err
	}
	return identity.LoginRecord{Principal: identity.Principal{UserID: row.UserID, Login: row.Login, DefaultHouseholdID: row.DefaultHouseholdID, InstanceAdmin: row.InstanceAdmin, OnboardingRequired: row.OnboardingRequired}, PasswordHash: row.PasswordHash, CredentialVersion: row.CredentialVersion}, nil
}

func (r *Repository) PruneExpired(ctx context.Context, userID string, now time.Time) error {
	var id pgtype.UUID
	if err := id.Scan(userID); err != nil {
		return err
	}
	return identitydb.New(r.pool).DeleteExpiredSessions(ctx, identitydb.DeleteExpiredSessionsParams{UserID: id, ExpiresAt: timestamptz(now)})
}

func (r *Repository) CreateVerifiedSession(ctx context.Context, s identity.VerifiedSession) (string, error) {
	method, err := signInMethodParam(s.Session.Method)
	if err != nil {
		return "", err
	}
	var user pgtype.UUID
	if err := user.Scan(s.Session.UserID); err != nil {
		return "", err
	}
	if r.beforeSessionInsert != nil {
		r.beforeSessionInsert()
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
	// The credential row stays share-locked until the session is committed, so
	// a concurrent password change either waits for this commit (and then
	// deletes the session) or makes the revalidation below fail.
	locked, err := queries.LockCredentialForLogin(ctx, user)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", identity.ErrInvalidCredentials
	}
	if err != nil {
		return "", err
	}
	if locked.PasswordHash != s.PasswordHash || locked.CredentialVersion != s.CredentialVersion {
		return "", identity.ErrInvalidCredentials
	}
	id, err := queries.CreateSession(ctx, identitydb.CreateSessionParams{UserID: user, TokenHash: s.Session.TokenHash, CreatedAt: timestamptz(s.Session.CreatedAt), ExpiresAt: timestamptz(s.Session.ExpiresAt), SignInMethod: method})
	if err != nil {
		return "", err
	}
	if r.beforeSessionCommit != nil {
		r.beforeSessionCommit()
	}
	if err = tx.Commit(ctx); err != nil {
		return "", err
	}
	return id, nil
}

func (r *Repository) FindActive(ctx context.Context, tokenHash []byte, now time.Time) (identity.SessionInfo, error) {
	row, err := identitydb.New(r.pool).FindActiveSession(ctx, identitydb.FindActiveSessionParams{TokenHash: tokenHash, ExpiresAt: timestamptz(now)})
	if errors.Is(err, pgx.ErrNoRows) {
		return identity.SessionInfo{}, identity.ErrNotFound
	}
	if err != nil {
		return identity.SessionInfo{}, err
	}
	return identity.SessionInfo{ID: row.ID, ExpiresAt: row.ExpiresAt.Time.UTC(), SignInMethod: identity.SignInMethod(row.SignInMethod), Principal: identity.Principal{UserID: row.UserID, Login: row.Login, DefaultHouseholdID: row.DefaultHouseholdID, InstanceAdmin: row.InstanceAdmin, OnboardingRequired: row.OnboardingRequired}}, nil
}

// RecordAccountActivity stamps last_activity_at for one live account (ADR 0030).
// Both credential paths share recordAccountActivity, so one test covers the SQL.
func (r *Repository) RecordAccountActivity(ctx context.Context, userID string, now time.Time) error {
	return recordAccountActivity(ctx, r.pool, userID, now)
}

// recordAccountActivity runs the one throttled statement for an account. A
// malformed ID matches no account and is refused before the database is asked.
func recordAccountActivity(ctx context.Context, db identitydb.DBTX, userID string, now time.Time) error {
	var user pgtype.UUID
	if err := user.Scan(userID); err != nil {
		return identity.ErrUnauthenticated
	}
	return identitydb.New(db).RecordAccountActivity(ctx, identitydb.RecordAccountActivityParams{UserID: user, Now: timestamptz(now)})
}

func (r *Repository) DeleteByTokenHash(ctx context.Context, tokenHash []byte) error {
	return identitydb.New(r.pool).DeleteSession(ctx, tokenHash)
}

// SetDefaultHousehold selects an existing membership as the account-wide default.
// The value is validated by the composite foreign key
// user_default_membership_fk, which is DEFERRABLE INITIALLY DEFERRED; the
// transaction forces it to IMMEDIATE so a non-member household fails this
// statement deterministically instead of at commit. A zero-row update means the
// account row is gone.
func (r *Repository) SetDefaultHousehold(ctx context.Context, userID, householdID string) error {
	var user, house pgtype.UUID
	if err := user.Scan(userID); err != nil {
		return identity.ErrUnauthenticated
	}
	if err := house.Scan(householdID); err != nil {
		return identity.ErrInvalidReference
	}
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return err
	}
	defer func() {
		rollbackCtx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_ = tx.Rollback(rollbackCtx)
	}()
	if _, err := tx.Exec(ctx, `SET CONSTRAINTS user_default_membership_fk IMMEDIATE`); err != nil {
		return err
	}
	rows, err := identitydb.New(tx).SetAccountDefaultHousehold(ctx, identitydb.SetAccountDefaultHouseholdParams{ID: user, DefaultHouseholdID: house})
	if err != nil {
		return defaultHouseholdError(err)
	}
	if rows == 0 {
		return identity.ErrUnauthenticated
	}
	if err := tx.Commit(ctx); err != nil {
		return defaultHouseholdError(err)
	}
	return nil
}

// defaultHouseholdError maps the deferred composite membership foreign key to
// the uniform invalid-reference sentinel. Every other error stays
// infrastructure.
func defaultHouseholdError(err error) error {
	var pgError *pgconn.PgError
	if errors.As(err, &pgError) && pgError.Code == "23503" && pgError.ConstraintName == "user_default_membership_fk" {
		return identity.ErrInvalidReference
	}
	return err
}
