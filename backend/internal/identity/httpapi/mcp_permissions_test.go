package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/bigtcze/tendo/backend/internal/identity"
)

// #942 slice 2 HTTP tests: the household and personal permission routes reuse
// the policy harness (policyRouter, policyServe, assertProblem). policyCall
// sets Origin and the JSON content type itself.

const permHouseholdHTTP = "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4c01"

func householdPermissionsCall(method, body, ifMatch string) policyCall {
	return policyCall{
		method: method, target: "/api/v1/households/" + permHouseholdHTTP + "/mcp-permissions",
		body: body, ifMatch: ifMatch, contentType: policyJSON, cookie: sessionCookieHeader,
	}
}

func personalPermissionsCall(method, query, body, ifMatch string) policyCall {
	return policyCall{
		method: method, target: "/api/v1/mcp/permissions" + query,
		body: body, ifMatch: ifMatch, contentType: policyJSON, cookie: sessionCookieHeader,
	}
}

// TestHouseholdPermissionErrorsMatchTheContract checks the household PUT error
// mapping: a member is admin_required, a non-member not_found, a stale version
// precondition_failed.
func TestHouseholdPermissionErrorsMatchTheContract(t *testing.T) {
	cases := []struct {
		name   string
		err    error
		status int
		code   string
	}{
		{"member is admin_required", identity.ErrHouseholdAdminRequired, http.StatusForbidden, "admin_required"},
		{"non-member is not_found", identity.ErrNotFound, http.StatusNotFound, "not_found"},
		{"stale version", identity.ErrMCPPolicyPreconditionFailed, http.StatusPreconditionFailed, "precondition_failed"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc := &fakeMCPPolicyService{permissionErr: tc.err}
			c := householdPermissionsCall(http.MethodPut, `{"read":"allow","write":"inherit"}`, `"1"`)
			assertProblem(t, policyServe(policyRouter(svc, signedIn()), c), tc.status, tc.code)
		})
	}
}

// adminHouseholdPermissionCalls are the two #943 admin household routes, with a
// valid session-cookie shape so each test can change one property at a time.
func adminHouseholdPermissionCalls() []policyCall {
	const target = "/api/v1/admin/households/" + permHouseholdHTTP + "/mcp-permissions"
	return []policyCall{
		{method: http.MethodGet, target: target},
		{method: http.MethodPut, target: target, body: `{"read":"allow","write":"inherit"}`, ifMatch: `"1"`, contentType: policyJSON},
	}
}

// TestAdminHouseholdPermissionMalformedIDIsNotFound: a malformed household ID
// behind the grant reaches the service unchanged, and the service's not-found
// answer is 404 not_found on both verbs, no-store. The service's own malformed-ID
// refusal is asserted in the service unit test (TestMCPAdminHouseholdRefusesNonAdminAndUnknown).
func TestAdminHouseholdPermissionMalformedIDIsNotFound(t *testing.T) {
	const malformed = "not-a-uuid"
	svc := &fakeMCPPolicyService{permissionErr: identity.ErrNotFound}
	h := policyRouter(svc, signedIn())
	for _, c := range adminHouseholdPermissionCalls() {
		c.cookie = sessionCookieHeader
		c.target = strings.Replace(c.target, permHouseholdHTTP, malformed, 1)
		w := policyServe(h, c)
		assertProblem(t, w, http.StatusNotFound, "not_found")
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("%s malformed id: Cache-Control = %q, want no-store", c.method, w.Header().Get("Cache-Control"))
		}
	}
	if svc.adminHouseholdCalls != 2 {
		t.Fatalf("admin household calls = %d, want 2: the malformed id must reach the service", svc.adminHouseholdCalls)
	}
}

// TestAdminHouseholdPermissionRoutesGateAndAnswer checks #943 on the HTTP layer:
// a caller without the instance-administrator grant is 403 instance_admin_required
// and the service's household write does not run; a grant holder sees an unknown
// household as 404 not_found; both answers are no-store.
func TestAdminHouseholdPermissionRoutesGateAndAnswer(t *testing.T) {
	const target = "/api/v1/admin/households/" + permHouseholdHTTP + "/mcp-permissions"
	get := policyCall{method: http.MethodGet, target: target, cookie: sessionCookieHeader}
	put := policyCall{
		method: http.MethodPut, target: target, body: `{"read":"allow","write":"inherit"}`,
		ifMatch: `"1"`, contentType: policyJSON, cookie: sessionCookieHeader,
	}

	denied := &fakeMCPPolicyService{adminErr: identity.ErrInstanceAdminRequired}
	for _, c := range []policyCall{get, put} {
		rec := policyServe(policyRouter(denied, signedIn()), c)
		assertProblem(t, rec, http.StatusForbidden, "instance_admin_required")
		if rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s denied: Cache-Control = %q, want no-store", c.method, rec.Header().Get("Cache-Control"))
		}
	}
	if denied.adminHouseholdCalls != 0 {
		t.Fatalf("a refused admin request reached the household service: %d calls", denied.adminHouseholdCalls)
	}

	unknown := &fakeMCPPolicyService{permissionErr: identity.ErrNotFound}
	for _, c := range []policyCall{get, put} {
		rec := policyServe(policyRouter(unknown, signedIn()), c)
		assertProblem(t, rec, http.StatusNotFound, "not_found")
		if rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s unknown: Cache-Control = %q, want no-store", c.method, rec.Header().Get("Cache-Control"))
		}
	}
}

