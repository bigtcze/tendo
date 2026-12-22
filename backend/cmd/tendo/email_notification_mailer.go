package main

import (
	"context"
	"time"

	identityapp "github.com/bigtcze/tendo/backend/internal/identity"
	identityhttp "github.com/bigtcze/tendo/backend/internal/identity/httpapi"
	identitypostgres "github.com/bigtcze/tendo/backend/internal/identity/postgres"
	"github.com/bigtcze/tendo/backend/internal/platform/config"
	"github.com/bigtcze/tendo/backend/internal/platform/email"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// registerEmailNotifications mounts the notification settings routes (#841).
// It returns an error instead of panicking when the mail renderer cannot be
// built, so composition fails through the normal startup path.
func registerEmailNotifications(routes chi.Router, cfg config.Config, pool *pgxpool.Pool, sessions *identityhttp.SessionHandler) error {
	service, err := newEmailNotificationService(cfg, identitypostgres.NewEmailNotificationStore(pool, cfg.OIDCIssuer), time.Now)
	if err != nil {
		return err
	}
	identityhttp.NewEmailNotification(service, sessions).Register(routes)
	return nil
}

// emailNotificationMailer adapts the platform mail transport to the identity
// notification port. It only ever sends the two account messages of #841.
type emailNotificationMailer struct {
	sender   *email.Sender
	renderer *email.Renderer
}

// newEmailNotificationService builds the notification service for the composition
// root. Outbound email is enabled exactly when cfg.SMTP is set. When it is not, the
// service receives a nil interface, never a typed nil pointer, so the disabled
// state cannot be mistaken for a working transport.
func newEmailNotificationService(cfg config.Config, repository identityapp.EmailNotificationRepository, clock func() time.Time) (*identityapp.EmailNotificationService, error) {
	var mailer identityapp.EmailNotificationMailer
	if cfg.SMTP != nil {
		renderer, err := email.NewRenderer(cfg.PublicURL)
		if err != nil {
			return nil, err
		}
		mailer = &emailNotificationMailer{sender: email.NewSender(*cfg.SMTP), renderer: renderer}
	}
	service, err := identityapp.NewEmailNotificationService(repository, mailer, clock)
	if err != nil {
		return nil, err
	}
	service.SetTokenDigest(cfg.TokenDigest)
	return service, nil
}

// AcceptsRecipient reports whether the transport can address the recipient.
func (m *emailNotificationMailer) AcceptsRecipient(address string) bool {
	return email.AcceptsRecipient(address)
}

// SendVerificationCode delivers the code mail in the requested language.
func (m *emailNotificationMailer) SendVerificationCode(ctx context.Context, to, language, code string) error {
	msg, err := m.renderer.VerificationMessage(to, language, code)
	if err != nil {
		return err
	}
	return m.sender.Send(ctx, msg)
}

// SendTestMessage delivers the test mail in the requested language.
func (m *emailNotificationMailer) SendTestMessage(ctx context.Context, to, language string) error {
	msg, err := m.renderer.TestMessage(to, language)
	if err != nil {
		return err
	}
	return m.sender.Send(ctx, msg)
}
