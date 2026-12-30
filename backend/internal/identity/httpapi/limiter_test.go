package httpapi

import (
	"testing"
	"time"
)

// An hourly budget from NewAdmitFuncAt keeps refusing after the per-minute
// gap has passed, and frees only when the oldest attempt leaves the hour. The
// clock is injected, so nothing sleeps.
func TestAdmitFuncAtHourlyWindowOutlivesMinuteGap(t *testing.T) {
	now := time.Date(2026, 6, 1, 10, 0, 0, 0, time.UTC)
	admit := NewAdmitFuncAt(3, time.Hour, func() time.Time { return now })

	for i := 0; i < 3; i++ {
		if !admit("actor") {
			t.Fatalf("attempt %d inside the hour was refused", i+1)
		}
		now = now.Add(time.Minute)
	}

	// At 10:25 more than a minute has passed since the last admit, so a one-minute
	// window would have reopened. All three attempts are still inside the hour.
	now = time.Date(2026, 6, 1, 10, 25, 0, 0, time.UTC)
	if admit("actor") {
		t.Fatal("attempt was admitted while the hourly budget was spent")
	}

	// The oldest attempt (10:00) leaves the window at 11:00, which frees one slot.
	now = time.Date(2026, 6, 1, 10, 59, 59, 0, time.UTC)
	if admit("actor") {
		t.Fatal("attempt was admitted one second before the oldest left the hour")
	}
	now = time.Date(2026, 6, 1, 11, 0, 0, 0, time.UTC)
	if !admit("actor") {
		t.Fatal("attempt was refused after the oldest attempt left the hour")
	}
}
