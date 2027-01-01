package httpapi

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
)

// failingRevisions is a session photo source whose read fails with err.
type failingRevisions struct{ err error }

func (f failingRevisions) PhotoRevisionsByUserIDs(context.Context, []string) (map[string]string, error) {
	return nil, f.err
}

// TestSessionPhotoVersionFaultRespectsCancelAndDeadline pins the rule for the
// session photo lookup: a deadline is a service fault and is recorded; a
// client cancel is not, even when the stub returns a non-Canceled error. The
// answer is an omitted photoVersion either way.
func TestSessionPhotoVersionFaultRespectsCancelAndDeadline(t *testing.T) {
	cases := []struct {
		name      string
		err       error
		ctx       func() (context.Context, context.CancelFunc)
		wantFault bool
	}{
		{"read fails", errors.New("db down"), liveContext, true},
		{"deadline expired", context.DeadlineExceeded, expiredContext, true},
		{"client cancelled", errors.New("db down"), cancelledContext, false},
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
