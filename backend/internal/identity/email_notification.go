package identity

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/security"
)

// This file owns the account's email notification preferences and its verified
// notification address (#841). Reminder scheduling and digest sending are not
// here (#842); this module only decides where a notification may go.
//
// The notification address is never the sign-in address. Nothing in this file
// writes user_accounts or oidc_identities, and no sign-in path reads the tables
// written here.

const (
	emailNotificationVerificationTTL = 15 * time.Minute
	emailNotificationMaxAttempts     = 5
	// emailNotificationSendBudget bounds one delivery. The SMTP sender allows a
	// longer window; the notification path gives up first so the request ends.
	emailNotificationSendBudget = 10 * time.Second
	// emailNotificationCleanupBudget bounds the cleanup after a failed delivery.
	// That cleanup runs on a context detached from the request, so a client that
	// disconnects still leaves no undelivered challenge behind, and it has its own
	// bound so it cannot run forever.
	emailNotificationCleanupBudget = 5 * time.Second
	// emailNotificationCleanupBatch bounds the expired-challenge sweep that runs
	// inside a verification start.
	emailNotificationCleanupBatch = 50
	emailNotificationDefaultLang  = "en"
	emailNotificationDefaultVer   = 1
)

var (
	// ErrEmailNotificationInvalidAddress reports an address that is not one plain
	// email address the mail transport will accept. The response is a 422 field
	// error, not a delivery error.
	ErrEmailNotificationInvalidAddress = errors.New("invalid notification address")
	// ErrEmailNotificationInvalidLanguage reports a language outside en and cs.
	ErrEmailNotificationInvalidLanguage = errors.New("invalid notification language")
	// ErrEmailNotificationUnavailable reports that outbound email is disabled on
	// this installation. Nothing is sent or changed.
	ErrEmailNotificationUnavailable = errors.New("email notifications unavailable")
	// ErrEmailNotificationNoDestination reports that the account has no verified
	// destination to send a test message to.
	ErrEmailNotificationNoDestination = errors.New("verified notification address required")
	// ErrEmailNotificationVersionStale reports an If-Match version that is not the
	// stored one.
	ErrEmailNotificationVersionStale = errors.New("notification settings version is stale")
	// ErrEmailNotificationCodeInvalid is the one answer for every confirmation that
	// cannot succeed: wrong, expired, reused, replaced, exhausted or absent.
	ErrEmailNotificationCodeInvalid = errors.New("notification code invalid or expired")
	// ErrEmailDeliveryFailed reports that the mail server could not be reached or
	// did not accept the message. The cause is kept for logging, never for clients.
	ErrEmailDeliveryFailed = errors.New("email delivery failed")
)

// EmailNotificationPreferences are the account's own choices.
type EmailNotificationPreferences struct {
	Enabled         bool
	AdvanceReminder bool
	Language        string
}

// EmailNotificationRow is one stored settings row. A missing row is never
// stored: it reads as the defaults at version 1.
type EmailNotificationRow struct {
	EmailNotificationPreferences
	Address           string
	AddressVerifiedAt time.Time
	Version           int64
	UpdatedAt         time.Time
}

// EmailNotificationChallenge is one pending verification. CodeHash is the digest
// from emailNotificationCodeDigest; the code itself is never stored.
type EmailNotificationChallenge struct {
	Address   string
	CodeHash  []byte
	CreatedAt time.Time
	ExpiresAt time.Time
	Attempts  int
}

// EmailNotificationSnapshot is the whole notification state of one account, as
// one repository read returns it. SignIn is the sign-in destination already
// resolved by the repository (empty when there is none).
type EmailNotificationSnapshot struct {
	Row     EmailNotificationRow
	HasRow  bool
	Pending *EmailNotificationChallenge
	SignIn  string
}

// EmailNotificationDestination is the address notifications would go to.
type EmailNotificationDestination struct {
	Address string
	// Source is "own" for an address verified with a code here, or "sign_in" for
	// the verified address of a still-linked sign-in with the configured issuer.
	Source string
}

// EmailNotificationPending is the address waiting for its code.
type EmailNotificationPending struct {
	Address   string
	ExpiresAt time.Time
}

// EmailNotificationView is what the HTTP layer renders for one account.
type EmailNotificationView struct {
	Available   bool
	Preferences EmailNotificationPreferences
	Version     int64
	Destination *EmailNotificationDestination
	Pending     *EmailNotificationPending
}

// EmailNotificationMailer sends the two messages this module owns. The platform
// adapter implements it; nil means outbound mail is disabled.
type EmailNotificationMailer interface {
	// AcceptsRecipient reports whether the transport can send to the address.
	// It is checked before a challenge is stored, so an unsendable address is a
	// validation error rather than a delivery failure.
	AcceptsRecipient(address string) bool
	SendVerificationCode(ctx context.Context, to, language, code string) error
	SendTestMessage(ctx context.Context, to, language string) error
}

