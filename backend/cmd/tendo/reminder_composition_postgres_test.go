package main

import (
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/config"
	"github.com/bigtcze/tendo/backend/internal/platform/email"
	"github.com/bigtcze/tendo/backend/internal/reminder"
)

// defaultReminderScan builds the production digest job over the real restricted
// pool. The job it returns runs the real store reads (households, due digests,
// retention) under the runtime role without error, and on an empty database it
// reports no activity and sends no mail. A wrong pool, a missing grant or a nil
// job would fail this test.
func TestDefaultReminderScanRunsOverTheRestrictedPool(t *testing.T) {
	w := newE2EWorld(t)
	cfg := config.Config{
		PublicURL: "http://127.0.0.1", OIDCIssuer: "http://127.0.0.1:1", DBTimeout: 5 * time.Second,
		SMTP: &email.SMTPSettings{Host: "127.0.0.1", Port: w.capture.port(), Security: email.SecurityNone, FromAddress: "noreply@example.test"},
	}
	scan, err := defaultReminderScan(cfg, w.app)
	if err != nil {
		t.Fatalf("defaultReminderScan: %v", err)
	}
	if scan == nil {
		t.Fatal("defaultReminderScan returned no job")
	}
	rep, err := scan(w.t.Context())
	if err != nil {
		t.Fatalf("scan over the restricted pool: %v", err)
	}
	if rep != (reminder.Report{}) || len(w.capture.accepted()) != 0 {
		t.Fatalf("report=%+v messages=%d, want no activity on an empty database", rep, len(w.capture.accepted()))
	}
}

// Wiring refuses an invalid public origin before any digest job is returned, so a
// sweeper never runs with a renderer that could build unsafe links.
func TestDefaultReminderScanRefusesAnInvalidPublicOrigin(t *testing.T) {
	cfg := config.Config{PublicURL: "https://example.test/app", DBTimeout: time.Second, SMTP: &email.SMTPSettings{Host: "h", Port: 25, Security: email.SecurityNone}}
	scan, err := defaultReminderScan(cfg, nil)
	if err == nil || scan != nil {
		t.Fatalf("scan=%v err=%v, want refusal with no job", scan != nil, err)
	}
}
