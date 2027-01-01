package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/bigtcze/tendo/backend/internal/identity"
)

type fakePhotoRevisions map[string]string

func (f fakePhotoRevisions) PhotoRevisionsByUserIDs(_ context.Context, ids []string) (map[string]string, error) {
	out := map[string]string{}
	for _, id := range ids {
		if revision, ok := f[id]; ok {
			out[id] = revision
		}
	}
	return out, nil
}

// TestOIDCPendingSessionCarriesPhotoVersion proves that a session finished
// through a pending continuation, including the SSO invitation path, reports
// the account's photoVersion exactly as a direct session read does.
func TestOIDCPendingSessionCarriesPhotoVersion(t *testing.T) {
	const revision = "0123456789abcdef0123456789abcdef"
	expires := time.Now().Add(time.Hour).UTC().Truncate(time.Second)
	fake := &oidcHTTPFake{pendingAccount: identity.OIDCPendingAccountResult{
		Session:    identity.Session{Token: fakeToken, Principal: identity.Principal{UserID: "jit-1", Login: "member-abcdefgh"}, ExpiresAt: expires},
		Invitation: identity.OIDCInvitationAccepted,
	}}
	r := chi.NewRouter()
	session := NewSession(&fakeSessionService{}, oidcTestPublicURL).WithPhotoVersions(fakePhotoRevisions{"jit-1": revision})
	session.Register(r)
	NewOIDC(fake, session, oidcTestPublicURL).Register(r)

	w := pendingRequest(t, r, http.MethodPost, "/api/v1/auth/oidc/pending/account", "", map[string]string{"Origin": oidcTestPublicURL}, &http.Cookie{Name: "tendo_oidc_pending", Value: fakeToken})
	if w.Code != http.StatusCreated {
		t.Fatalf("status=%d body=%s", w.Code, w.Body)
	}
	var body struct {
		Session struct {
			PhotoVersion string `json:"photoVersion"`
		} `json:"session"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Session.PhotoVersion != revision {
		t.Fatalf("pending session photoVersion=%q, want %q (body=%s)", body.Session.PhotoVersion, revision, w.Body)
	}
}
