package httpapi

import (
	"net/http"

	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/bigtcze/tendo/backend/internal/platform/httpx"
	"github.com/bigtcze/tendo/backend/internal/platform/httpx/apimodel"
	"github.com/go-chi/chi/v5"
)

// The AI app permission routes (#942 slice 2, ADR 0023). The household routes
// are the household's own values; the personal route is the signed-in person's
// values for one selected household. Both take the same body and rate-limit
// bucket as the settings routes, and both are session-only.
const (
	householdMcpPermissionsPath = "/api/v1/households/{householdId}/mcp-permissions"
	mcpPermissionsPath          = "/api/v1/mcp/permissions"
	// #943: the instance administrator's route to the same household values,
	// for a household they are not a member of (ADR 0020, ADR 0023).
	adminHouseholdMcpPermissionsPath = "/api/v1/admin/households/{householdId}/mcp-permissions"
)

var mcpPermissionFields = map[string]httpx.Field{
	"read":  {Kind: httpx.KindString, Required: true},
	"write": {Kind: httpx.KindString, Required: true},
}

// registerPermissions mounts the household, admin household and personal
// permission routes. admin is the instance-administrator wrapper of Register.
func (h *MCPPolicyHandler) registerPermissions(r chi.Router, admin func(http.HandlerFunc) http.HandlerFunc) {
	r.Get(householdMcpPermissionsPath, h.sessions.RequireSession(http.HandlerFunc(h.getHouseholdPermissions)).ServeHTTP)
	r.Put(householdMcpPermissionsPath, h.sessions.RequireSession(http.HandlerFunc(h.updateHouseholdPermissions)).ServeHTTP)
	r.Get(adminHouseholdMcpPermissionsPath, admin(h.getAdminHouseholdPermissions))
	r.Put(adminHouseholdMcpPermissionsPath, admin(h.updateAdminHouseholdPermissions))
	r.Get(mcpPermissionsPath, h.sessions.RequireSession(http.HandlerFunc(h.getPersonalPermissions)).ServeHTTP)
	r.Put(mcpPermissionsPath, h.sessions.RequireSession(http.HandlerFunc(h.updatePersonalPermissions)).ServeHTTP)
}

// getAdminHouseholdPermissions and updateAdminHouseholdPermissions run behind the
// instance-administrator gate, so the 403 comes before any household lookup.
// They take the same household values and version as the household routes.
func (h *MCPPolicyHandler) getAdminHouseholdPermissions(w http.ResponseWriter, r *http.Request) {
	principal, _ := PrincipalFromContext(r.Context())
	permissions, err := h.service.AdminHouseholdPermissions(r.Context(), principal.UserID, chi.URLParam(r, "householdId"))
	if err != nil {
		h.writeError(w, r, err, "mcp_admin_household_permissions_read")
		return
	}
	writeHouseholdPermissions(w, permissions)
}

