package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/identity"
)

// The installation policy and audit routes (ADR 0023). These tests drive the
// real handlers through the session-only route wiring and assert the command
// inputs, the answer contract and the refusals that stop a command from running.

const installationBody = `{"enabled":true,"defaultAccountEnabled":false,"defaultMaxScopes":["tendo:read"]}`

// TestInstallationPolicyReadShapeAndActor: an administrator reads the terms with
// the version as the ETag, the operator switch is reported read-only, and the
// command runs for the signed-in administrator.
func TestInstallationPolicyReadShapeAndActor(t *testing.T) {
	svc := &fakeMCPPolicyService{instOut: identity.MCPInstallationView{
		Enabled: true, OperatorEnabled: true, DefaultAccountEnabled: false,
		DefaultMaxScopes: []string{"tendo:read"}, Version: 5,
	}}
	w := policyServe(policyRouter(svc, signedIn()), policyCall{method: http.MethodGet, target: mcpInstallationPolicyPath, cookie: sessionCookieHeader})
	if w.Code != http.StatusOK || w.Header().Get("ETag") != `"5"` {
		t.Fatalf("status=%d etag=%q body=%s", w.Code, w.Header().Get("ETag"), w.Body)
	}
	if svc.instActor != "user-1" || svc.instReadCalls != 1 {
		t.Fatalf("actor=%q reads=%d, want the signed-in administrator once", svc.instActor, svc.instReadCalls)
	}
	assertPolicyShape(t, w.Body.String(), map[string]string{
		"enabled": "true", "operatorEnabled": "true", "defaultAccountEnabled": "false",
		"defaultMaxScopes": `["tendo:read"]`,
	})
}

// TestInstallationPolicyReadFaultNeverServesDefaults: a failed or missing
// installation row is the generic 503. The read never answers with a made-up
// default policy, and the driver text does not reach the body.
func TestInstallationPolicyReadFaultNeverServesDefaults(t *testing.T) {
	for _, err := range []error{identity.ErrMCPInstallationMissing, errors.New("pq: connection refused at 10.0.0.9")} {
		svc := &fakeMCPPolicyService{instReadErr: err}
		w := policyServe(policyRouter(svc, signedIn()), policyCall{method: http.MethodGet, target: mcpInstallationPolicyPath, cookie: sessionCookieHeader})
		assertProblem(t, w, http.StatusServiceUnavailable, "unavailable")
		if w.Header().Get("ETag") != "" || strings.Contains(w.Body.String(), "10.0.0.9") {
			t.Fatalf("fault answered with a policy or leaked driver text: etag=%q body=%s", w.Header().Get("ETag"), w.Body)
		}
	}
}

// TestInstallationPolicyUpdateForwardsTermsAndVersion: the full replacement
// reaches the command with the If-Match version, and the answer carries the new
// version as the ETag and the stored terms as the body.
func TestInstallationPolicyUpdateForwardsTermsAndVersion(t *testing.T) {
	svc := &fakeMCPPolicyService{instUpdOut: identity.MCPInstallationView{
		Enabled: false, OperatorEnabled: true, DefaultAccountEnabled: true,
		DefaultMaxScopes: []string{"tendo:read", "tendo:write"}, Version: 8,
	}}
	c := policyCall{
		method: http.MethodPut, target: mcpInstallationPolicyPath,
		body:    `{"enabled":false,"defaultAccountEnabled":true,"defaultMaxScopes":["tendo:read","tendo:write"]}`,
		ifMatch: `"7"`, contentType: policyJSON, cookie: sessionCookieHeader,
	}
	w := policyServe(policyRouter(svc, signedIn()), c)
	if w.Code != http.StatusOK || w.Header().Get("ETag") != `"8"` || svc.instUpdExpect != 7 {
		t.Fatalf("status=%d etag=%q expected=%d body=%s", w.Code, w.Header().Get("ETag"), svc.instUpdExpect, w.Body)
	}
	in := svc.instUpdIn
	if in.Enabled || !in.DefaultAccountEnabled || strings.Join(in.DefaultMaxScopes, ",") != "tendo:read,tendo:write" {
		t.Fatalf("change=%+v", in)
	}
	assertPolicyShape(t, w.Body.String(), map[string]string{
		"enabled": "false", "operatorEnabled": "true", "defaultAccountEnabled": "true",
		"defaultMaxScopes": `["tendo:read","tendo:write"]`,
	})
}

