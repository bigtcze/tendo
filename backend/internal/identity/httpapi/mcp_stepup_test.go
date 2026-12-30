package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/bigtcze/tendo/backend/internal/identity"
)

// Step-up tests (#457 slice B3). The front answers 403 insufficient_scope only
// for a tools/call request naming a registered tool whose scope the policy
// allows and the grant lacks; everything else reaches the scope middleware.

const stepUpResource = `resource_metadata="https://tendo.test/.well-known/oauth-protected-resource/mcp"`

func stepUpEndpoint(t *testing.T, access identity.MCPAccess) *MCPEndpoint {
	t.Helper()
	verifier := &fakeMCPVerifier{enabled: true, access: map[string]identity.MCPAccess{testMCPToken: access}}
	return newTestEndpoint(t, verifier,
		noopTool("read_tool", identity.MCPScopeRead),
		writeNoopTool("write_tool", identity.MCPScopeWrite))
}

func writeNoopTool(name, scope string) MCPTool {
	tool := noopTool(name, scope)
	tool.Tool.Annotations.ReadOnlyHint = false
	return tool
}

// access is a grant holding scopes on an account whose instance default allows
// allowed and whose owner has both scopes on. It has no household, so the
// token-level union decides, as before.
func access(scopes, allowed []string) identity.MCPAccess {
	return identity.MCPAccess{GrantID: "g1", UserID: testMCPUser, ClientID: "client", Scopes: scopes, Policy: identity.MCPPolicyRecord{
		InstallationFound: true, InstallationEnabled: true, DefaultAccountEnabled: true, DefaultMaxScopes: allowed,
		AccountFound: true, UserEnabled: true, UserScopes: []string{identity.MCPScopeRead, identity.MCPScopeWrite},
	}}
}

func postMCP(e *MCPEndpoint, body string) *httptest.ResponseRecorder {
	return serveMCP(e, http.MethodPost, body, map[string]string{
		"Authorization": "Bearer " + testMCPToken, "MCP-Protocol-Version": mcpTestNegotiated,
		"Accept": "application/json, text/event-stream", "Content-Type": "application/json",
	})
}

func callBody(params string) string {
	return `{"jsonrpc":"2.0","id":9,"method":"tools/call","params":` + params + `}`
}

// isToolRefusal reports whether the answer is the scope middleware's tool error.
func isToolRefusal(w *httptest.ResponseRecorder) bool {
	if w.Code != http.StatusOK {
		return false
	}
	var reply struct {
		Result struct {
			IsError bool `json:"isError"`
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if json.Unmarshal(w.Body.Bytes(), &reply) != nil || !reply.Result.IsError || len(reply.Result.Content) != 1 {
		return false
	}
	return reply.Result.Content[0].Text == "the token does not grant the scope this tool requires"
}

func TestMCPStepUpNamesTheHeldAndTheMissingAllowedScope(t *testing.T) {
	read, write := identity.MCPScopeRead, identity.MCPScopeWrite
	both := []string{read, write}
	cases := map[string]struct {
		held []string
		tool string
		want string
	}{
		"write-only grant calls a read tool": {[]string{write}, "read_tool", "tendo:read tendo:write"},
		"read-only grant calls a write tool": {[]string{read}, "write_tool", "tendo:read tendo:write"},
	}
	for name, tc := range cases {
		e := stepUpEndpoint(t, access(tc.held, both))
		w := postMCP(e, callBody(`{"name":"`+tc.tool+`","arguments":{}}`))
		want := `Bearer error="insufficient_scope", scope="` + tc.want + `", ` + stepUpResource
		if w.Code != http.StatusForbidden || w.Header().Get("WWW-Authenticate") != want {
			t.Fatalf("%s: status=%d challenge=%q body=%s", name, w.Code, w.Header().Get("WWW-Authenticate"), w.Body)
		}
		var body map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &body)
		if body["error"] != "insufficient_scope" || strings.Contains(w.Body.String(), tc.tool) || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: body=%s cache=%q", name, w.Body, w.Header().Get("Cache-Control"))
		}
	}
}

// A scope the policy does not allow is never challenged: the call reaches the
// middleware and gets the fixed tool error result.
func TestMCPStepUpIsNeverSentForAScopeThePolicyRefuses(t *testing.T) {
	read, write := identity.MCPScopeRead, identity.MCPScopeWrite
	cases := map[string]struct {
		held, allowed []string
		tool          string
	}{
		"read-only policy, write tool": {[]string{read}, []string{read}, "write_tool"},
		"write-only policy, read tool": {[]string{write}, []string{write}, "read_tool"},
		"empty allowed (defence)":      {[]string{read}, nil, "write_tool"},
	}
	for name, tc := range cases {
		e := stepUpEndpoint(t, access(tc.held, tc.allowed))
		w := postMCP(e, callBody(`{"name":"`+tc.tool+`","arguments":{}}`))
		if !isToolRefusal(w) {
			t.Fatalf("%s: status=%d body=%s; want the tool error result", name, w.Code, w.Body)
		}
	}
}

