package httpapi

import (
	"net/http"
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

// TestHouseholdPermissionPutRejectsUnknownValue checks that a permission outside
// inherit, allow and deny is the 422 validation problem, not a write.
func TestHouseholdPermissionPutRejectsUnknownValue(t *testing.T) {
	svc := &fakeMCPPolicyService{permissionErr: &identity.ValidationError{Field: "read", Code: "invalid_value"}}
	c := householdPermissionsCall(http.MethodPut, `{"read":"maybe","write":"inherit"}`, `"1"`)
	assertProblem(t, policyServe(policyRouter(svc, signedIn()), c), http.StatusUnprocessableEntity, "invalid_value")
}

// TestPersonalPermissionMalformedHouseholdIsNotFound checks that a malformed
// householdId query reaches the service, which answers not-found.
func TestPersonalPermissionMalformedHouseholdIsNotFound(t *testing.T) {
	svc := &fakeMCPPolicyService{permissionErr: identity.ErrNotFound}
	c := personalPermissionsCall(http.MethodGet, "?householdId=not-a-uuid", "", "")
	assertProblem(t, policyServe(policyRouter(svc, signedIn()), c), http.StatusNotFound, "not_found")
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
