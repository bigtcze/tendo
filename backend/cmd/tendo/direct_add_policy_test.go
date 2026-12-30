package main

import (
	"testing"
	"time"
)

// The direct-add budget (ADR 0029) is wired from the shared limiter. These
// tests need no database (the repository only stores its pool) and no sleeps:
// the clock is injected, so the windows move only when the test moves them.
func TestDirectAddBudgetBurstThenPerActor(t *testing.T) {
	policy := newDirectAssignmentPolicy(nil, false)

	for i := 1; i <= directAddBurstLimit; i++ {
		if !policy.Admit("actor-a") {
			t.Fatalf("attempt %d inside the burst was refused", i)
		}
	}
	if policy.Admit("actor-a") {
		t.Fatal("attempt beyond the burst limit was admitted")
	}
	if !policy.Admit("actor-b") {
		t.Fatal("a second actor was refused by the first actor's budget")
	}
}

// The hourly cap holds after the per-minute window has reset. Each minute uses
// the full burst, so the burst never refuses; only the hourly window can stop
// the twenty-first attempt.
func TestDirectAddHourlyCapHoldsAfterBurstResets(t *testing.T) {
	now := time.Date(2026, 6, 1, 10, 0, 0, 0, time.UTC)
	policy := newDirectAssignmentPolicyAt(nil, false, func() time.Time { return now })

	for minute := 0; minute < directAddHourlyLimit/directAddBurstLimit; minute++ {
		for i := 0; i < directAddBurstLimit; i++ {
			if !policy.Admit("actor") {
				t.Fatalf("minute %d attempt %d refused before the hourly cap", minute, i+1)
			}
		}
		now = now.Add(time.Minute)
	}

	// The minute window is now empty (the last burst was over a minute ago), so
	// only the hourly window can refuse this attempt.
	if policy.Admit("actor") {
		t.Fatal("attempt beyond the hourly cap was admitted after the burst reset")
	}

	// One hour after the first admitted attempt, the hourly window frees.
	now = time.Date(2026, 6, 1, 11, 0, 1, 0, time.UTC)
	if !policy.Admit("actor") {
		t.Fatal("attempt was refused after the hourly window had passed")
	}
}
