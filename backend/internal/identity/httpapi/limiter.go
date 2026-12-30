package httpapi

import (
	"sync"
	"time"
)

const limiterWindow = time.Minute
const limiterMaxClients = 4096

type limiter struct {
	mu          sync.Mutex
	attempts    map[string][]time.Time
	now         func() time.Time
	maxAttempts int
	window      time.Duration
}

func newLimiter(maxAttempts int) *limiter {
	return newWindowLimiter(maxAttempts, limiterWindow)
}

// newWindowLimiter builds the same in-process limiter with an explicit window,
// for buckets that are wider than the per-minute request throttle (for example
// per-target password-reset issuance).
func newWindowLimiter(maxAttempts int, window time.Duration) *limiter {
	return &limiter{attempts: map[string][]time.Time{}, now: time.Now, maxAttempts: maxAttempts, window: window}
}

// NewAdmitFunc returns one attempt-budget decision as a plain function, so a
// module can inject it without seeing the limiter type. It is the same limiter
// as the HTTP throttles, not a second implementation (ADR 0029).
func NewAdmitFunc(maxAttempts int, window time.Duration) func(string) bool {
	return NewAdmitFuncAt(maxAttempts, window, time.Now)
}

// NewAdmitFuncAt is NewAdmitFunc with an explicit clock, so a module can test
// its budget wiring without sleeping. Production code uses NewAdmitFunc.
func NewAdmitFuncAt(maxAttempts int, window time.Duration, now func() time.Time) func(string) bool {
	l := newWindowLimiter(maxAttempts, window)
	l.now = now
	return l.admitAttempt
}

// retryAfter returns how long until the key is admitted again, as the oldest
// attempt still inside the window leaves it. It is read-only: it never spends a
// budget. Zero means the key is not currently limited.
func (l *limiter) retryAfter(key string) time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	var live []time.Time
	for _, at := range l.attempts[key] {
		if now.Sub(at) < l.window {
			live = append(live, at)
		}
	}
	if len(live) < l.maxAttempts || len(live) == 0 {
		return 0
	}
	// live is in admission order, so live[0] is the oldest attempt. Its expiry
	// is the first moment a slot is free again.
	return l.window - now.Sub(live[0])
}

func (l *limiter) admitAttempt(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if len(l.attempts) >= limiterMaxClients {
		for k, v := range l.attempts {
			if len(v) == 0 || now.Sub(v[len(v)-1]) >= l.window {
				delete(l.attempts, k)
			}
		}
	}
	if _, ok := l.attempts[key]; !ok && len(l.attempts) >= limiterMaxClients {
		return false
	}
	v := l.attempts[key][:0]
	for _, at := range l.attempts[key] {
		if now.Sub(at) < l.window {
			v = append(v, at)
		}
	}
	if len(v) >= l.maxAttempts {
		l.attempts[key] = v
		return false
	}
	l.attempts[key] = append(v, now)
	return true
}
