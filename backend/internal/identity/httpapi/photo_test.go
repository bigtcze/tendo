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

const (
	photoActor  = "11111111-1111-4111-8111-111111111111"
	photoTarget = "22222222-2222-4222-8222-222222222222"
)

type fakePhotoSource struct {
	photo identity.OIDCPhoto
	found bool
	err   error
}

func (f fakePhotoSource) PhotoByUserID(context.Context, string) (identity.OIDCPhoto, bool, error) {
	return f.photo, f.found, f.err
}

type fakePhotoViewers struct {
	visible bool
	err     error
}

func (f fakePhotoViewers) MayViewPhoto(context.Context, string, string) (bool, error) {
	return f.visible, f.err
}

type fakePhotoFetcher struct {
	body []byte
	err  error
}

func (f fakePhotoFetcher) Fetch(context.Context, string) ([]byte, error) { return f.body, f.err }

// pngBytes is a minimal valid PNG signature, which http.DetectContentType sniffs as image/png.
var pngBytes = []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")

// servePhoto runs the photo handler for actor against target. The session
// middleware is bypassed: the principal is set directly, as RequireSession would.
func servePhoto(t *testing.T, h *PhotoHandler, actor, target string) *httptest.ResponseRecorder {
	t.Helper()
	r := chi.NewRouter()
	r.Get("/api/v1/users/{userId}/photo", func(w http.ResponseWriter, req *http.Request) {
		ctx := context.WithValue(req.Context(), principalKey{}, identity.Principal{UserID: actor})
		h.get(w, req.WithContext(ctx))
	})
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/v1/users/"+target+"/photo", nil))
	return rec
}

func TestPhotoEndpointServesVisibleImageWithHeaders(t *testing.T) {
	h := NewPhotos(nil,
		fakePhotoSource{photo: identity.OIDCPhoto{URL: "https://cdn.example.com/a.png", Revision: "r"}, found: true},
		fakePhotoViewers{visible: true},
		fakePhotoFetcher{body: pngBytes})
	rec := servePhoto(t, h, photoActor, photoTarget)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "image/png" {
		t.Fatalf("Content-Type = %q, want image/png", ct)
	}
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" || rec.Header().Get("Cache-Control") != "private, max-age=86400" {
		t.Fatalf("headers = %v", rec.Header())
	}
}

// TestPhotoEndpointAnswersNotFoundForEveryRefusal checks that a hidden account,
// a missing photo, a failed fetch, a viewer error and a non-image body all get
// the same 404 status and the same problem body.
func TestPhotoEndpointAnswersNotFoundForEveryRefusal(t *testing.T) {
	const wantBody = "{\"code\":\"not_found\",\"status\":404,\"title\":\"Not Found\",\"type\":\"about:blank\"}\n"
	photo := identity.OIDCPhoto{URL: "https://cdn.example.com/a.png", Revision: "r"}
	cases := map[string]*PhotoHandler{
		"not visible":     NewPhotos(nil, fakePhotoSource{photo: photo, found: true}, fakePhotoViewers{visible: false}, fakePhotoFetcher{body: pngBytes}),
		"viewer error":    NewPhotos(nil, fakePhotoSource{photo: photo, found: true}, fakePhotoViewers{err: errors.New("db")}, fakePhotoFetcher{body: pngBytes}),
		"no photo":        NewPhotos(nil, fakePhotoSource{found: false}, fakePhotoViewers{visible: true}, fakePhotoFetcher{body: pngBytes}),
		"fetch failed":    NewPhotos(nil, fakePhotoSource{photo: photo, found: true}, fakePhotoViewers{visible: true}, fakePhotoFetcher{err: errors.New("refused")}),
		"not an image":    NewPhotos(nil, fakePhotoSource{photo: photo, found: true}, fakePhotoViewers{visible: true}, fakePhotoFetcher{body: []byte("<html>")}),
		"svg is not sent": NewPhotos(nil, fakePhotoSource{photo: photo, found: true}, fakePhotoViewers{visible: true}, fakePhotoFetcher{body: []byte("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>")}),
		"oidc disabled":   NewPhotos(nil, nil, nil, nil),
	}
	for name, h := range cases {
		t.Run(name, func(t *testing.T) {
			rec := servePhoto(t, h, photoActor, photoTarget)
			if rec.Code != http.StatusNotFound {
				t.Fatalf("status = %d, want 404", rec.Code)
			}
			if got := rec.Body.String(); got != wantBody {
				t.Fatalf("body = %q, want %q", got, wantBody)
			}
		})
	}
}

