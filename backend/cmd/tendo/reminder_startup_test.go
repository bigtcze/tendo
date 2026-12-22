package main

import (
	"context"
	"io"
	"log/slog"
	"sync/atomic"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/config"
	"github.com/bigtcze/tendo/backend/internal/platform/email"
	"github.com/bigtcze/tendo/backend/internal/reminder"
)

func smtpEnabledConfig() config.Config {
	return config.Config{
		PublicURL: "http://127.0.0.1",
		DBTimeout: time.Second,
		SMTP:      &email.SMTPSettings{Host: "127.0.0.1", Port: 2525, Security: email.SecurityNone, FromAddress: "noreply@example.test"},
	}
}

// With SMTP configured the digest job starts at startup and stops on shutdown.
func TestReminderSweeperStartsWithSMTPAndStopsOnShutdown(t *testing.T) {
	var runs atomic.Int32
	scan := func(ctx context.Context) (reminder.Report, error) {
		runs.Add(1)
		<-ctx.Done()
		return reminder.Report{}, ctx.Err()
	}
	ctx, cancel := context.WithCancel(context.Background())
	stop := startReminderSweeper(ctx, smtpEnabledConfig(), scan)
	if stop == nil {
		t.Fatal("reminder sweeper did not start with SMTP configured")
	}
	deadline := time.Now().Add(5 * time.Second)
	for runs.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if runs.Load() == 0 {
		t.Fatal("reminder scan did not run at startup")
	}
	cancel()
	if !stop(5 * time.Second) {
		t.Fatal("reminder sweeper did not stop within the shutdown timeout")
	}
}

// With SMTP disabled no digest job exists: nothing runs and no stop is returned.
func TestReminderSweeperAbsentWithoutSMTP(t *testing.T) {
	var runs atomic.Int32
	scan := func(context.Context) (reminder.Report, error) {
		runs.Add(1)
		return reminder.Report{}, nil
	}
	cfg := smtpEnabledConfig()
	cfg.SMTP = nil
	if stop := startReminderSweeper(context.Background(), cfg, scan); stop != nil {
		t.Fatal("reminder sweeper started with SMTP disabled")
	}
	time.Sleep(20 * time.Millisecond)
	if runs.Load() != 0 {
		t.Fatalf("scan ran %d times with SMTP disabled", runs.Load())
	}
}

// A scan that is not wired (no scan function) never starts, even with SMTP.
func TestReminderSweeperAbsentWithoutScan(t *testing.T) {
	if stop := startReminderSweeper(context.Background(), smtpEnabledConfig(), nil); stop != nil {
		t.Fatal("reminder sweeper started without a scan function")
	}
}

// The interval loop runs the scan again after each interval and stops at shutdown.
func TestReminderSweeperRepeatsUntilCancelled(t *testing.T) {
	var runs atomic.Int32
	s := reminderSweeper{
		scan: func(context.Context) (reminder.Report, error) {
			runs.Add(1)
			return reminder.Report{}, nil
		},
		interval: 5 * time.Millisecond,
		logger:   slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.run(ctx); close(done) }()
	deadline := time.Now().Add(5 * time.Second)
	for runs.Load() < 3 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if runs.Load() < 3 {
		t.Fatalf("scan ran %d times, want repeats", runs.Load())
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("reminder loop did not stop after cancel")
	}
}
