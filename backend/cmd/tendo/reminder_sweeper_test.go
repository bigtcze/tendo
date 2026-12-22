package main

import (
	"context"
	"io"
	"log/slog"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/reminder"
)

// One scan runs several slow sends back to back. The sends total 100ms (5 x 20ms,
// scaled down from SMTP times; no long sleeps). The scan context must carry no
// deadline at all, so no later send can be cut off mid-DATA by a total budget.
func TestReminderScanIsNotCutByAnyTotalBudget(t *testing.T) {
	const sends = 5
	const sendDelay = 20 * time.Millisecond
	var sent int
	slow := func(ctx context.Context) (reminder.Report, error) {
		if _, ok := ctx.Deadline(); ok {
			t.Errorf("scan context has a deadline; a total budget would cut later sends")
		}
		for i := 0; i < sends; i++ {
			select {
			case <-time.After(sendDelay):
			case <-ctx.Done():
				return reminder.Report{Sent: sent}, ctx.Err()
			}
			if ctx.Err() != nil {
				return reminder.Report{Sent: sent}, ctx.Err()
			}
			sent++
		}
		return reminder.Report{Sent: sent}, nil
	}
	s := reminderSweeper{scan: slow, interval: time.Hour, logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s.once(ctx)
	if sent != sends {
		t.Fatalf("scan cut off after %d of %d sends", sent, sends)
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
