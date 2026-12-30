package main

import "testing"

// The direct-add budget (ADR 0029) is wired from the shared limiter. These
// tests need no database: the repository only stores its pool.
//
// The hourly window is not asserted here. Both windows are evaluated on every
// call (see Admit in newDirectAssignmentPolicy), but the limiter clock is
// unexported and cannot be advanced from this package, so the hourly spend is
// a code-review property, not a test.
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
