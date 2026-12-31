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

// ADR 0030: only a successful authentication stamps the account's activity. A
// refused credential stamps nothing, and a failed stamp never refuses.

func TestSuccessfulCookieAuthenticationRecordsActivity(t *testing.T) {
	svc, h, _ := sessionFixture("http://localhost")
	next := h.RequireSession(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	if w := serve(next, getRequest(&http.Cookie{Name: "tendo_session", Value: fakeToken})); w.Code != 204 {
		t.Fatalf("status=%d", w.Code)
	}
	if len(svc.activityCalls) != 1 || svc.activityCalls[0] != svc.principal.UserID {
		t.Fatalf("activity calls=%v, want exactly one for %s", svc.activityCalls, svc.principal.UserID)
	}
}

func TestRefusedCookieRecordsNothing(t *testing.T) {
	svc, h, _ := sessionFixture("http://localhost")
	next := h.RequireSession(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	assertProblem(t, serve(next, getRequest()), 401, "unauthenticated")
	assertProblem(t, serve(next, getRequest(&http.Cookie{Name: "tendo_session", Value: "not-a-real-session-token"})), 401, "unauthenticated")
	if len(svc.activityCalls) != 0 {
		t.Fatalf("refused credentials recorded activity: %v", svc.activityCalls)
	}
}

func TestPostAuthenticationOnboardingRefusalStillCountsActivity(t *testing.T) {
	svc, h, _ := sessionFixture("http://localhost")
	svc.principal.OnboardingRequired = true
	next := h.RequireSession(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	assertProblem(t, serve(next, getRequest(&http.Cookie{Name: "tendo_session", Value: fakeToken})), 403, "onboarding_required")
	if len(svc.activityCalls) != 1 {
		t.Fatalf("post-authentication refusal calls=%v, want the authenticated request to count", svc.activityCalls)
	}
}

func TestFailedActivityWriteDoesNotFailCookieRequest(t *testing.T) {
	svc, h, _ := sessionFixture("http://localhost")
	svc.activityErr = errors.New("write unavailable")
	next := h.RequireSession(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	if w := serve(next, getRequest(&http.Cookie{Name: "tendo_session", Value: fakeToken})); w.Code != 204 {
		t.Fatalf("failed stamp changed the response: status=%d", w.Code)
	}
}

// TestFailedActivityWriteIsRecordedAsFixedFault drives the real access-log
// wrapper, because RecordFault only sets a slot the wrapper installs.
func TestFailedActivityWriteIsRecordedAsFixedFault(t *testing.T) {
	svc, h, _ := sessionFixture("http://localhost")
	svc.activityErr = errors.New("write unavailable")
	var logs bytes.Buffer
	app := httpx.NewAppWithLogger(nil, time.Second, nil, httpx.OriginPolicy{PublicURL: "http://example.test"}, func(r chi.Router) {
		r.Get("/api/v1/session", h.get)
	}, slog.New(slog.NewJSONHandler(&logs, nil)))
	r := httptest.NewRequest(http.MethodGet, "http://example.test/api/v1/session", nil)
	r.Header.Set("X-Request-ID", "req-activity-fault")
	r.AddCookie(&http.Cookie{Name: "tendo_session", Value: fakeToken})
	w := httptest.NewRecorder()
	app.ServeHTTP(w, r)
	if w.Code != 200 {
		t.Fatalf("status=%d; a failed stamp must not change the response", w.Code)
	}
	var found map[string]any
	for _, line := range strings.Split(strings.TrimSpace(logs.String()), "\n") {
		var entry map[string]any
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			t.Fatalf("log line %q: %v", line, err)
		}
		if entry["request_id"] == "req-activity-fault" {
			found = entry
		}
	}
	if found == nil || found["level"] != "ERROR" || found["fault"] != "account_activity" {
		t.Fatalf("fault entry=%v; want ERROR with fixed class account_activity", found)
	}
}

// A client that disconnects is not a service fault, so no fault is recorded.
func TestCancelledClientDoesNotRecordFault(t *testing.T) {
	svc, h, _ := sessionFixture("http://localhost")
	svc.activityErr = context.Canceled
	var logs bytes.Buffer
	app := httpx.NewAppWithLogger(nil, time.Second, nil, httpx.OriginPolicy{PublicURL: "http://example.test"}, func(r chi.Router) {
		r.Get("/api/v1/session", h.get)
	}, slog.New(slog.NewJSONHandler(&logs, nil)))
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	r := httptest.NewRequest(http.MethodGet, "http://example.test/api/v1/session", nil).WithContext(ctx)
	r.AddCookie(&http.Cookie{Name: "tendo_session", Value: fakeToken})
	app.ServeHTTP(httptest.NewRecorder(), r)
	if strings.Contains(logs.String(), "account_activity") {
		t.Fatalf("cancelled client recorded a fault: %s", logs.String())
	}
}

func TestSuccessfulMCPAuthenticationRecordsActivity(t *testing.T) {
	verifier := &fakeMCPVerifier{enabled: true, access: map[string]identity.MCPAccess{testMCPToken: readAccess("grant-activity")}}
	e := newTestEndpoint(t, verifier)
	w := serveMCP(e, http.MethodPost, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, map[string]string{
		"Authorization": "Bearer " + testMCPToken, "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": mcpTestNegotiated,
	})
	if w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body)
	}
	if len(verifier.activityCalls) != 1 || verifier.activityCalls[0] != testMCPUser {
		t.Fatalf("MCP activity calls=%v, want one for %s", verifier.activityCalls, testMCPUser)
	}
}

func TestRefusedMCPBearerRecordsNothing(t *testing.T) {
	verifier := &fakeMCPVerifier{enabled: true, access: map[string]identity.MCPAccess{}}
	e := newTestEndpoint(t, verifier)
	w := serveMCP(e, http.MethodPost, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, map[string]string{
		"Authorization": "Bearer " + testMCPToken, "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": mcpTestNegotiated,
	})
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("status=%d body=%s; want 401", w.Code, w.Body)
	}
	if len(verifier.activityCalls) != 0 {
		t.Fatalf("refused bearer recorded activity: %v", verifier.activityCalls)
	}
}