// EmailNotificationAdmit spends one send budget for a destination address. The
// service calls it only after the request is known to be valid and sendable, so
// a malformed request or a disabled installation never spends budget. A non-nil
// error is returned to the caller unchanged.
type EmailNotificationAdmit func(destination string) error

// EmailNotificationRepository is the persistence port. A load is one read and
// takes no locks; writes go through WithEmailNotificationTransaction.
type EmailNotificationRepository interface {
	// LoadEmailNotifications returns the state in one read, so the answer is one
	// snapshot. It returns ErrUnauthenticated for a missing or deleted account.
	LoadEmailNotifications(ctx context.Context, userID string) (EmailNotificationSnapshot, error)
	// WithEmailNotificationTransaction locks the live account first and returns
	// ErrUnauthenticated when it is gone. The work receives the bounded context
	// and must use it for every statement.
	WithEmailNotificationTransaction(ctx context.Context, userID string, work func(context.Context, EmailNotificationTransaction) error) error
}

// EmailNotificationTransaction is the write view under the account lock.
type EmailNotificationTransaction interface {
	// Snapshot reads the whole state inside the transaction.
	Snapshot(ctx context.Context, userID string) (EmailNotificationSnapshot, error)
	SaveRow(ctx context.Context, userID string, row EmailNotificationRow) error
	// LockChallenge reads the pending challenge FOR UPDATE.
	LockChallenge(ctx context.Context, userID string) (EmailNotificationChallenge, bool, error)
	SaveChallenge(ctx context.Context, userID string, challenge EmailNotificationChallenge) error
	IncrementAttempts(ctx context.Context, userID string) error
	DeleteChallenge(ctx context.Context, userID string) error
	// DeleteChallengeIfCurrent removes only the challenge with this address and
	// digest, so a failed send never removes a newer challenge.
	DeleteChallengeIfCurrent(ctx context.Context, userID, address string, codeHash []byte) error
	DeleteExpiredChallenges(ctx context.Context, now time.Time, exceptUserID string, limit int) error
}

// EmailNotificationService implements the preference and verification rules.
type EmailNotificationService struct {
	repository EmailNotificationRepository
	mailer     EmailNotificationMailer
	algorithm  security.TokenDigest
	clock      func() time.Time
}

// NewEmailNotificationService builds the service. mailer is nil when outbound
// email is disabled; it must not be a typed nil.
func NewEmailNotificationService(repository EmailNotificationRepository, mailer EmailNotificationMailer, clock func() time.Time) (*EmailNotificationService, error) {
	if repository == nil {
		return nil, errors.New("email notification repository is required")
	}
	if clock == nil {
		return nil, errors.New("email notification clock is required")
	}
	return &EmailNotificationService{repository: repository, mailer: mailer, algorithm: security.DigestSHA256, clock: clock}, nil
}

// SetTokenDigest selects the digest for stored verification codes
// (TENDO_TOKEN_DIGEST), like the sibling services.
func (s *EmailNotificationService) SetTokenDigest(algorithm security.TokenDigest) {
	s.algorithm = algorithm
}

// Available reports whether outbound email is enabled.
func (s *EmailNotificationService) Available() bool { return s.mailer != nil }

// ValidateAddress returns the canonical form of a notification address that the
// transport accepts. It reports false for anything else.
func (s *EmailNotificationService) ValidateAddress(raw string) (string, bool) {
	canonical, ok := CanonicalEmail(raw)
	if !ok {
		return "", false
	}
	if s.mailer != nil && !s.mailer.AcceptsRecipient(canonical) {
		return "", false
	}
	return canonical, true
}

func (s *EmailNotificationService) now() time.Time { return s.clock().UTC().Truncate(time.Second) }

// Read returns the account's settings, destination and pending verification.
func (s *EmailNotificationService) Read(ctx context.Context, userID string) (EmailNotificationView, error) {
	now := s.now()
	snap, err := s.repository.LoadEmailNotifications(ctx, userID)
	if err != nil {
		return EmailNotificationView{}, err
	}
	return s.view(snap, now), nil
}

// Update replaces the preferences in full. It returns the stored view and keeps
// the version when nothing changes.
func (s *EmailNotificationService) Update(ctx context.Context, userID string, next EmailNotificationPreferences, expectedVersion int64) (EmailNotificationView, error) {
	if !validEmailNotificationLanguage(next.Language) {
		return EmailNotificationView{}, ErrEmailNotificationInvalidLanguage
	}
	now := s.now()
	var out EmailNotificationView
	err := s.repository.WithEmailNotificationTransaction(ctx, userID, func(txCtx context.Context, tx EmailNotificationTransaction) error {
		snap, err := tx.Snapshot(txCtx, userID)
		if err != nil {
			return err
		}
		current := currentRow(snap.Row, snap.HasRow)
		if current.Version != expectedVersion {
			return ErrEmailNotificationVersionStale
		}
		if current.EmailNotificationPreferences != next {
			current.EmailNotificationPreferences = next
			current.Version++
			current.UpdatedAt = now
			if err := tx.SaveRow(txCtx, userID, current); err != nil {
				return err
			}
		}
		out, err = s.transactionView(txCtx, tx, userID, now)
		return err
	})
	return out, err
}

