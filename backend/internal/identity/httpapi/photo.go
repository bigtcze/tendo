package httpapi

import (
	"context"
	"net/http"

	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/bigtcze/tendo/backend/internal/platform/ids"
	"github.com/go-chi/chi/v5"
)

// PhotoSource reads one account's stored SSO photo. It does no network I/O.
type PhotoSource interface {
	PhotoByUserID(ctx context.Context, userID string) (identity.OIDCPhoto, bool, error)
}

// PhotoViewers decides whether the actor may see the target account's photo.
// The household module owns the rule.
type PhotoViewers interface {
	MayViewPhoto(ctx context.Context, actorID, targetID string) (bool, error)
}

// PhotoFetcher fetches a stored picture URL on demand under the SSRF and size
// policy of the OIDC provider package.
type PhotoFetcher interface {
	Fetch(ctx context.Context, picture string) ([]byte, error)
}

// PhotoHandler serves GET /api/v1/users/{userId}/photo (ADR 0031). Every refusal
// and every failure answers the same 404, so existence is not revealed.
type PhotoHandler struct {
	sessions *SessionHandler
	source   PhotoSource
	viewers  PhotoViewers
	fetcher  PhotoFetcher
}

// NewPhotos wires the photo endpoint. A nil source, viewer or fetcher makes every
// request answer 404, which is the answer for an installation without OIDC.
func NewPhotos(sessions *SessionHandler, source PhotoSource, viewers PhotoViewers, fetcher PhotoFetcher) *PhotoHandler {
	return &PhotoHandler{sessions: sessions, source: source, viewers: viewers, fetcher: fetcher}
}

// Register mounts the photo route behind the session middleware.
func (h *PhotoHandler) Register(r chi.Router) {
	r.With(h.sessions.RequireSession).Get("/api/v1/users/{userId}/photo", h.get)
}

// photoTypes is the only set of image types the server serves, by sniffed type.
var photoTypes = map[string]bool{"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true}

func (h *PhotoHandler) get(w http.ResponseWriter, r *http.Request) {
	actor, ok := PrincipalFromContext(r.Context())
	if !ok {
		problem(w, http.StatusUnauthorized, "unauthenticated")
		return
	}
	body, contentType, ok := h.photo(r.Context(), actor.UserID, chi.URLParam(r, "userId"))
	if !ok {
		problem(w, http.StatusNotFound, "not_found")
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=86400")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

// photo resolves the photo only when it is visible, stored, fetchable and an
// allowed image type. No database connection is held while the picture is fetched.
func (h *PhotoHandler) photo(ctx context.Context, actorID, targetID string) ([]byte, string, bool) {
	if h.source == nil || h.viewers == nil || h.fetcher == nil || !ids.IsCanonicalUUID(targetID) {
		return nil, "", false
	}
	visible, err := h.viewers.MayViewPhoto(ctx, actorID, targetID)
	if err != nil || !visible {
		return nil, "", false
	}
	stored, found, err := h.source.PhotoByUserID(ctx, targetID)
	if err != nil || !found {
		return nil, "", false
	}
	body, err := h.fetcher.Fetch(ctx, stored.URL)
	if err != nil {
		return nil, "", false
	}
	contentType := http.DetectContentType(body)
	if !photoTypes[contentType] {
		return nil, "", false
	}
	return body, contentType, true
}