// TestHouseholdPermissionPutNeedsIfMatch checks that a household write without a
// strong If-Match is refused before the service runs.
func TestHouseholdPermissionPutNeedsIfMatch(t *testing.T) {
	svc := &fakeMCPPolicyService{}
	c := householdPermissionsCall(http.MethodPut, `{"read":"allow","write":"inherit"}`, "")
	assertProblem(t, policyServe(policyRouter(svc, signedIn()), c), http.StatusPreconditionRequired, "precondition_required")
	if svc.total() != 0 {
		t.Fatalf("service ran without If-Match: %d calls", svc.total())
	}
}

// TestPersonalPermissionRepeatedHouseholdIsInvalidQuery checks that a repeated
// householdId is refused with 400 invalid_query before the service runs, on the
// read and the write, as the other single-valued query parameters are.
func TestPersonalPermissionRepeatedHouseholdIsInvalidQuery(t *testing.T) {
	query := "?householdId=" + permHouseholdHTTP + "&householdId=" + permHouseholdHTTP
	for _, c := range []policyCall{
		personalPermissionsCall(http.MethodGet, query, "", ""),
		personalPermissionsCall(http.MethodPut, query, `{"read":"inherit","write":"inherit"}`, `"1"`),
	} {
		svc := &fakeMCPPolicyService{}
		rec := policyServe(policyRouter(svc, signedIn()), c)
		assertProblem(t, rec, http.StatusBadRequest, "invalid_query")
		if svc.total() != 0 {
			t.Fatalf("%s ran the service on a repeated householdId: %d calls", c.method, svc.total())
		}
	}
}

// TestPersonalPermissionWriteRateLimited checks the per-user settings bucket on
// the personal write, before any database call.
func TestPersonalPermissionWriteRateLimited(t *testing.T) {
	svc := &fakeMCPPolicyService{}
	h := policyRouter(svc, signedIn())
	for i := 0; i < mcpSettingsWritePerUser+1; i++ {
		c := personalPermissionsCall(http.MethodPut, "", `{"read":"inherit","write":"inherit"}`, `"1"`)
		rec := policyServe(h, c)
		if rec.Code != http.StatusTooManyRequests {
			continue
		}
		if rec.Header().Get("Retry-After") != "60" {
			t.Fatalf("Retry-After = %q, want 60", rec.Header().Get("Retry-After"))
		}
		return
	}
	t.Fatal("writes beyond the per-user limit were not refused")
}

// assertPermissionObject requires exactly the wanted string fields of one
// permission object, so a missing or extra field fails.
func assertPermissionObject(t *testing.T, raw json.RawMessage, want map[string]string) {
	t.Helper()
	got := map[string]string{}
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatalf("permission object %s: %v", raw, err)
	}
	if len(got) != len(want) {
		t.Fatalf("fields=%d want %d: %s", len(got), len(want), raw)
	}
	for key, value := range want {
		if got[key] != value {
			t.Fatalf("%s=%q want %q: %s", key, got[key], value, raw)
		}
	}
}

// decodePermissionBody splits a read/write permission response into its two
// objects, so each can be checked field by field.
func decodePermissionBody(t *testing.T, body string) map[string]json.RawMessage {
	t.Helper()
	raw := map[string]json.RawMessage{}
	if err := json.Unmarshal([]byte(body), &raw); err != nil {
		t.Fatalf("body %s: %v", body, err)
	}
	return raw
}