// StartVerification sends a code to address and stores the challenge that
// replaces any earlier one. The challenge is committed before the send, so no
// transaction or pooled connection is held during SMTP. A failed send removes
// that same challenge again, on a context the client cannot cancel.
func (s *EmailNotificationService) StartVerification(ctx context.Context, userID, rawAddress, language string, admit EmailNotificationAdmit) (EmailNotificationView, error) {
	if s.mailer == nil {
		return EmailNotificationView{}, ErrEmailNotificationUnavailable
	}
	if !validEmailNotificationLanguage(language) {
		return EmailNotificationView{}, ErrEmailNotificationInvalidLanguage
	}
	address, ok := s.ValidateAddress(rawAddress)
	if !ok {
		return EmailNotificationView{}, ErrEmailNotificationInvalidAddress
	}
	if err := admit(address); err != nil {
		return EmailNotificationView{}, err
	}
	code, err := newEmailNotificationCode()
	if err != nil {
		return EmailNotificationView{}, err
	}
	now := s.now()
	challenge := EmailNotificationChallenge{
		Address:   address,
		CodeHash:  s.emailNotificationCodeDigest(userID, address, code),
		CreatedAt: now,
		ExpiresAt: now.Add(emailNotificationVerificationTTL),
	}
	var out EmailNotificationView
	err = s.repository.WithEmailNotificationTransaction(ctx, userID, func(txCtx context.Context, tx EmailNotificationTransaction) error {
		snap, err := tx.Snapshot(txCtx, userID)
		if err != nil {
			return err
		}
		current := currentRow(snap.Row, snap.HasRow)
		if current.Language != language {
			current.Language = language
			current.Version++
			current.UpdatedAt = now
			if err := tx.SaveRow(txCtx, userID, current); err != nil {
				return err
			}
		}
		// The own challenge is locked before the sweep. The other order can
		// deadlock two accounts that each sweep the other's expired challenge.
		if err := tx.SaveChallenge(txCtx, userID, challenge); err != nil {
			return err
		}
		if err := tx.DeleteExpiredChallenges(txCtx, now, userID, emailNotificationCleanupBatch); err != nil {
			return err
		}
		out, err = s.transactionView(txCtx, tx, userID, now)
		return err
	})
	if err != nil {
		return EmailNotificationView{}, err
	}
	sendCtx, cancel := context.WithTimeout(ctx, emailNotificationSendBudget)
	defer cancel()
	if sendErr := s.mailer.SendVerificationCode(sendCtx, address, language, code); sendErr != nil {
		s.discardUndelivered(ctx, userID, address, challenge.CodeHash)
		return EmailNotificationView{}, fmt.Errorf("%w: %w", ErrEmailDeliveryFailed, sendErr)
	}
	return out, nil
}

// discardUndelivered removes the challenge whose mail did not go out. It runs on
// a context detached from the request, so a disconnect or a timeout of the
// caller cannot leave an undelivered challenge behind. Its own bound applies.
// Failure is not reported to the client: the challenge then simply expires.
func (s *EmailNotificationService) discardUndelivered(ctx context.Context, userID, address string, codeHash []byte) {
	cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), emailNotificationCleanupBudget)
	defer cancel()
	_ = s.repository.WithEmailNotificationTransaction(cleanupCtx, userID, func(txCtx context.Context, tx EmailNotificationTransaction) error {
		return tx.DeleteChallengeIfCurrent(txCtx, userID, address, codeHash)
	})
}

