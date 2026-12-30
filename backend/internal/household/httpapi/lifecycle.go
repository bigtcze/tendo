package httpapi

import (
	"errors"
	"net/http"

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/bigtcze/tendo/backend/internal/platform/httpx"
)

// updateHouseholdCore is the name and timezone update body for both the
// household-admin and the instance-admin routes (ADR 0025). Only authority
// differs. It writes the problem response on failure and reports whether the
// update succeeded. An omitted key is nil, so it is left unchanged.
func updateHouseholdCore(w http.ResponseWriter, r *http.Request, svc lifecycleService, actorID, householdID, authority string) (household.Household, bool) {
	expected, ok := httpx.ParseIfMatch(w, r)
	if !ok {
		return household.Household{}, false
	}
	values, ok := httpx.ReadObject(w, r, updateHouseholdFields, accountBodyLimit)
	if !ok {
		return household.Household{}, false
	}
	var change household.HouseholdChange
	if name, present := values["name"].(string); present {
		change.Name = &name
	}
	if timezone, present := values["timezone"].(string); present {
		change.Timezone = &timezone
	}
	house, err := svc.Update(r.Context(), actorID, householdID, authority, change, expected)
	if err != nil {
		writeLifecycleError(w, err)
		return household.Household{}, false
	}
	return house, true
}

// deleteHouseholdCore is the permanent deletion body shared by both routes.
func deleteHouseholdCore(w http.ResponseWriter, r *http.Request, svc lifecycleService, actorID, householdID, authority string) bool {
	expected, ok := httpx.ParseIfMatch(w, r)
	if !ok {
		return false
	}
	if err := svc.Delete(r.Context(), actorID, householdID, authority, expected); err != nil {
		writeLifecycleError(w, err)
		return false
	}
	return true
}

// deletableCapability returns the advisory deletable value. A failed count
// writes 503 and reports false, so the caller must stop; omitting the field
// would silently hide a capability the server still enforces.
func deletableCapability(w http.ResponseWriter, r *http.Request, svc lifecycleService) (*bool, bool) {
	value, err := svc.Deletable(r.Context())
	if err != nil {
		httpx.ProblemResponse(w, http.StatusServiceUnavailable, "unavailable")
		return nil, false
	}
	return &value, true
}

// writeLifecycleError maps the update and deletion refusals. Anything the
// service does not name is opaque unavailability.
func writeLifecycleError(w http.ResponseWriter, err error) {
	var validation *household.ValidationError
	switch {
	case errors.Is(err, household.ErrAdminRequired):
		httpx.ProblemResponse(w, http.StatusForbidden, "admin_required")
	case errors.Is(err, household.ErrInstanceAdminRequired):
		httpx.ProblemResponse(w, http.StatusForbidden, "instance_admin_required")
	case errors.Is(err, household.ErrNotFound):
		httpx.ProblemResponse(w, http.StatusNotFound, "not_found")
	case errors.Is(err, household.ErrPreconditionFailed):
		httpx.ProblemResponse(w, http.StatusPreconditionFailed, "precondition_failed")
	case errors.Is(err, household.ErrLastHousehold):
		httpx.ProblemResponse(w, http.StatusConflict, "last_household")
	case errors.As(err, &validation):
		httpx.ValidationProblemResponse(w, validation.Field, validation.Code)
	default:
		httpx.ProblemResponse(w, http.StatusServiceUnavailable, "unavailable")
	}
}
