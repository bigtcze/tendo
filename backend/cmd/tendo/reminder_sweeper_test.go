package main

import (
	"context"
	"io"
	"log/slog"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/reminder"
)

// once hands the scan the parent context unchanged. The scan context must carry
// no deadline, so a total budget cannot cut a later send mid-DATA.
func TestReminderScanIsNotCutByAnyTotalBudget(t *testing.T) {
	ran := false
	scan := func(ctx context.Context) (reminder.Report, error) {
		ran = true
		if _, ok := ctx.Deadline(); ok {
			t.Errorf("scan context has a deadline; a total budget would cut later sends")
		}
		return reminder.Report{}, nil
	}
	s := reminderSweeper{scan: scan, interval: time.Hour, logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s.once(ctx)
	if !ran {
		t.Fatal("scan did not run")
	}
}

// Shutdown must still stop a running scan promptly.
func TestReminderScanStopsOnShutdown(t *testing.T) {
	block := func(ctx context.Context) (reminder.Report, error) {
		<-ctx.Done()
		return reminder.Report{}, ctx.Err()
	}
	s := reminderSweeper{scan: block, interval: time.Hour, logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.once(ctx); close(done) }()
	time.Sleep(10 * time.Millisecond)
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("scan did not stop on shutdown")
	}
}