// ConfirmVerification consumes the code. Every answer except success is the same
// ErrEmailNotificationCodeInvalid. A wrong entry is recorded and committed, so
// the attempt budget survives the response.
func (s *EmailNotificationService) ConfirmVerification(ctx context.Context, userID, rawCode string) (EmailNotificationView, error) {
	code := normalizeEmailNotificationCode(rawCode)
	now := s.now()
	var out EmailNotificationView
	invalid := false
	err := s.repository.WithEmailNotificationTransaction(ctx, userID, func(txCtx context.Context, tx EmailNotificationTransaction) error {
		challenge, found, err := tx.LockChallenge(txCtx, userID)
		if err != nil {
			return err
		}
		if !found {
			invalid = true
			return nil
		}
		if !now.Before(challenge.ExpiresAt) || challenge.Attempts >= emailNotificationMaxAttempts {
			invalid = true
			return tx.DeleteChallenge(txCtx, userID)
		}
		digest := s.emailNotificationCodeDigest(userID, challenge.Address, code)
		if subtle.ConstantTimeCompare(digest, challenge.CodeHash) != 1 {
			invalid = true
			return tx.IncrementAttempts(txCtx, userID)
		}
		snap, err := tx.Snapshot(txCtx, userID)
		if err != nil {
			return err
		}
		current := currentRow(snap.Row, snap.HasRow)
		current.Address = challenge.Address
		current.AddressVerifiedAt = now
		current.Version++
		current.UpdatedAt = now
		if err := tx.SaveRow(txCtx, userID, current); err != nil {
			return err
		}
		if err := tx.DeleteChallenge(txCtx, userID); err != nil {
			return err
		}
		out, err = s.transactionView(txCtx, tx, userID, now)
		return err
	})
	if err != nil {
		return EmailNotificationView{}, err
	}
	if invalid {
		return EmailNotificationView{}, ErrEmailNotificationCodeInvalid
	}
	return out, nil
}

// SendTest sends one test message to the verified destination in the saved
// language. admit runs before the send, after the availability and destination
// checks, so a refused request spends nothing.
func (s *EmailNotificationService) SendTest(ctx context.Context, userID string, admit EmailNotificationAdmit) error {
	if s.mailer == nil {
		return ErrEmailNotificationUnavailable
	}
	snap, err := s.repository.LoadEmailNotifications(ctx, userID)
	if err != nil {
		return err
	}
	destination, ok := destinationOf(snap)
	if !ok {
		return ErrEmailNotificationNoDestination
	}
	if err := admit(destination.Address); err != nil {
		return err
	}
	sendCtx, cancel := context.WithTimeout(ctx, emailNotificationSendBudget)
	defer cancel()
	if err := s.mailer.SendTestMessage(sendCtx, destination.Address, currentRow(snap.Row, snap.HasRow).Language); err != nil {
		return fmt.Errorf("%w: %w", ErrEmailDeliveryFailed, err)
	}
	return nil
}

// transactionView builds the answer from a fresh read inside the same write
// transaction, so it matches exactly the state that was just written.
func (s *EmailNotificationService) transactionView(ctx context.Context, tx EmailNotificationTransaction, userID string, now time.Time) (EmailNotificationView, error) {
	snap, err := tx.Snapshot(ctx, userID)
	if err != nil {
		return EmailNotificationView{}, err
	}
	return s.view(snap, now), nil
}

// view is the one place an answer is built from state. A pending challenge that
// can no longer succeed (expired, or with its attempts used up) is not reported,
// in GET and in every other answer alike, even while its row still exists.
func (s *EmailNotificationService) view(snap EmailNotificationSnapshot, now time.Time) EmailNotificationView {
	row := currentRow(snap.Row, snap.HasRow)
	out := EmailNotificationView{Available: s.Available(), Preferences: row.EmailNotificationPreferences, Version: row.Version}
	if destination, ok := destinationOf(snap); ok {
		out.Destination = &destination
	}
	if usableChallenge(snap.Pending, now) {
		out.Pending = &EmailNotificationPending{Address: snap.Pending.Address, ExpiresAt: snap.Pending.ExpiresAt}
	}
	return out
}

// usableChallenge reports whether a pending challenge can still be confirmed.
func usableChallenge(challenge *EmailNotificationChallenge, now time.Time) bool {
	return challenge != nil && now.Before(challenge.ExpiresAt) && challenge.Attempts < emailNotificationMaxAttempts
}

// destinationOf applies the resolution order: the own verified address first,
// then the sign-in address, which the repository only returns while it is still
// proven by the configured issuer and linked to the account.
func destinationOf(snap EmailNotificationSnapshot) (EmailNotificationDestination, bool) {
	if snap.HasRow && snap.Row.Address != "" && !snap.Row.AddressVerifiedAt.IsZero() {
		return EmailNotificationDestination{Address: snap.Row.Address, Source: "own"}, true
	}
	if snap.SignIn != "" {
		return EmailNotificationDestination{Address: snap.SignIn, Source: "sign_in"}, true
	}
	return EmailNotificationDestination{}, false
}

// currentRow is the stored row, or the defaults at version 1 when none exists.
func currentRow(row EmailNotificationRow, has bool) EmailNotificationRow {
	if has {
		return row
	}
	return EmailNotificationRow{
		EmailNotificationPreferences: EmailNotificationPreferences{Language: emailNotificationDefaultLang},
		Version:                      emailNotificationDefaultVer,
	}
}

func validEmailNotificationLanguage(language string) bool {
	return language == "en" || language == "cs"
}