// householdAccess is a grant that holds nothing, on an account whose instance
// default allows only tendo:write (so tendo:read is refused by the instance),
// with one household level per entry. Each entry names the household's explicit
// tendo:read value.
func householdAccess(levels map[string]bool) identity.MCPAccess {
	a := access(nil, []string{identity.MCPScopeWrite})
	for id, read := range levels {
		a.Policy.Households = append(a.Policy.Households, identity.MCPHouseholdLevel{
			HouseholdID: id, Explicit: map[string]bool{identity.MCPScopeRead: read},
		})
	}
	return a
}

// A household's own value decides the step-up for a call that names it, so the
// client is never challenged for a household that still refuses, and is
// challenged for one that admits the scope the instance refuses. The token
// union is not the answer for such a call.
func TestMCPStepUpFollowsTheNamedHouseholdValue(t *testing.T) {
	const house = "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b61"
	cases := map[string]struct {
		levels      map[string]bool
		householdID string
		challenge   bool
	}{
		"household denies, union allows (other household)": {
			levels:      map[string]bool{house: false, "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b62": true},
			householdID: house, challenge: false,
		},
		"household allows, instance denies (no explicit union)": {
			levels:      map[string]bool{house: true},
			householdID: house, challenge: true,
		},
		"household allows, spelled uppercase": {
			levels:      map[string]bool{house: true},
			householdID: strings.ToUpper(house), challenge: true,
		},
		"household denies, spelled uppercase, union allows": {
			levels:      map[string]bool{house: false, "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b62": true},
			householdID: strings.ToUpper(house), challenge: false,
		},
	}
	for name, tc := range cases {
		e := &MCPEndpoint{required: map[string]string{"read_tool": identity.MCPScopeRead}}
		body := callBody(`{"name":"read_tool","arguments":{"householdId":"` + tc.householdID + `"}}`)
		_, challenge := e.stepUpScope([]byte(body), householdAccess(tc.levels))
		if challenge != tc.challenge {
			t.Fatalf("%s: challenge=%v want %v", name, challenge, tc.challenge)
		}
	}
}

// Only an exact tools/call request with an id and a registered "name" is
// challenged. Variants pass through and are never executed without the scope.
func TestMCPStepUpOnlyForAnExactToolsCallRequest(t *testing.T) {
	read, write := identity.MCPScopeRead, identity.MCPScopeWrite
	e := stepUpEndpoint(t, access([]string{read}, []string{read, write}))
	refused := map[string]string{
		"unknown tool":       callBody(`{"name":"nope","arguments":{}}`),
		"name in other case": callBody(`{"Name":"write_tool","arguments":{}}`),
		"name not a string":  callBody(`{"name":7,"arguments":{}}`),
		"params not object":  callBody(`["write_tool"]`),
	}
	for name, body := range refused {
		w := postMCP(e, body)
		if w.Code == http.StatusForbidden {
			t.Fatalf("%s: challenged; want pass-through", name)
		}
		if !isToolRefusal(w) && !isRPCError(w) {
			t.Fatalf("%s: status=%d body=%s; want the scope tool error or a JSON-RPC error, never a run", name, w.Code, w.Body)
		}
	}
	// A duplicated name may be read either way; whichever, the call must never
	// run the write tool without tendo:write.
	dup := postMCP(e, callBody(`{"name":"read_tool","name":"write_tool","arguments":{}}`))
	if dup.Code != http.StatusForbidden && !isToolRefusal(dup) {
		t.Fatalf("duplicate name keys: status=%d body=%s; want a challenge or the tool error", dup.Code, dup.Body)
	}
	notification := `{"jsonrpc":"2.0","method":"tools/call","params":{"name":"write_tool","arguments":{}}}`
	if w := postMCP(e, notification); w.Code == http.StatusForbidden {
		t.Fatalf("notification challenged: %d %s", w.Code, w.Body)
	}
	list := `{"jsonrpc":"2.0","id":3,"method":"tools/list"}`
	if w := postMCP(e, list); w.Code != http.StatusOK {
		t.Fatalf("tools/list: %d %s", w.Code, w.Body)
	}
	if w := postMCP(e, callBody(`{"name":"read_tool","arguments":{}}`)); w.Code != http.StatusOK || isToolRefusal(w) {
		t.Fatalf("held scope: %d %s", w.Code, w.Body)
	}
}

