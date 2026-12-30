package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/bigtcze/tendo/backend/internal/platform/httpx"
	"github.com/bigtcze/tendo/backend/internal/platform/httpx/apimodel"
	"github.com/go-chi/chi/v5"
)

type service interface {
	Get(ctx context.Context, userID, householdID string) (household.Household, error)
	ListForMember(ctx context.Context, userID, cursor string, limit int) ([]household.ListedHousehold, string, error)
}

// lifecycleService is the update and deletion core shared with the
// instance-administrator routes (ADR 0025). authority selects who may act.
type lifecycleService interface {
	Update(ctx context.Context, actorID, householdID, authority string, change household.HouseholdChange, expectedVersion int64) (household.Household, error)
	Delete(ctx context.Context, actorID, householdID, authority string, expectedVersion int64) error
	Deletable(ctx context.Context) (bool, error)
}

// updateHouseholdFields is the household update body: name, timezone or both.
// Neither key is required by the transport, so an omitted key leaves that field
// unchanged; the empty object is refused by the reader, which returns 400. The
// name and timezone rules are applied by the service, so the transport checks
// only the shape.
var updateHouseholdFields = map[string]httpx.Field{
	"name":     {Kind: httpx.KindString},
	"timezone": {Kind: httpx.KindString},
}

// Handler serves household resources. Authentication is injected so this
// package does not depend on the identity adapter.
type Handler struct {
	service   service
	lifecycle lifecycleService
	auth      func(http.Handler) http.Handler
	userID    func(context.Context) (string, bool)
}

// New builds the handler. auth must reject unauthenticated requests and make the
// caller identity available to userID.
func New(s service, lifecycle lifecycleService, auth func(http.Handler) http.Handler, userID func(context.Context) (string, bool)) *Handler {
	return &Handler{service: s, lifecycle: lifecycle, auth: auth, userID: userID}
}

func (h *Handler) Register(r chi.Router) {
	r.With(h.auth).Get("/api/v1/households", h.list)
	r.With(h.auth).Get("/api/v1/households/{householdId}", h.get)
	r.With(h.auth, noStore).Patch("/api/v1/households/{householdId}", h.rename)
	r.With(h.auth, noStore).Delete("/api/v1/households/{householdId}", h.delete)
}

// list returns the caller's own memberships in household ID order. There is no
// per-item ETag: the list is a navigation surface, not a resource version.
func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.userID(r.Context())
	if !ok {
		problem(w, http.StatusUnauthorized, "unauthenticated")
		return
	}
	p, ok := httpx.ParseListParamsFor(w, r, 100, httpx.ListFilter(0))
	if !ok {
		return
	}
	items, next, err := h.service.ListForMember(r.Context(), userID, p.Cursor, p.Limit)
	if err != nil {
		var validation *household.ValidationError
		if errors.As(err, &validation) && validation.Field == "cursor" {
			httpx.QueryProblemResponse(w, "cursor")
		} else {
			problem(w, http.StatusServiceUnavailable, "unavailable")
		}
		return
	}
	out := apimodel.HouseholdList{Items: make([]apimodel.Household, 0, len(items)), NextCursor: nil}
	for _, item := range items {
		out.Items = append(out.Items, apimodel.Household{Id: item.ID, Name: item.Name, Timezone: item.Timezone, CreatedAt: item.CreatedAt.UTC(), ViewerRole: apimodel.MemberRole(item.ViewerRole), ViewerMembershipVersion: item.ViewerMembershipVersion})
	}
	if next != "" {
		out.NextCursor = &next
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.userID(r.Context())
	if !ok {
		problem(w, http.StatusUnauthorized, "unauthenticated")
		return
	}
	found, err := h.service.Get(r.Context(), userID, chi.URLParam(r, "householdId"))
	if errors.Is(err, household.ErrNotFound) {
		problem(w, http.StatusNotFound, "not_found")
		return
	}
	if err != nil {
		problem(w, http.StatusServiceUnavailable, "unavailable")
		return
	}
	deletable, ok := h.deletable(w, r, found.ViewerRole)
	if !ok {
		return
	}
	w.Header().Set("ETag", httpx.ETag(found.Version))
	writeJSON(w, http.StatusOK, householdResponse(found, deletable))
}

// rename applies a household-admin update (name, timezone or both). The update does not return the
// caller's viewer fields, so they are read after the commit. A failed read
// after a committed update returns 503 rather than a partial body.
func (h *Handler) rename(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.userID(r.Context())
	if !ok {
		problem(w, http.StatusUnauthorized, "unauthenticated")
		return
	}
	householdID := chi.URLParam(r, "householdId")
	house, ok := updateHouseholdCore(w, r, h.lifecycle, userID, householdID, household.AuthorityHouseholdAdmin)
	if !ok {
		return
	}
	viewer, err := h.service.Get(r.Context(), userID, householdID)
	if err != nil {
		// The update already committed, so any read failure, including a
		// membership removed in the meantime, is 503 rather than a 404 for a
		// change that happened.
		problem(w, http.StatusServiceUnavailable, "unavailable")
		return
	}
	house.ViewerRole, house.ViewerMembershipVersion = viewer.ViewerRole, viewer.ViewerMembershipVersion
	deletable, ok := h.deletable(w, r, house.ViewerRole)
	if !ok {
		return
	}
	w.Header().Set("ETag", httpx.ETag(house.Version))
	writeJSON(w, http.StatusOK, householdResponse(house, deletable))
}

func (h *Handler) delete(w http.ResponseWriter, r *http.Request) {
	userID, ok := h.userID(r.Context())
	if !ok {
		problem(w, http.StatusUnauthorized, "unauthenticated")
		return
	}
	if !deleteHouseholdCore(w, r, h.lifecycle, userID, chi.URLParam(r, "householdId"), household.AuthorityHouseholdAdmin) {
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// deletable is the advisory capability, present only when the viewer is a
// household admin. Members omit it.
func (h *Handler) deletable(w http.ResponseWriter, r *http.Request, viewerRole string) (*bool, bool) {
	if viewerRole != household.RoleAdmin {
		return nil, true
	}
	return deletableCapability(w, r, h.lifecycle)
}

// householdResponse is the single Household representation for GET and PATCH.
// The advisory admin count, like deletable, is present only for an admin viewer.
func householdResponse(house household.Household, deletable *bool) apimodel.Household {
	out := apimodel.Household{Id: house.ID, Name: house.Name, Timezone: house.Timezone, CreatedAt: house.CreatedAt.UTC(), ViewerRole: apimodel.MemberRole(house.ViewerRole), ViewerMembershipVersion: house.ViewerMembershipVersion, Deletable: deletable}
	if house.ViewerRole == household.RoleAdmin {
		out.AdminCount = &house.AdminCount
	}
	return out
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func problem(w http.ResponseWriter, status int, code string) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"type": "about:blank", "title": http.StatusText(status), "status": status, "code": code})
}