// TestHouseholdPermissionsGetReturnsOwnValues: a member's read returns the
// household's own value, the instance default and the effective value per
// permission, with the version as the ETag and no personal field.
func TestHouseholdPermissionsGetReturnsOwnValues(t *testing.T) {
	svc := &fakeMCPPolicyService{permHouseholdOut: identity.MCPHouseholdPermissions{
		Read:    identity.MCPHouseholdPermission{Value: identity.MCPPermissionAllow, Instance: identity.MCPPermissionDeny, Effective: identity.MCPPermissionAllow},
		Write:   identity.MCPHouseholdPermission{Value: identity.MCPPermissionInherit, Instance: identity.MCPPermissionDeny, Effective: identity.MCPPermissionDeny},
		Version: 5,
	}}
	c := householdPermissionsCall(http.MethodGet, "", "")
	w := policyServe(policyRouter(svc, signedIn()), c)
	if w.Code != http.StatusOK || w.Header().Get("ETag") != `"5"` || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("status=%d etag=%q cache=%q body=%s", w.Code, w.Header().Get("ETag"), w.Header().Get("Cache-Control"), w.Body)
	}
	if svc.permActor != "user-1" || svc.permHousehold != permHouseholdHTTP {
		t.Fatalf("actor=%q household=%q: the route must pass the session user and the path household", svc.permActor, svc.permHousehold)
	}
	raw := decodePermissionBody(t, w.Body.String())
	if len(raw) != 2 {
		t.Fatalf("keys=%d want read and write only: %s", len(raw), w.Body)
	}
	assertPermissionObject(t, raw["read"], map[string]string{"value": "allow", "instance": "deny", "effective": "allow"})
	assertPermissionObject(t, raw["write"], map[string]string{"value": "inherit", "instance": "deny", "effective": "deny"})
}

// TestHouseholdPermissionPutForwardsChangeAndVersion: the write passes the
// household, both values and the If-Match version to the service, and answers
// the stored values with their new ETag.
func TestHouseholdPermissionPutForwardsChangeAndVersion(t *testing.T) {
	svc := &fakeMCPPolicyService{permHouseholdOut: identity.MCPHouseholdPermissions{
		Read:    identity.MCPHouseholdPermission{Value: identity.MCPPermissionAllow, Instance: identity.MCPPermissionInherit, Effective: identity.MCPPermissionAllow},
		Write:   identity.MCPHouseholdPermission{Value: identity.MCPPermissionDeny, Instance: identity.MCPPermissionInherit, Effective: identity.MCPPermissionDeny},
		Version: 5,
	}}
	c := householdPermissionsCall(http.MethodPut, `{"read":"allow","write":"deny"}`, `"4"`)
	w := policyServe(policyRouter(svc, signedIn()), c)
	if w.Code != http.StatusOK || w.Header().Get("ETag") != `"5"` {
		t.Fatalf("status=%d etag=%q body=%s", w.Code, w.Header().Get("ETag"), w.Body)
	}
	if svc.permActor != "user-1" || svc.permHousehold != permHouseholdHTTP || svc.permExpected != 4 {
		t.Fatalf("actor=%q household=%q expected=%d", svc.permActor, svc.permHousehold, svc.permExpected)
	}
	if svc.permChange.Read != identity.MCPPermissionAllow || svc.permChange.Write != identity.MCPPermissionDeny {
		t.Fatalf("change=%+v: both values must reach the service unchanged", svc.permChange)
	}
	raw := decodePermissionBody(t, w.Body.String())
	assertPermissionObject(t, raw["write"], map[string]string{"value": "deny", "instance": "inherit", "effective": "deny"})
}

// TestAdminHouseholdPermissionRoutesReachTheService: a grant holder's read and
// write on a household they are not a member of reach the service with the
// session user, the household and the If-Match version, and answer the values.
func TestAdminHouseholdPermissionRoutesReachTheService(t *testing.T) {
	svc := &fakeMCPPolicyService{permHouseholdOut: identity.MCPHouseholdPermissions{
		Read:    identity.MCPHouseholdPermission{Value: identity.MCPPermissionDeny, Instance: identity.MCPPermissionAllow, Effective: identity.MCPPermissionDeny},
		Write:   identity.MCPHouseholdPermission{Value: identity.MCPPermissionInherit, Instance: identity.MCPPermissionAllow, Effective: identity.MCPPermissionAllow},
		Version: 9,
	}}
	h := policyRouter(svc, signedIn())
	const target = "/api/v1/admin/households/" + permHouseholdHTTP + "/mcp-permissions"

	w := policyServe(h, policyCall{method: http.MethodGet, target: target, cookie: sessionCookieHeader})
	if w.Code != http.StatusOK || w.Header().Get("ETag") != `"9"` || svc.permHousehold != permHouseholdHTTP || svc.permActor != "user-1" {
		t.Fatalf("GET status=%d etag=%q actor=%q household=%q", w.Code, w.Header().Get("ETag"), svc.permActor, svc.permHousehold)
	}
	assertPermissionObject(t, decodePermissionBody(t, w.Body.String())["read"], map[string]string{"value": "deny", "instance": "allow", "effective": "deny"})

	w = policyServe(h, policyCall{method: http.MethodPut, target: target, body: `{"read":"deny","write":"inherit"}`, ifMatch: `"8"`, contentType: policyJSON, cookie: sessionCookieHeader})
	if w.Code != http.StatusOK || w.Header().Get("ETag") != `"9"` {
		t.Fatalf("PUT status=%d etag=%q body=%s", w.Code, w.Header().Get("ETag"), w.Body)
	}
	if svc.permExpected != 8 || svc.permChange.Read != identity.MCPPermissionDeny || svc.permChange.Write != identity.MCPPermissionInherit {
		t.Fatalf("expected=%d change=%+v", svc.permExpected, svc.permChange)
	}
	if svc.permHousehold != permHouseholdHTTP {
		t.Fatalf("household=%q want %q", svc.permHousehold, permHouseholdHTTP)
	}
}