// TestInstallationPolicyUpdateRefusesBeforeCommand: a missing or weak If-Match
// and a wrong content type are refused before the command runs, so a stale or
// unannounced write never changes the installation.
func TestInstallationPolicyUpdateRefusesBeforeCommand(t *testing.T) {
	for _, tc := range []struct {
		name        string
		ifMatch     string
		setMatch    bool
		contentType string
		status      int
		code        string
	}{
		{"missing If-Match", "", false, policyJSON, http.StatusPreconditionRequired, "precondition_required"},
		{"weak If-Match", `W/"7"`, true, policyJSON, http.StatusPreconditionFailed, "precondition_failed"},
		{"wrong content type", `"7"`, true, "text/plain", http.StatusUnsupportedMediaType, "unsupported_media_type"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc := &fakeMCPPolicyService{}
			c := policyCall{method: http.MethodPut, target: mcpInstallationPolicyPath, body: installationBody, contentType: tc.contentType, cookie: sessionCookieHeader}
			if tc.setMatch {
				c.ifMatch = tc.ifMatch
			}
			assertProblem(t, policyServe(policyRouter(svc, signedIn()), c), tc.status, tc.code)
			if svc.instUpdCalls != 0 {
				t.Fatal("the installation command ran without a strong If-Match and JSON body")
			}
		})
	}
}

// TestInstallationPolicyUpdateInvalidBodiesNeverCommit: a body that is not
// exactly the three declared terms is a 400 and never reaches the command. A
// read-only operator switch in the body is refused as well.
func TestInstallationPolicyUpdateInvalidBodiesNeverCommit(t *testing.T) {
	for _, body := range []string{
		`{"enabled":true,"defaultAccountEnabled":false}`,
		`{"enabled":null,"defaultAccountEnabled":false,"defaultMaxScopes":["tendo:read"]}`,
		`{"enabled":true,"defaultAccountEnabled":false,"defaultMaxScopes":null}`,
		`{"enabled":"true","defaultAccountEnabled":false,"defaultMaxScopes":["tendo:read"]}`,
		`{"enabled":true,"enabled":false,"defaultAccountEnabled":false,"defaultMaxScopes":["tendo:read"]}`,
		`{"enabled":true,"defaultAccountEnabled":false,"defaultMaxScopes":["tendo:read"],"operatorEnabled":true}`,
	} {
		svc := &fakeMCPPolicyService{}
		c := policyCall{method: http.MethodPut, target: mcpInstallationPolicyPath, body: body, ifMatch: `"7"`, contentType: policyJSON, cookie: sessionCookieHeader}
		assertProblem(t, policyServe(policyRouter(svc, signedIn()), c), http.StatusBadRequest, "invalid_request")
		if svc.instUpdCalls != 0 {
			t.Fatalf("body %s reached the installation command", body)
		}
	}
}

// TestInstallationPolicyUpdateErrorMapping: a stale version is 412, a rejected
// scope is the named 422, and any other failure is the generic 503 with no
// driver text.
func TestInstallationPolicyUpdateErrorMapping(t *testing.T) {
	for _, tc := range []struct {
		name   string
		err    error
		status int
		code   string
		field  string
	}{
		{"stale version", identity.ErrMCPPolicyPreconditionFailed, http.StatusPreconditionFailed, "precondition_failed", ""},
		{"invalid scope", &identity.ValidationError{Field: "defaultMaxScopes", Code: "invalid_value"}, http.StatusUnprocessableEntity, "invalid_value", "defaultMaxScopes"},
		{"fault", errors.New("pq: connection refused at 10.0.0.9"), http.StatusServiceUnavailable, "unavailable", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc := &fakeMCPPolicyService{instUpdErr: tc.err}
			c := policyCall{method: http.MethodPut, target: mcpInstallationPolicyPath, body: installationBody, ifMatch: `"7"`, contentType: policyJSON, cookie: sessionCookieHeader}
			w := policyServe(policyRouter(svc, signedIn()), c)
			assertProblem(t, w, tc.status, tc.code)
			if tc.field != "" && !strings.Contains(w.Body.String(), `"field":"`+tc.field+`"`) {
				t.Fatalf("problem does not name the field %q: %s", tc.field, w.Body)
			}
			if strings.Contains(w.Body.String(), "10.0.0.9") {
				t.Fatalf("driver text leaked: %s", w.Body)
			}
		})
	}
}

