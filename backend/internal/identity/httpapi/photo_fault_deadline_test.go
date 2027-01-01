package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/bigtcze/tendo/backend/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

// failingRevisions is a session photo source whose read fails with err.
type failingRevisions struct{ err error }

func (f failingRevisions) PhotoRevisionsByUserIDs(context.Context, []string) (map[string]string, error) {
	return nil, f.err
}

// expiredContext returns a context whose deadline has already passed, so a
// timeout case needs no sleep. A client cancel is context.Canceled instead.
func expiredContext() (context.Context, context.CancelFunc) {
	return context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
}

// TestSessionPhotoVersionFaultRespectsCancelAndDeadline pins the rule for the
// session photo lookup: a deadline is a service fault and is recorded; a
// client cancel is not. The answer is an omitted photoVersion either way.
func TestSessionPhotoVersionFaultRespectsCancelAndDeadline(t *testing.T) {
	cases := []struct {
		name      string
		err       error
		ctx       func() (context.Context, context.CancelFunc)
		wantFault bool
	}{
		{"read fails", errors.New("db down"), func() (context.Context, context.CancelFunc) {
			return context.WithCancel(context.Background())
		}, true},
		{"deadline expired", context.DeadlineExceeded, expiredContext, true},
		{"client cancelled", context.Canceled, func() (context.Context, context.CancelFunc) {
			ctx, cancel := context.WithCancel(context.Background())
			cancel()
			return ctx, cancel
		}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var logs bytes.Buffer
			h := NewSession(&fakeSessionService{}, oidcTestPublicURL).WithPhotoVersions(failingRevisions{err: tc.err})
			requestID := "req-session-" + strings.ReplaceAll(tc.name, " ", "-")
			app := httpx.NewAppWithLogger(nil, time.Second, nil, httpx.OriginPolicy{PublicURL: "http://example.test"}, func(r chi.Router) {
				r.Get("/api/v1/session/photo", func(w http.ResponseWriter, req *http.Request) {
					if got := h.photoVersion(req.Context(), "user-1"); got != "" {
						t.Errorf("photoVersion=%q, want omitted on a read error", got)
					}
					w.WriteHeader(http.StatusOK)
				})
			}, slog.New(slog.NewJSONHandler(&logs, nil)))
			ctx, cancel := tc.ctx()
			defer cancel()
			r := httptest.NewRequest(http.MethodGet, "http://example.test/api/v1/session/photo", nil).WithContext(ctx)
			r.Header.Set("X-Request-ID", requestID)
			app.ServeHTTP(httptest.NewRecorder(), r)
			entry := logEntry(t, logs.String(), requestID)
			if tc.wantFault {
				if entry == nil || entry["fault"] != "photo_version" || entry["level"] != "ERROR" {
					t.Fatalf("entry=%v, want ERROR with fixed class photo_version", entry)
				}
				return
			}
			if entry != nil && entry["fault"] != nil {
				t.Fatalf("entry=%v, want no fault", entry)
			}
		})
	}
}

// TestPhotoEndpointDeadlineIsAFault shows the photo endpoint records a
// deadline the same way as a read error, and records no cancelled client.
func TestPhotoEndpointDeadlineIsAFault(t *testing.T) {
	cases := []struct {
		name      string
		ctx       func() (context.Context, context.CancelFunc)
		wantFault bool
	}{
		{"deadline expired", expiredContext, true},
		{"client cancelled", func() (context.Context, context.CancelFunc) {
			ctx, cancel := context.WithCancel(context.Background())
			cancel()
			return ctx, cancel
		}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := NewPhotos(nil, fakePhotoSource{err: context.DeadlineExceeded}, fakePhotoViewers{visible: true}, fakePhotoFetcher{body: pngBytes})
			var logs bytes.Buffer
			requestID := "req-photo-deadline-" + strings.ReplaceAll(tc.name, " ", "-")
			app := httpx.NewAppWithLogger(nil, time.Second, nil, httpx.OriginPolicy{PublicURL: "http://example.test"}, func(r chi.Router) {
				r.Get("/api/v1/users/{userId}/photo", func(w http.ResponseWriter, req *http.Request) {
					ctx := context.WithValue(req.Context(), principalKey{}, identity.Principal{UserID: photoActor})
					h.get(w, req.WithContext(ctx))
				})
			}, slog.New(slog.NewJSONHandler(&logs, nil)))
			ctx, cancel := tc.ctx()
			defer cancel()
			r := httptest.NewRequest(http.MethodGet, "http://example.test/api/v1/users/"+photoTarget+"/photo", nil).WithContext(ctx)
			r.Header.Set("X-Request-ID", requestID)
			w := httptest.NewRecorder()
			app.ServeHTTP(w, r)
			if w.Code != http.StatusNotFound {
				t.Fatalf("status=%d, want 404", w.Code)
			}
			entry := logEntry(t, logs.String(), requestID)
			if tc.wantFault {
				// The stub fails the source read, so the fixed class is photo_read.
				if entry == nil || entry["fault"] != "photo_read" || entry["level"] != "ERROR" {
					t.Fatalf("entry=%v, want ERROR with fixed class photo_read", entry)
				}
				return
			}
			if entry != nil && entry["fault"] != nil {
				t.Fatalf("entry=%v, want no fault", entry)
			}
		})
	}
}

// logEntry returns the JSON access-log entry for requestID, or nil.
func logEntry(t *testing.T, logs, requestID string) map[string]any {
	t.Helper()
	var found map[string]any
	for _, line := range strings.Split(strings.TrimSpace(logs), "\n") {
		if line == "" {
			continue
		}
		var entry map[string]any
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatalf("log line %q: %v", line, err)
		}
		if entry["request_id"] == requestID {
			found = entry
		}
	}
	return found
}
