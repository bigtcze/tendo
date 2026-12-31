package postgres

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/bigtcze/tendo/backend/internal/identity"
	identitydb "github.com/bigtcze/tendo/backend/internal/identity/postgres/dbgen"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
)

// AssignmentEffects implements the identity-owned side of an instance-admin
// household assignment (ADR 0020). It is constructed with the household
// instance-admin transaction, so the account lock and default change commit or
// roll back with the membership insert.
type AssignmentEffects struct{ q *identitydb.Queries }

func NewAssignmentEffects(db identitydb.DBTX) *AssignmentEffects {
	return &AssignmentEffects{q: identitydb.New(db)}
}

// LockAssignableAccount locks the account row exactly like invitation
// acceptance and returns its login. A missing account is household.ErrNotFound.
func (e *AssignmentEffects) LockAssignableAccount(ctx context.Context, userID string) (string, error) {
	var user pgtype.UUID
	if err := user.Scan(userID); err != nil {
		return "", household.ErrNotFound
	}
	login, err := e.q.LockAssignableAccount(ctx, user)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", household.ErrNotFound
	}
	return login, err
}

// LockAssignableAccountByLogin resolves a login exactly as sign-in matches it
// and locks the account row in the same statement (ADR 0029). Unknown, deleted
// and onboarding-pending accounts are household.ErrNotFound.
func (e *AssignmentEffects) LockAssignableAccountByLogin(ctx context.Context, login string) (string, error) {
	id, err := e.q.LockAssignableAccountByLogin(ctx, login)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", household.ErrNotFound
	}
	return id, err
}

// SetDefaultHouseholdIfUnset points an account without a default at the
// household it was just assigned to.
func (e *AssignmentEffects) SetDefaultHouseholdIfUnset(ctx context.Context, userID, householdID string) error {
	var user, house pgtype.UUID
	if user.Scan(userID) != nil || house.Scan(householdID) != nil {
		return household.ErrNotFound
	}
	return e.q.SetDefaultHouseholdIfUnset(ctx, identitydb.SetDefaultHouseholdIfUnsetParams{UserID: user, HouseholdID: house})
}

// AccountRenamer implements the identity-owned side of an instance-administrator
// login rename (ADR 0028). It is constructed with the instance-admin transaction,
// so the account lock, the login update and the audit row commit or roll back
// together.
type AccountRenamer struct {
	q *identitydb.Queries
}

func NewAccountRenamer(db identitydb.DBTX) *AccountRenamer {
	return &AccountRenamer{q: identitydb.New(db)}
}

// LoginFormatValid reports whether login satisfies the login pattern every
// account login obeys (the same rule as registration and the 038 CHECK).
func (r *AccountRenamer) LoginFormatValid(login string) bool {
	return identity.IsLoginCandidate(login)
}

// LockRenameableAccount locks the live account row FOR NO KEY UPDATE and reads
// its login and whether it has a local password. A missing or deleted account is
// household.ErrNotFound.
func (r *AccountRenamer) LockRenameableAccount(ctx context.Context, userID string) (string, bool, error) {
	var user pgtype.UUID
	if err := user.Scan(userID); err != nil {
		return "", false, household.ErrNotFound
	}
	row, err := r.q.LockRenameableAccount(ctx, user)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, household.ErrNotFound
	}
	if err != nil {
		return "", false, err
	}
	return row.Login, !row.HasPassword, nil
}

// RenameLogin replaces the login of a locked, renameable account and appends the
// audit row. A login another live account holds is household.ErrLoginUnavailable:
// the user_accounts_login_key unique index decides races between transactions.
func (r *AccountRenamer) RenameLogin(ctx context.Context, userID, login, actorID string, now time.Time) error {
	var user, actor pgtype.UUID
	if err := user.Scan(userID); err != nil {
		return household.ErrNotFound
	}
	if err := actor.Scan(actorID); err != nil {
		return household.ErrInstanceAdminRequired
	}
	updated, err := r.q.RenameAccountLogin(ctx, identitydb.RenameAccountLoginParams{Login: login, UserID: user})
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return household.ErrLoginUnavailable
	}
	if err != nil {
		return err
	}
	if updated != 1 {
		return household.ErrNotFound
	}
	return r.q.InsertLoginRename(ctx, identitydb.InsertLoginRenameParams{
		UserID: user, ActorUserID: actor, ChangedAt: ts(now.UTC()),
	})
}

// AccountDirectory is the read-only, identity-owned installation account
// directory used by the instance-admin center. It returns IDs and logins only.
type AccountDirectory struct{ q *identitydb.Queries }

func NewAccountDirectory(db identitydb.DBTX) *AccountDirectory {
	return &AccountDirectory{q: identitydb.New(db)}
}

var likeEscaper = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

func (d *AccountDirectory) ListDirectoryAccounts(ctx context.Context, page household.DirectoryPage) ([]household.DirectoryAccount, error) {
	var after pgtype.UUID
	if page.AfterUserID != "" {
		if err := after.Scan(page.AfterUserID); err != nil {
			return nil, &household.ValidationError{Field: "cursor", Code: "invalid_format"}
		}
	}
	rows, err := d.q.ListDirectoryAccounts(ctx, identitydb.ListDirectoryAccountsParams{
		Pattern: likeEscaper.Replace(page.Search), AfterID: after, AfterLogin: page.AfterLogin, RowLimit: int32(page.Limit),
	})
	if err != nil {
		return nil, err
	}
	out := make([]household.DirectoryAccount, 0, len(rows))
	for _, row := range rows {
		account := household.DirectoryAccount{UserID: row.ID, Login: row.Login, LoginRenameable: row.LoginRenameable, InstanceAdmin: row.InstanceAdmin}
		if row.LastActivityAt.Valid {
			at := row.LastActivityAt.Time.UTC()
			account.LastActivityAt = &at
		}
		out = append(out, account)
	}
	return out, nil
}