// TestPolicyEventsPageContract: the limit and cursor reach the audit command, a
// page with more rows names the next cursor, and the last page answers null.
func TestPolicyEventsPageContract(t *testing.T) {
	const cursorIn = "p1AAAAAAAAAAAAAAAAAAAAAA"
	svc := &fakeMCPPolicyService{eventsOut: identity.MCPPolicyEventList{
		NextCursor: cursorIn,
		Items: []identity.MCPPolicyEvent{{
			ID: "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b70", Kind: identity.MCPPolicyEventInstallation,
			ActorUserID: "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b63", OccurredAt: time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC),
		}},
	}}
	w := policyServe(policyRouter(svc, signedIn()), policyCall{method: http.MethodGet, target: mcpPolicyEventsPath + "?limit=25&cursor=" + cursorIn, cookie: sessionCookieHeader})
	if w.Code != http.StatusOK || svc.eventsLimit != 25 || svc.eventsCursor != cursorIn {
		t.Fatalf("status=%d limit=%d cursor=%q body=%s", w.Code, svc.eventsLimit, svc.eventsCursor, w.Body)
	}
	var page struct {
		Items      []json.RawMessage `json:"items"`
		NextCursor *string           `json:"nextCursor"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil || len(page.Items) != 1 || page.NextCursor == nil || *page.NextCursor != cursorIn {
		t.Fatalf("page=%+v err=%v body=%s; want one item and the next cursor", page, err, w.Body)
	}

	svc = &fakeMCPPolicyService{}
	w = policyServe(policyRouter(svc, signedIn()), policyCall{method: http.MethodGet, target: mcpPolicyEventsPath, cookie: sessionCookieHeader})
	assertPolicyShape(t, w.Body.String(), map[string]string{"items": "[]", "nextCursor": "null"})
}

// TestPolicyEventsRefusesMalformedQueryBeforeTheCommand: a limit outside 1 to
// 100, an empty or repeated cursor and a non-numeric limit are the 400
// invalid_query naming the parameter, and the audit command never runs.
func TestPolicyEventsRefusesMalformedQueryBeforeTheCommand(t *testing.T) {
	for _, tc := range []struct{ query, parameter string }{
		{"limit=0", "limit"},
		{"limit=101", "limit"},
		{"limit=abc", "limit"},
		{"cursor=", "cursor"},
		{"cursor=a&cursor=b", "cursor"},
	} {
		svc := &fakeMCPPolicyService{}
		w := policyServe(policyRouter(svc, signedIn()), policyCall{method: http.MethodGet, target: mcpPolicyEventsPath + "?" + tc.query, cookie: sessionCookieHeader})
		assertProblem(t, w, http.StatusBadRequest, "invalid_query")
		if !strings.Contains(w.Body.String(), `"parameter":"`+tc.parameter+`"`) {
			t.Fatalf("%s: problem does not name %q: %s", tc.query, tc.parameter, w.Body)
		}
		if svc.eventsCalls != 0 {
			t.Fatalf("%s reached the audit command", tc.query)
		}
	}
}

// TestPolicyEventsUndecodableCursorIsInvalidQuery: a cursor the service cannot
// decode is answered as the 400 invalid_query naming the cursor, not as a server
// fault.
func TestPolicyEventsUndecodableCursorIsInvalidQuery(t *testing.T) {
	svc := &fakeMCPPolicyService{eventsErr: identity.ErrMCPInvalidCursor}
	w := policyServe(policyRouter(svc, signedIn()), policyCall{method: http.MethodGet, target: mcpPolicyEventsPath + "?cursor=g1AAAAAAAAAAAAAAAAAAAAAA", cookie: sessionCookieHeader})
	assertProblem(t, w, http.StatusBadRequest, "invalid_query")
	if !strings.Contains(w.Body.String(), `"parameter":"cursor"`) {
		t.Fatalf("body=%s, want the cursor parameter named", w.Body)
	}
}

// TestPolicyEventScopeListsSerializeEmptyArrays pins the serialized audit event
// the contract validates (#942 finding 2): a household or personal event that
// sets nothing to allow, or nothing to deny, reports an empty array, never null
// and never an omitted key, and the rest of the event keeps its shape. The
// schema test in api/check-contract.test.mjs validates these bodies.
func TestPolicyEventScopeListsSerializeEmptyArrays(t *testing.T) {
	cases := []struct {
		name            string
		event           identity.MCPPolicyEvent
		allowed, denied string
	}{
		{"household allows nothing, denies both", identity.MCPPolicyEvent{
			ID: "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b70", Kind: identity.MCPPolicyEventHousehold,
			ActorUserID: "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b63", HouseholdID: permHouseholdHTTP,
			DeniedScopes: []string{"tendo:read", "tendo:write"}, OccurredAt: time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC),
		}, `[]`, `["tendo:read","tendo:write"]`},
		{"personal allows read, denies nothing", identity.MCPPolicyEvent{
			ID: "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b71", Kind: identity.MCPPolicyEventUser,
			ActorUserID: "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b63", TargetUserID: "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b63",
			AllowedScopes: []string{"tendo:read"}, OccurredAt: time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC),
		}, `["tendo:read"]`, `[]`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			body, err := json.Marshal(mcpPolicyEventJSON(tc.event))
			if err != nil {
				t.Fatal(err)
			}
			var got map[string]json.RawMessage
			if err := json.Unmarshal(body, &got); err != nil {
				t.Fatal(err)
			}
			if string(got["allowedScopes"]) != tc.allowed || string(got["deniedScopes"]) != tc.denied {
				t.Fatalf("allowedScopes=%s deniedScopes=%s, want %s and %s; body %s",
					got["allowedScopes"], got["deniedScopes"], tc.allowed, tc.denied, body)
			}
		})
	}
}