func (h *MCPPolicyHandler) updateAdminHouseholdPermissions(w http.ResponseWriter, r *http.Request) {
	principal, _ := PrincipalFromContext(r.Context())
	if !h.settingsPerUser.admitAttempt(principal.UserID) {
		w.Header().Set("Retry-After", "60")
		problem(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	expected, ok := httpx.ParseIfMatch(w, r)
	if !ok {
		return
	}
	change, ok := readPermissionChange(w, r)
	if !ok {
		return
	}
	permissions, err := h.service.UpdateAdminHouseholdPermissions(r.Context(), principal.UserID, chi.URLParam(r, "householdId"), change, expected)
	if err != nil {
		h.writeError(w, r, err, "mcp_admin_household_permissions_update")
		return
	}
	writeHouseholdPermissions(w, permissions)
}

func (h *MCPPolicyHandler) getHouseholdPermissions(w http.ResponseWriter, r *http.Request) {
	principal, _ := PrincipalFromContext(r.Context())
	permissions, err := h.service.HouseholdPermissions(r.Context(), principal.UserID, chi.URLParam(r, "householdId"))
	if err != nil {
		h.writeError(w, r, err, "mcp_household_permissions_read")
		return
	}
	writeHouseholdPermissions(w, permissions)
}

func (h *MCPPolicyHandler) updateHouseholdPermissions(w http.ResponseWriter, r *http.Request) {
	principal, _ := PrincipalFromContext(r.Context())
	// Per-user, before any database call, like the other MCP writes.
	if !h.settingsPerUser.admitAttempt(principal.UserID) {
		w.Header().Set("Retry-After", "60")
		problem(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	expected, ok := httpx.ParseIfMatch(w, r)
	if !ok {
		return
	}
	change, ok := readPermissionChange(w, r)
	if !ok {
		return
	}
	permissions, err := h.service.UpdateHouseholdPermissions(r.Context(), principal.UserID, chi.URLParam(r, "householdId"), change, expected)
	if err != nil {
		h.writeError(w, r, err, "mcp_household_permissions_update")
		return
	}
	writeHouseholdPermissions(w, permissions)
}

func (h *MCPPolicyHandler) getPersonalPermissions(w http.ResponseWriter, r *http.Request) {
	principal, _ := PrincipalFromContext(r.Context())
	household, ok := householdQuery(w, r)
	if !ok {
		return
	}
	permissions, err := h.service.PersonalPermissions(r.Context(), principal.UserID, household)
	if err != nil {
		h.writeError(w, r, err, "mcp_personal_permissions_read")
		return
	}
	writePersonalPermissions(w, permissions)
}

func (h *MCPPolicyHandler) updatePersonalPermissions(w http.ResponseWriter, r *http.Request) {
	principal, _ := PrincipalFromContext(r.Context())
	if !h.settingsPerUser.admitAttempt(principal.UserID) {
		w.Header().Set("Retry-After", "60")
		problem(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	household, ok := householdQuery(w, r)
	if !ok {
		return
	}
	expected, ok := httpx.ParseIfMatch(w, r)
	if !ok {
		return
	}
	change, ok := readPermissionChange(w, r)
	if !ok {
		return
	}
	permissions, err := h.service.UpdatePersonalPermissions(r.Context(), principal.UserID, household, change, expected)
	if err != nil {
		h.writeError(w, r, err, "mcp_personal_permissions_update")
		return
	}
	writePersonalPermissions(w, permissions)
}

// householdQuery returns the householdId query value, or nil when the parameter
// is absent. A repeated parameter is 400 invalid_query, as the other
// single-valued query parameters are. A present but malformed value reaches the
// service, which answers not-found.
func householdQuery(w http.ResponseWriter, r *http.Request) (*string, bool) {
	values, present := r.URL.Query()["householdId"]
	if !present {
		return nil, true
	}
	if len(values) != 1 {
		httpx.QueryProblemResponse(w, "householdId")
		return nil, false
	}
	id := values[0]
	return &id, true
}

// readPermissionChange reads the body. A missing or non-string value is 400;
// a string outside inherit, allow and deny is refused by the service (422).
func readPermissionChange(w http.ResponseWriter, r *http.Request) (identity.MCPPermissionChange, bool) {
	values, ok := httpx.ReadObject(w, r, mcpPermissionFields, mcpPolicyBodyLimit)
	if !ok {
		return identity.MCPPermissionChange{}, false
	}
	read, okRead := values["read"].(string)
	write, okWrite := values["write"].(string)
	if !okRead || !okWrite {
		problem(w, http.StatusBadRequest, "invalid_request")
		return identity.MCPPermissionChange{}, false
	}
	return identity.MCPPermissionChange{Read: identity.MCPPermissionValue(read), Write: identity.MCPPermissionValue(write)}, true
}

func writeHouseholdPermissions(w http.ResponseWriter, permissions identity.MCPHouseholdPermissions) {
	w.Header().Set("ETag", httpx.ETag(permissions.Version))
	writeJSON(w, http.StatusOK, apimodel.HouseholdMcpPermissions{
		Read:  householdPermissionJSON(permissions.Read),
		Write: householdPermissionJSON(permissions.Write),
	})
}

func householdPermissionJSON(p identity.MCPHouseholdPermission) apimodel.HouseholdMcpPermission {
	return apimodel.HouseholdMcpPermission{
		Value:     apimodel.McpPermissionValue(p.Value),
		Instance:  apimodel.McpEffectiveValue(p.Instance),
		Effective: apimodel.McpEffectiveValue(p.Effective),
	}
}

func writePersonalPermissions(w http.ResponseWriter, permissions identity.MCPPersonalPermissions) {
	out := apimodel.McpPersonalPermissions{
		Available: permissions.Available,
		Read:      personalPermissionJSON(permissions.Read),
		Write:     personalPermissionJSON(permissions.Write),
	}
	if permissions.HouseholdID != "" {
		id := permissions.HouseholdID
		out.HouseholdId = &id
	}
	w.Header().Set("ETag", httpx.ETag(permissions.Version))
	writeJSON(w, http.StatusOK, out)
}

func personalPermissionJSON(p identity.MCPPersonalPermission) apimodel.McpPersonalPermission {
	return apimodel.McpPersonalPermission{
		Personal:  apimodel.McpPermissionValue(p.Personal),
		Household: apimodel.McpPermissionValue(p.Household),
		Instance:  apimodel.McpEffectiveValue(p.Instance),
		Effective: apimodel.McpEffectiveValue(p.Effective),
		Source:    apimodel.McpPermissionSource(p.Source),
	}
}
