package httpapi

import (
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
