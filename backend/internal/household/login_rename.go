package household

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/ids"
)

var (
	// ErrLoginUnavailable means another live account already holds the requested
	// login. Answered as 409 login_unavailable; nothing changes.
	ErrLoginUnavailable = errors.New("login_unavailable")
	// ErrLoginNotRenameable refuses a rename of an account that has a local
	// password. Only SSO-only accounts are renameable (ADR 0028).
	ErrLoginNotRenameable = errors.New("login_not_renameable")
	// ErrLoginChanged means the stored login is neither the requested login nor
	// the caller's currentLogin: another actor changed it since the caller read it.
	ErrLoginChanged = errors.New("login_changed")
)

// LoginRenameResult is the account and the login it stores once a rename is
// answered. A same-login replay answers the stored login. The public fields
// carry no login history.
type LoginRenameResult struct {
	UserID string
	Login  string
}

// AccountLoginRenamer is the identity-owned side of a rename. It locks the
// account row FOR NO KEY UPDATE and reports its login and renameability, then
// writes the new login and the audit row on the same transaction.
type AccountLoginRenamer interface {
	// LoginFormatValid reports whether login satisfies the login pattern.
	LoginFormatValid(login string) bool
	// LockRenameableAccount locks the live account row FOR NO KEY UPDATE and
	// returns its login and whether it has no local password. ErrNotFound when
	// the account is missing or deleted.
	LockRenameableAccount(ctx context.Context, userID string) (login string, renameable bool, err error)
	// RenameLogin writes the new login and the audit row. ErrLoginUnavailable
	// when another live account holds the login.
	RenameLogin(ctx context.Context, userID, login, actorID string, now time.Time) error
}

// RenameAccountLogin renames an existing SSO-only installation account (ADR
// 0028). It runs on the instance-admin transaction, so the grant is re-checked
// under the installation lock before any account is read. It never deletes or
// reinvites the account, and never changes its ID, sign-in bindings, memberships
// or data.
//
// It evaluates, in order: the instance-admin grant (ErrInstanceAdminRequired),
// the userId shape (ValidationError invalid_reference), the login format
// (ValidationError invalid_format on login), the unknown or deleted account
// (ErrNotFound), the stored login against the requested and current logins, the
// renameability (ErrLoginNotRenameable), and the uniqueness of the new login
// (ErrLoginUnavailable). A refusal changes nothing; a same-login replay is a
// successful no-op.
func (s *InstanceAdminCenter) RenameAccountLogin(ctx context.Context, actorID, targetUserID, login, currentLogin string) (LoginRenameResult, error) {
	bounded, cancel := context.WithTimeout(ctx, instanceAdminCenterBudget)
	defer cancel()
	var result LoginRenameResult
	err := s.repository.WithInstanceAdminTransaction(bounded, func(tx InstanceAdminTransaction, effects InstanceAdminEffects) error {
		if err := s.gate(bounded, tx, actorID); err != nil {
			return err
		}
		if !ids.IsCanonicalUUID(targetUserID) {
			return &ValidationError{Field: "userId", Code: "invalid_reference"}
		}
		renamer := effects.Login
		if !renamer.LoginFormatValid(login) {
			return &ValidationError{Field: "login", Code: "invalid_format"}
		}
		target := strings.ToLower(targetUserID)
		stored, renameable, err := renamer.LockRenameableAccount(bounded, target)
		if err != nil {
			return err
		}
		result = LoginRenameResult{UserID: target, Login: stored}
		if stored == login {
			return nil
		}
		if stored != currentLogin {
			return ErrLoginChanged
		}
		if !renameable {
			return ErrLoginNotRenameable
		}
		if err := renamer.RenameLogin(bounded, target, login, actorID, s.clock().UTC()); err != nil {
			return err
		}
		result = LoginRenameResult{UserID: target, Login: login}
		return nil
	})
	if err != nil {
		return LoginRenameResult{}, err
	}
	return result, nil
}