// servePhotoLogged runs the photo handler through the real access-log wrapper,
// so a RecordFault call is visible in the log. It returns the status and the
// log entry for requestID, or nil.
func servePhotoLogged(t *testing.T, h *PhotoHandler, ctx context.Context, requestID string) (int, map[string]any) {
	t.Helper()
	var logs bytes.Buffer
	app := httpx.NewAppWithLogger(nil, time.Second, nil, httpx.OriginPolicy{PublicURL: "http://example.test"}, func(r chi.Router) {
		r.Get("/api/v1/users/{userId}/photo", func(w http.ResponseWriter, req *http.Request) {
			authed := context.WithValue(req.Context(), principalKey{}, identity.Principal{UserID: photoActor})
			h.get(w, req.WithContext(authed))
		})
	}, slog.New(slog.NewJSONHandler(&logs, nil)))
	r := httptest.NewRequest(http.MethodGet, "http://example.test/api/v1/users/"+photoTarget+"/photo", nil).WithContext(ctx)
	r.Header.Set("X-Request-ID", requestID)
	w := httptest.NewRecorder()
	app.ServeHTTP(w, r)
	if strings.Contains(logs.String(), "cdn.example.com") {
		t.Fatalf("log leaked the picture URL: %s", logs.String())
	}
	return w.Code, logEntry(t, logs.String(), requestID)
}

// logEntry returns the JSON access-log entry for requestID, or nil. The log is
// one JSON object per line; a line that does not parse fails the test.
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

// liveContext is a context that is neither cancelled nor expired.
func liveContext() (context.Context, context.CancelFunc) {
	return context.WithCancel(context.Background())
}

// cancelledContext is a context the client has cancelled (context.Canceled).
func cancelledContext() (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	return ctx, cancel
}

// expiredContext is a context whose deadline has already passed, so a timeout
// case needs no sleep (context.DeadlineExceeded).
func expiredContext() (context.Context, context.CancelFunc) {
	return context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
}

// A real source error records a fixed fault class and still answers 404. A
// refusal and a cancelled client record nothing, and a deadline is a service
// fault. The cancelled row uses a non-Canceled stub error, so only ctx.Err()
// decides whether the fault is recorded.
func TestPhotoFaultIsRecordedWithoutURLOrProviderDetail(t *testing.T) {
	photo := identity.OIDCPhoto{URL: "https://cdn.example.com/a.png", Revision: "r"}
	cases := []struct {
		name      string
		handler   *PhotoHandler
		ctx       func() (context.Context, context.CancelFunc)
		wantFault string
	}{
		{"source read fails", NewPhotos(nil, fakePhotoSource{err: errors.New("db down")}, fakePhotoViewers{visible: true}, fakePhotoFetcher{body: pngBytes}), liveContext, "photo_read"},
		{"deadline expired", NewPhotos(nil, fakePhotoSource{err: context.DeadlineExceeded}, fakePhotoViewers{visible: true}, fakePhotoFetcher{body: pngBytes}), expiredContext, "photo_read"},
		{"fetch transport fails", NewPhotos(nil, fakePhotoSource{photo: photo, found: true}, fakePhotoViewers{visible: true}, fakePhotoFetcher{err: errors.New("dial tcp 203.0.113.9: timeout")}), liveContext, "photo_fetch"},
		{"fetch refused by policy", NewPhotos(nil, fakePhotoSource{photo: photo, found: true}, fakePhotoViewers{visible: true}, fakePhotoFetcher{err: identity.ErrPictureRefused}), liveContext, ""},
		{"no photo stored", NewPhotos(nil, fakePhotoSource{found: false}, fakePhotoViewers{visible: true}, fakePhotoFetcher{body: pngBytes}), liveContext, ""},
		{"client cancelled", NewPhotos(nil, fakePhotoSource{err: errors.New("db down")}, fakePhotoViewers{visible: true}, fakePhotoFetcher{body: pngBytes}), cancelledContext, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			requestID := "req-photo-" + strings.ReplaceAll(tc.name, " ", "-")
			ctx, cancel := tc.ctx()
			defer cancel()
			status, entry := servePhotoLogged(t, tc.handler, ctx, requestID)
			if status != http.StatusNotFound {
				t.Fatalf("status = %d, want 404", status)
			}
			if tc.wantFault == "" {
				if entry != nil && entry["fault"] != nil {
					t.Fatalf("entry=%v, want no fault", entry)
				}
				return
			}
			if entry == nil || entry["level"] != "ERROR" || entry["fault"] != tc.wantFault {
				t.Fatalf("entry=%v, want ERROR with fixed class %s", entry, tc.wantFault)
			}
		})
	}
}
