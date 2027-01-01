package main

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

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/bigtcze/tendo/backend/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

// failingPhotoVersions is a household photo source whose read fails.
type failingPhotoVersions struct{ err error }

func (f failingPhotoVersions) PhotoRevisionsByUserIDs(context.Context, []string) (map[string]string, error) {
	return nil, f.err
}

var _ household.PhotoVersionLookup = householdPhotoVersions{}

// accessLogEntry returns the JSON access-log entry for requestID, or nil.
func accessLogEntry(t *testing.T, logs, requestID string) map[string]any {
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

// A failing household photo read records a fixed fault class on the request
// and still returns the error to household, which omits the photo (ADR 0031).
// A client cancel records nothing, but a deadline is a service fault. The
// deadline case uses an already-expired context, so it does not sleep. The
// the error detail never reaches the log.
func TestHouseholdPhotoReadFaultIsRecordedWithoutDetail(t *testing.T) {
	cases := []struct {
		name      string
		err       error
		ctx       func() (context.Context, context.CancelFunc)
		wantFault bool
	}{
		{"read fails", errors.New("dial tcp 10.0.0.5:5432: refused"), func() (context.Context, context.CancelFunc) {
			return context.WithCancel(context.Background())
		}, true},
		{"client cancelled", errors.New("dial tcp 10.0.0.5:5432: refused"), func() (context.Context, context.CancelFunc) {
			ctx, cancel := context.WithCancel(context.Background())
			cancel()
			return ctx, cancel
		}, false},
		{"household budget expired", context.DeadlineExceeded, func() (context.Context, context.CancelFunc) {
			return context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
		}, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var logs bytes.Buffer
			source := householdPhotoVersions{source: failingPhotoVersions{err: tc.err}}
			var gotErr error
			app := httpx.NewAppWithLogger(nil, time.Second, nil, httpx.OriginPolicy{PublicURL: "http://example.test"}, func(r chi.Router) {
				r.Get("/api/v1/households/members", func(w http.ResponseWriter, req *http.Request) {
					_, gotErr = source.PhotoRevisionsByUserIDs(req.Context(), []string{"user-1"})
					w.WriteHeader(http.StatusOK)
				})
			}, slog.New(slog.NewJSONHandler(&logs, nil)))
			ctx, cancel := tc.ctx()
			defer cancel()
			const requestID = "req-household-photo"
			r := httptest.NewRequest(http.MethodGet, "http://example.test/api/v1/households/members", nil).WithContext(ctx)
			r.Header.Set("X-Request-ID", requestID)
			app.ServeHTTP(httptest.NewRecorder(), r)

			if gotErr == nil {
				t.Fatal("wrapper must return the read error so household can omit the photo")
			}
			entry := accessLogEntry(t, logs.String(), requestID)
			if strings.Contains(logs.String(), "10.0.0.5") {
				t.Fatalf("log leaked the provider error detail: %s", logs.String())
			}
			if tc.wantFault {
				if entry == nil || entry["fault"] != "household_photo_version" || entry["level"] != "ERROR" {
					t.Fatalf("entry=%v, want ERROR with fixed class household_photo_version", entry)
				}
				return
			}
			if entry != nil && entry["fault"] != nil {
				t.Fatalf("entry=%v, want no fault", entry)
			}
		})
	}
}
