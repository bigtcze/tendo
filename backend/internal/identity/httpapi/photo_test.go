package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/bigtcze/tendo/backend/internal/identity"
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

// TestPhotoEndpointAnswersNotFoundForEveryRefusal proves that a hidden account,
// a missing photo, a failed fetch and a non-image body are indistinguishable.
func TestPhotoEndpointAnswersNotFoundForEveryRefusal(t *testing.T) {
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
			if rec := servePhoto(t, h, photoActor, photoTarget); rec.Code != http.StatusNotFound {
				t.Fatalf("status = %d, want 404", rec.Code)
			}
		})
	}
}
