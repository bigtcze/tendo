package main

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/email"
	"github.com/bigtcze/tendo/backend/internal/reminder"
	"github.com/bigtcze/tendo/backend/internal/schedule"
)

// The production classifier maps the real transport error. A 5xx at recipient
// or data time ends the day; everything else is retried on the same day.
func TestClassifySMTPUsesRealErrorType(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want reminder.Outcome
	}{
		{name: "rcpt 550 permanent", err: &email.Error{Stage: "rcpt", Code: 550}, want: reminder.Permanent},
		{name: "data 554 permanent", err: &email.Error{Stage: "data", Code: 554}, want: reminder.Permanent},
		{name: "wrapped rcpt 553 permanent", err: fmt.Errorf("send: %w", &email.Error{Stage: "rcpt", Code: 553}), want: reminder.Permanent},
		{name: "rcpt 451 transient", err: &email.Error{Stage: "rcpt", Code: 451}, want: reminder.Transient},
		{name: "mail 550 transient because only rcpt and data are permanent", err: &email.Error{Stage: "mail", Code: 550}, want: reminder.Transient},
		{name: "auth 535 transient", err: &email.Error{Stage: "auth", Code: 535}, want: reminder.Transient},
		{name: "starttls failure transient", err: &email.Error{Stage: "starttls", Err: errors.New("no tls")}, want: reminder.Transient},
		{name: "context deadline transient", err: context.DeadlineExceeded, want: reminder.Transient},
		{name: "plain error transient", err: errors.New("network down"), want: reminder.Transient},
		{name: "locally refused recipient permanent", err: fmt.Errorf("send: %w", errRecipientRefused), want: reminder.Permanent},
		{name: "message stage without a refused recipient transient", err: &email.Error{Stage: "message", Err: errors.New("message id: rand")}, want: reminder.Transient},
		{name: "message stage 5xx is not a SMTP reply transient", err: &email.Error{Stage: "message", Code: 550}, want: reminder.Transient},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := classifySMTP(tc.err); got != tc.want {
				t.Fatalf("classifySMTP=%v want %v", got, tc.want)
			}
		})
	}
}

func TestAttentionTimeKeepsCalendarDay(t *testing.T) {
	if attentionTime(nil) != nil {
		t.Fatal("nil attention date must stay nil")
	}
	// A leap day checks the calendar day, not just that some time is returned.
	d, err := schedule.NewDate(2028, time.February, 29)
	if err != nil {
		t.Fatal(err)
	}
	got := attentionTime(&d)
	if got == nil {
		t.Fatal("real attention date must not become nil")
	}
	if got.Year() != 2028 || got.Month() != time.February || got.Day() != 29 {
		t.Fatalf("attentionTime kept %s, want 2028-02-29", got.Format("2006-01-02"))
	}
}
