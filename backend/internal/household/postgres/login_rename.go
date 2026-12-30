package postgres

import (
	"context"
	"errors"
	"time"

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/bigtcze/tendo/backend/internal/household/postgres/dbgen"
	"github.com/jackc/pgx/v5"
)

// LoginRenameRepository owns the instance-administrator login rename transaction
// (ADR 0028). It runs in READ COMMITTED, like account deletion, and hands the
// identity-owned renamer the same transaction, so the account lock, the login
// update and the audit row commit or roll back together.
type LoginRenameRepository struct {
	pool    accountPool
	account func(dbgen.DBTX) household.AccountLoginRenamer
}

func NewLoginRenameRepository(pool accountPool, account func(dbgen.DBTX) household.AccountLoginRenamer) *LoginRenameRepository {
	return &LoginRenameRepository{pool: pool, account: account}
}

func (r *LoginRenameRepository) WithLoginRenameTransaction(ctx context.Context, work func(household.LoginRenameTransaction, household.AccountLoginRenamer) error) error {
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return err
	}
	defer func() {
		rollbackCtx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_ = tx.Rollback(rollbackCtx)
	}()
	q := dbgen.New(tx)
	if err = work(&loginRenameTx{q: q}, r.account(tx)); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// loginRenameTx re-checks the instance-admin grant under the installation lock,
// the same gate every instance-admin write uses (ADR 0020), before any account
// is read. A rename does not change the administrator set, so the shared lock
// is enough: it serializes with a future grant revoke, not with other commands.
type loginRenameTx struct {
	q *dbgen.Queries
}

func (t *loginRenameTx) RequireInstanceAdmin(ctx context.Context, actorID string) error {
	actor, err := scanUUID(actorID)
	if err != nil {
		return household.ErrInstanceAdminRequired
	}
	setupRequired, err := t.q.LockInstallationForInstanceAdmin(ctx)
	if errors.Is(err, pgx.ErrNoRows) {
		return household.ErrInstanceAdminRequired
	}
	if err != nil {
		return err
	}
	if setupRequired {
		return household.ErrInstanceAdminRequired
	}
	granted, err := t.q.IsInstanceAdmin(ctx, actor)
	if err != nil {
		return err
	}
	if !granted {
		return household.ErrInstanceAdminRequired
	}
	return nil
}