// isRPCError reports whether the answer is a JSON-RPC error (no result), as the
// SDK sends for an unknown tool or malformed params.
func isRPCError(w *httptest.ResponseRecorder) bool {
	var reply struct {
		Result json.RawMessage `json:"result"`
		Error  *struct {
			Code int `json:"code"`
		} `json:"error"`
	}
	if json.Unmarshal(w.Body.Bytes(), &reply) != nil {
		return false
	}
	return reply.Error != nil && reply.Error.Code != 0 && len(reply.Result) == 0
}

// The step-up comes after the body checks: an oversize body, a batch or a
// missing MCP-Protocol-Version is refused as such, never challenged.
func TestMCPStepUpComesAfterTheBodyChecks(t *testing.T) {
	e := stepUpEndpoint(t, access([]string{identity.MCPScopeRead}, []string{identity.MCPScopeRead, identity.MCPScopeWrite}))
	call := callBody(`{"name":"write_tool","arguments":{}}`)
	oversize := callBody(`{"name":"write_tool","arguments":{"pad":"` + strings.Repeat("x", mcpEndpointBodyLimit) + `"}}`)
	if w := postMCP(e, oversize); w.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversize: status=%d; want 413", w.Code)
	}
	if w := postMCP(e, "["+call+"]"); w.Code != http.StatusBadRequest {
		t.Fatalf("batch: status=%d; want 400", w.Code)
	}
	w := serveMCP(e, http.MethodPost, call, map[string]string{
		"Authorization": "Bearer " + testMCPToken, "Accept": "application/json, text/event-stream", "Content-Type": "application/json",
	})
	if w.Code != http.StatusBadRequest {
		t.Fatalf("no protocol version: status=%d; want 400", w.Code)
	}
}

// stepUpScope names the held scopes the policy still allows plus the missing
// one, sorted. A held scope the policy no longer allows is not requested again.
// Scopes are the fixed set, so the cases use the two real names.
func TestMCPStepUpScopeIsComputedFromGrantAndPolicy(t *testing.T) {
	read, write := identity.MCPScopeRead, identity.MCPScopeWrite
	e := &MCPEndpoint{required: map[string]string{"read_tool": read, "write_tool": write}}
	cases := map[string]struct {
		held, allowed []string
		tool, want    string
		challenge     bool
	}{
		"missing sorts first":        {[]string{write}, []string{read, write}, "read_tool", "tendo:read tendo:write", true},
		"missing sorts last":         {[]string{read}, []string{read, write}, "write_tool", "tendo:read tendo:write", true},
		"held but no longer allowed": {[]string{write}, []string{read}, "read_tool", "tendo:read", true},
		"nothing held":               {nil, []string{write}, "write_tool", "tendo:write", true},
		"held already":               {[]string{write}, []string{write}, "write_tool", "", false},
		"not allowed":                {[]string{read}, []string{read}, "write_tool", "", false},
		"unregistered tool":          {nil, []string{read}, "b_tool", "", false},
	}
	for name, tc := range cases {
		got, challenge := e.stepUpScope([]byte(callBody(`{"name":"`+tc.tool+`"}`)), access(tc.held, tc.allowed))
		if got != tc.want || challenge != tc.challenge {
			t.Fatalf("%s: scope=%q challenge=%v; want %q %v", name, got, challenge, tc.want, tc.challenge)
		}
	}
}

// The step-up comes after the rate limits: a limited grant is 429, not 403.
func TestMCPStepUpComesAfterTheRateLimits(t *testing.T) {
	e := stepUpEndpoint(t, access([]string{identity.MCPScopeRead}, []string{identity.MCPScopeRead, identity.MCPScopeWrite}))
	body := callBody(`{"name":"write_tool","arguments":{}}`)
	var last *httptest.ResponseRecorder
	for range mcpEndpointGrantPerMin + 1 {
		last = postMCP(e, body)
	}
	if last.Code != http.StatusTooManyRequests {
		t.Fatalf("status=%d; want 429 before the step-up", last.Code)
	}
}

// A grant holding only tendo:write can list tools once write tools exist.
func TestMCPWriteOnlyGrantIsAdmittedWhenWriteToolsExist(t *testing.T) {
	e := stepUpEndpoint(t, access([]string{identity.MCPScopeWrite}, []string{identity.MCPScopeWrite}))
	if w := postMCP(e, `{"jsonrpc":"2.0","id":3,"method":"tools/list"}`); w.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", w.Code, w.Body)
	}
}
