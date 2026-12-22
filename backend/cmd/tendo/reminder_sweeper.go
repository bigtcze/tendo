package main

import (
	"context"
	"errors"
	"log/slog"
	"time"

	householdpostgres "github.com/bigtcze/tendo/backend/internal/household/postgres"
	identitypostgres "github.com/bigtcze/tendo/backend/internal/identity/postgres"
	itempostgres "github.com/bigtcze/tendo/backend/internal/item/postgres"
	"github.com/bigtcze/tendo/backend/internal/platform/config"
	"github.com/bigtcze/tendo/backend/internal/platform/email"
	"github.com/bigtcze/tendo/backend/internal/reminder"
	reminderpostgres "github.com/bigtcze/tendo/backend/internal/reminder/postgres"
	subjectpostgres "github.com/bigtcze/tendo/backend/internal/subject/postgres"
	"github.com/jackc/pgx/v5/pgxpool"
)

// reminderSweepInterval is how often the digest job scans. Each household is
// only claimed once per local day, so a minute keeps the 08:00 run punctual.
const reminderSweepInterval = time.Minute

// reminderSweeper runs the digest scan at startup and then every interval, with
// the same lifecycle as the other sweepers. Logs carry counts and fixed fault
// classes only.
type reminderSweeper struct {
	scan     func(context.Context) (reminder.Report, error)
	interval time.Duration
	logger   *slog.Logger
}

func (s reminderSweeper) run(ctx context.Context) {
	for {
		s.once(ctx)
		timer := time.NewTimer(s.interval)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}

// once runs one scan under the parent context only. There is deliberately no
// total scan timeout: one scan sends every digest the due query returns (at most
// 200 rows per query), and cutting it off during an SMTP DATA stage could
// duplicate mail. Every database call and every send is bounded on its own, and
// shutdown cancels the parent context. The scan logs Info only when it did
// something, so an idle minute writes nothing.
func (s reminderSweeper) once(ctx context.Context) {
	rep, err := s.scan(ctx)
	if err != nil {
		s.logger.Warn("reminder digest scan failed", "class", reminderFaultClass(err))
		return
	}
	if rep.Claimed+rep.RunsClaimed+rep.Sent+rep.Retried+rep.Failed+rep.Skipped+int(rep.Pruned)+rep.Errors > 0 {
		s.logger.Info("reminder digest scan",
			"runs_claimed", rep.RunsClaimed, "digests_claimed", rep.Claimed, "sent", rep.Sent,
			"reminders", rep.Reminders, "retried", rep.Retried, "failed", rep.Failed,
			"skipped", rep.Skipped, "pruned", rep.Pruned, "errors", rep.Errors)
	}
}

// reminderFaultClass names a scan failure without its text.
func reminderFaultClass(err error) string {
	switch {
	case errors.Is(err, context.DeadlineExceeded):
		return "timeout"
	case errors.Is(err, context.Canceled):
		return "canceled"
	default:
		return "unknown"
	}
}

// defaultReminderScan builds the production digest job over the restricted pool.
// It returns an error, never a partially wired job, when the renderer or service
// cannot be built.
func defaultReminderScan(cfg config.Config, pool *pgxpool.Pool) (func(context.Context) (reminder.Report, error), error) {
	renderer, err := email.NewRenderer(cfg.PublicURL)
	if err != nil {
		return nil, err
	}
	households := householdpostgres.NewRepository(pool)
	ports := reminderPorts{
		households: households,
		items:      itempostgres.NewRepository(pool),
		subjects:   subjectpostgres.NewRepository(pool),
		notify:     identitypostgres.NewEmailNotificationStore(pool, cfg.OIDCIssuer),
		renderer:   renderer,
		sender:     email.NewSender(*cfg.SMTP),
	}
	service, err := reminder.NewService(reminderpostgres.NewStore(pool), ports, classifySMTP, func() time.Time { return time.Now() }, cfg.DBTimeout)
	if err != nil {
		return nil, err
	}
	return service.Scan, nil
}

// startReminderSweeper starts the digest job only when outbound email is
// configured. When it is disabled it returns nil, and the caller leaves the
// stop out of the combined shutdown.
func startReminderSweeper(ctx context.Context, cfg config.Config, scan func(context.Context) (reminder.Report, error)) func(time.Duration) bool {
	if cfg.SMTP == nil || scan == nil {
		return nil
	}
	return startSweeper(ctx, reminderSweeper{
		scan: scan, interval: reminderSweepInterval, logger: slog.Default(),
	}.run)
}
