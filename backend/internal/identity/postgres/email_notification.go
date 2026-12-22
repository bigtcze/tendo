package postgres

import (
	"context"
	"errors"
	"time"

	"github.com/bigtcze/tendo/backend/internal/identity"
	identitydb "github.com/bigtcze/tendo/backend/internal/identity/postgres/dbgen"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

// EmailNotificationStore is the Postgres adapter of the notification settings
// port (#841). It uses the same database budget as the sibling OIDC and
// invitation stores (identity.OIDCOperationBudget).
//
// A read is one statement, so the state it returns is one snapshot. A write
// opens a transaction that locks the live account row first; every statement
// after that lock runs under the bounded context the callback receives, so a
// stuck statement is cut off by the same budget as the lock.
type EmailNotificationStore struct {
	pool   *pgxpool.Pool
	issuer string
}

// NewEmailNotificationStore binds the store to the configured OIDC issuer. Only
// an address proven by that issuer can serve as a sign-in destination; an empty
// issuer matches nothing.
func NewEmailNotificationStore(pool *pgxpool.Pool, issuer string) *EmailNotificationStore {
	return &EmailNotificationStore{pool: pool, issuer: issuer}
}

// LoadEmailNotifications reads the account's whole notification state in one
// statement. A missing or deleted account is identity.ErrUnauthenticated.
func (s *EmailNotificationStore) LoadEmailNotifications(ctx context.Context, userID string) (identity.EmailNotificationSnapshot, error) {
	ctx, cancel := context.WithTimeout(ctx, identity.OIDCOperationBudget)
	defer cancel()
	user, err := uuidForNotification(userID)
	if err != nil {
		return identity.EmailNotificationSnapshot{}, identity.ErrUnauthenticated
	}
	row, err := identitydb.New(s.pool).ReadNotificationSnapshot(ctx, identitydb.ReadNotificationSnapshotParams{ID: user, Issuer: s.issuer})
	if err != nil {
		return identity.EmailNotificationSnapshot{}, notificationAccountError(err)
	}
	return snapshotFromDB(row), nil
}

// WithEmailNotificationTransaction runs work inside one transaction that locks
// the live account row FOR NO KEY UPDATE before any notification row is touched.
// work receives the bounded context, and the write view uses it for every
// statement. A missing or deleted account is identity.ErrUnauthenticated.
func (s *EmailNotificationStore) WithEmailNotificationTransaction(ctx context.Context, userID string, work func(context.Context, identity.EmailNotificationTransaction) error) error {
	ctx, cancel := context.WithTimeout(ctx, identity.OIDCOperationBudget)
	defer cancel()
	user, err := uuidForNotification(userID)
	if err != nil {
		return identity.ErrUnauthenticated
	}
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return err
	}
	defer rollbackOIDCTx(tx)
	q := identitydb.New(tx)
	if _, err := q.LockLiveAccount(ctx, user); err != nil {
		return notificationAccountError(err)
	}
	if err := work(ctx, &emailNotificationTx{q: q, issuer: s.issuer}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// emailNotificationTx is the write view. It is only built inside the locked
// transaction in WithEmailNotificationTransaction.
type emailNotificationTx struct {
	q      *identitydb.Queries
	issuer string
}

func (t *emailNotificationTx) Snapshot(ctx context.Context, userID string) (identity.EmailNotificationSnapshot, error) {
	user, err := uuidForNotification(userID)
	if err != nil {
		return identity.EmailNotificationSnapshot{}, identity.ErrUnauthenticated
	}
	row, err := t.q.ReadNotificationSnapshot(ctx, identitydb.ReadNotificationSnapshotParams{ID: user, Issuer: t.issuer})
	if err != nil {
		return identity.EmailNotificationSnapshot{}, notificationAccountError(err)
	}
	return snapshotFromDB(row), nil
}

func (t *emailNotificationTx) SaveRow(ctx context.Context, userID string, row identity.EmailNotificationRow) error {
	user, err := uuidForNotification(userID)
	if err != nil {
		return identity.ErrUnauthenticated
	}
	params := identitydb.UpsertNotificationSettingsParams{
		UserID:          user,
		Enabled:         row.Enabled,
		AdvanceReminder: row.AdvanceReminder,
		Language:        row.Language,
		Version:         row.Version,
		UpdatedAt:       timestamptz(row.UpdatedAt),
	}
	if row.Address != "" {
		params.Address = pgtype.Text{String: row.Address, Valid: true}
		params.AddressVerifiedAt = timestamptz(row.AddressVerifiedAt)
	}
	return t.q.UpsertNotificationSettings(ctx, params)
}

func (t *emailNotificationTx) LockChallenge(ctx context.Context, userID string) (identity.EmailNotificationChallenge, bool, error) {
	user, err := uuidForNotification(userID)
	if err != nil {
		return identity.EmailNotificationChallenge{}, false, identity.ErrUnauthenticated
	}
	row, err := t.q.LockNotificationVerification(ctx, user)
	if errors.Is(err, pgx.ErrNoRows) {
		return identity.EmailNotificationChallenge{}, false, nil
	}
	if err != nil {
		return identity.EmailNotificationChallenge{}, false, err
	}
	return identity.EmailNotificationChallenge{
		Address: row.Address, CodeHash: row.CodeHash, CreatedAt: row.CreatedAt.Time,
		ExpiresAt: row.ExpiresAt.Time, Attempts: int(row.Attempts),
	}, true, nil
}

func (t *emailNotificationTx) SaveChallenge(ctx context.Context, userID string, challenge identity.EmailNotificationChallenge) error {
	user, err := uuidForNotification(userID)
	if err != nil {
		return identity.ErrUnauthenticated
	}
	return t.q.UpsertNotificationVerification(ctx, identitydb.UpsertNotificationVerificationParams{
		UserID:    user,
		Address:   challenge.Address,
		CodeHash:  challenge.CodeHash,
		CreatedAt: timestamptz(challenge.CreatedAt),
		ExpiresAt: timestamptz(challenge.ExpiresAt),
	})
}

func (t *emailNotificationTx) IncrementAttempts(ctx context.Context, userID string) error {
	user, err := uuidForNotification(userID)
	if err != nil {
		return identity.ErrUnauthenticated
	}
	return t.q.IncrementNotificationVerificationAttempts(ctx, user)
}

func (t *emailNotificationTx) DeleteChallenge(ctx context.Context, userID string) error {
	user, err := uuidForNotification(userID)
	if err != nil {
		return identity.ErrUnauthenticated
	}
	return t.q.DeleteNotificationVerification(ctx, user)
}

func (t *emailNotificationTx) DeleteChallengeIfCurrent(ctx context.Context, userID, address string, codeHash []byte) error {
	user, err := uuidForNotification(userID)
	if err != nil {
		return identity.ErrUnauthenticated
	}
	_, err = t.q.DeleteNotificationVerificationExact(ctx, identitydb.DeleteNotificationVerificationExactParams{
		UserID: user, Address: address, CodeHash: codeHash,
	})
	return err
}

func (t *emailNotificationTx) DeleteExpiredChallenges(ctx context.Context, now time.Time, exceptUserID string, limit int) error {
	except, err := uuidForNotification(exceptUserID)
	if err != nil {
		return identity.ErrUnauthenticated
	}
	_, err = t.q.DeleteExpiredNotificationVerifications(ctx, identitydb.DeleteExpiredNotificationVerificationsParams{
		ExpiresAt: timestamptz(now), UserID: except, Limit: int32(limit),
	})
	return err
}

// DeleteEmailNotificationRows removes both notification tables' rows of one
// account. The account erasure path calls it inside its own transaction.
func DeleteEmailNotificationRows(ctx context.Context, q *identitydb.Queries, user pgtype.UUID) error {
	if err := q.DeleteAccountNotificationVerifications(ctx, user); err != nil {
		return err
	}
	return q.DeleteAccountNotificationSettings(ctx, user)
}

// snapshotFromDB converts the one-statement read. A NULL version means no
// settings row, so the defaults apply upstream. An empty sign-in string means no
// sign-in destination.
func snapshotFromDB(row identitydb.ReadNotificationSnapshotRow) identity.EmailNotificationSnapshot {
	snap := identity.EmailNotificationSnapshot{SignIn: row.SignInEmail}
	if row.Version.Valid {
		snap.HasRow = true
		snap.Row = identity.EmailNotificationRow{
			EmailNotificationPreferences: identity.EmailNotificationPreferences{
				Enabled: row.Enabled.Bool, AdvanceReminder: row.AdvanceReminder.Bool, Language: row.Language.String,
			},
			Version: row.Version.Int64,
		}
		if row.Address.Valid {
			snap.Row.Address = row.Address.String
		}
		if row.AddressVerifiedAt.Valid {
			snap.Row.AddressVerifiedAt = row.AddressVerifiedAt.Time
		}
	}
	if row.PendingAddress.Valid {
		snap.Pending = &identity.EmailNotificationChallenge{
			Address:   row.PendingAddress.String,
			ExpiresAt: row.PendingExpiresAt.Time,
			Attempts:  int(row.PendingAttempts.Int32),
		}
	}
	return snap
}

func uuidForNotification(value string) (pgtype.UUID, error) {
	var u pgtype.UUID
	if err := u.Scan(value); err != nil {
		return u, err
	}
	return u, nil
}

// notificationAccountError maps a missing live account to ErrUnauthenticated and
// lets any other database error through unchanged.
func notificationAccountError(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return identity.ErrUnauthenticated
	}
	return err
}