// TestPersonalPermissionsForwardsSelectedHousehold: a read with householdId
// passes the household, and the answer names it, reports availability, and
// carries the person's values and source. Without householdId the answer
// names no household.
func TestPersonalPermissionsForwardsSelectedHousehold(t *testing.T) {
	personal := identity.MCPPersonalPermission{
		Personal: identity.MCPPermissionAllow, Household: identity.MCPPermissionDeny,
		Instance: identity.MCPPermissionAllow, Effective: identity.MCPPermissionDeny, Source: "household",
	}
	svc := &fakeMCPPolicyService{permPersonalOut: identity.MCPPersonalPermissions{
		Available: true, HouseholdID: permHouseholdHTTP, Read: personal, Write: personal, Version: 6,
	}}
	h := policyRouter(svc, signedIn())
	w := policyServe(h, personalPermissionsCall(http.MethodGet, "?householdId="+permHouseholdHTTP, "", ""))
	if w.Code != http.StatusOK || w.Header().Get("ETag") != `"6"` {
		t.Fatalf("status=%d etag=%q body=%s", w.Code, w.Header().Get("ETag"), w.Body)
	}
	if svc.permActor != "user-1" || svc.permPersonalHH == nil || *svc.permPersonalHH != permHouseholdHTTP {
		t.Fatalf("actor=%q household=%v: the selected household must reach the service", svc.permActor, svc.permPersonalHH)
	}
	raw := decodePermissionBody(t, w.Body.String())
	if string(raw["available"]) != "true" || string(raw["householdId"]) != `"`+permHouseholdHTTP+`"` {
		t.Fatalf("available=%s householdId=%s", raw["available"], raw["householdId"])
	}
	assertPermissionObject(t, raw["read"], map[string]string{
		"personal": "allow", "household": "deny", "instance": "allow", "effective": "deny", "source": "household",
	})

	// No householdId: the service gets nil and the answer says none was selected.
	svc = &fakeMCPPolicyService{permPersonalOut: identity.MCPPersonalPermissions{Available: false, Version: 1}}
	w = policyServe(policyRouter(svc, signedIn()), personalPermissionsCall(http.MethodGet, "", "", ""))
	if w.Code != http.StatusOK || svc.permPersonalHH != nil {
		t.Fatalf("status=%d household=%v: no householdId must reach the service as nil", w.Code, svc.permPersonalHH)
	}
	if string(decodePermissionBody(t, w.Body.String())["householdId"]) != "null" {
		t.Fatalf("householdId must be null when none was selected: %s", w.Body)
	}
}

// TestPersonalPermissionPutForwardsChangeAndHousehold: the personal write passes
// the selected household, both values and the If-Match version to the service.
func TestPersonalPermissionPutForwardsChangeAndHousehold(t *testing.T) {
	svc := &fakeMCPPolicyService{permPersonalOut: identity.MCPPersonalPermissions{
		Available: true, HouseholdID: permHouseholdHTTP, Version: 3,
	}}
	c := personalPermissionsCall(http.MethodPut, "?householdId="+permHouseholdHTTP, `{"read":"deny","write":"allow"}`, `"2"`)
	w := policyServe(policyRouter(svc, signedIn()), c)
	if w.Code != http.StatusOK || w.Header().Get("ETag") != `"3"` {
		t.Fatalf("status=%d etag=%q body=%s", w.Code, w.Header().Get("ETag"), w.Body)
	}
	if svc.permActor != "user-1" || svc.permPersonalHH == nil || *svc.permPersonalHH != permHouseholdHTTP || svc.permExpected != 2 {
		t.Fatalf("actor=%q household=%v expected=%d", svc.permActor, svc.permPersonalHH, svc.permExpected)
	}
	if svc.permChange.Read != identity.MCPPermissionDeny || svc.permChange.Write != identity.MCPPermissionAllow {
		t.Fatalf("change=%+v", svc.permChange)
	}
}
