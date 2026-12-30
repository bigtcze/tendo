package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/go-chi/chi/v5"
)

// lifecycleFake records the lifecycle calls and returns scripted results. It
// never checks authority itself; the httpapi tests verify what the transport
// passes through and how it maps the outcome.
type lifecycleFake struct {
	renameErr    error
	deleteErr    error
	deletableErr error
	deletable    bool
	renamed      household.Household
	calls        []string
	lastAuth     string
	lastName     *string
	lastTimezone *string
	lastExpected int64
}

func (f *lifecycleFake) Update(_ context.Context, _, _, authority string, change household.HouseholdChange, expected int64) (household.Household, error) {
	f.calls = append(f.calls, "Update")
	f.lastAuth, f.lastName, f.lastTimezone, f.lastExpected = authority, change.Name, change.Timezone, expected
	if f.renameErr != nil {
		return household.Household{}, f.renameErr
	}
	return f.renamed, nil
}

// lastNameValue reports the name the service received, or "" when it was omitted.
func (f *lifecycleFake) lastNameValue() string {
	if f.lastName == nil {
		return ""
	}
	return *f.lastName
}

func (f *lifecycleFake) Delete(_ context.Context, _, _, authority string, expected int64) error {
	f.calls = append(f.calls, "Delete")
	f.lastAuth, f.lastExpected = authority, expected
	return f.deleteErr
}

func (f *lifecycleFake) Deletable(context.Context) (bool, error) {
	f.calls = append(f.calls, "Deletable")
	return f.deletable, f.deletableErr
}

const renameBody = `{"name":"Veselí home"}`

// householdRouter serves the household-admin routes for callerID and the
// given service, using the same auth shape as production.
func householdRouter(svc *fakeService, lifecycle lifecycleService) *chi.Mux {
	r := chi.NewRouter()
	New(svc, lifecycle, func(next http.Handler) http.Handler { return next }, func(context.Context) (string, bool) { return callerID, true }).Register(r)
	return r
}

func TestRenameHouseholdHTTPContractAndDeletable(t *testing.T) {
	lifecycle := &lifecycleFake{deletable: true, renamed: household.Household{ID: memberID, Name: "Veselí home", Timezone: "Europe/Prague", Version: 2, AdminCount: 2}}
	svc := &fakeService{viewerRole: household.RoleAdmin}
	r := householdRouter(svc, lifecycle)
	target := "/api/v1/households/" + memberID

	w := serve(t, r, http.MethodPatch, target, renameBody, map[string]string{"If-Match": `"1"`})
	requireStatus(t, w, http.StatusOK)
	if w.Header().Get("ETag") != `"2"` || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("headers=%v", w.Header())
	}
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("body=%s: %v", w.Body, err)
	}
	if body["deletable"] != true || body["viewerRole"] != "admin" || body["name"] != "Veselí home" || body["adminCount"] != float64(2) {
		t.Fatalf("admin PATCH body=%v", body)
	}
	if lifecycle.lastAuth != household.AuthorityHouseholdAdmin || lifecycle.lastNameValue() != "Veselí home" || lifecycle.lastExpected != 1 {
		t.Fatalf("rename args auth=%q name=%q expected=%d", lifecycle.lastAuth, lifecycle.lastNameValue(), lifecycle.lastExpected)
	}
}

func TestRenameHouseholdPreconditionsRunBeforeService(t *testing.T) {
	lifecycle := &lifecycleFake{}
	r := householdRouter(&fakeService{}, lifecycle)
	target := "/api/v1/households/" + memberID

	if w := serve(t, r, http.MethodPatch, target, renameBody, nil); w.Code != 428 || problemCode(t, w) != "precondition_required" {
		t.Fatalf("missing if-match status=%d body=%s", w.Code, w.Body)
	}
	for _, value := range []string{`W/"1"`, `"1", "2"`, `"0"`, `abc`} {
		if w := serve(t, r, http.MethodPatch, target, renameBody, map[string]string{"If-Match": value}); w.Code != 412 || problemCode(t, w) != "precondition_failed" {
			t.Fatalf("if-match %q status=%d body=%s", value, w.Code, w.Body)
		}
	}
	if len(lifecycle.calls) != 0 {
		t.Fatalf("service called before preconditions passed: %v", lifecycle.calls)
	}
}

func TestRenameHouseholdErrorMapping(t *testing.T) {
	cases := []struct {
		name   string
		err    error
		status int
		code   string
	}{
		{"member", household.ErrAdminRequired, 403, "admin_required"},
		{"not found", household.ErrNotFound, 404, "not_found"},
		{"stale", household.ErrPreconditionFailed, 412, "precondition_failed"},
		{"invalid name", &household.ValidationError{Field: "name", Code: "invalid_length"}, 422, "invalid_length"},
		{"unknown failure", errors.New(secretErr), 503, "unavailable"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := householdRouter(&fakeService{}, &lifecycleFake{renameErr: tc.err})
			w := serve(t, r, http.MethodPatch, "/api/v1/households/"+memberID, renameBody, map[string]string{"If-Match": `"1"`})
			if w.Code != tc.status {
				t.Fatalf("status=%d want=%d body=%s", w.Code, tc.status, w.Body)
			}
			if tc.status == 422 {
				var body map[string]any
				_ = json.Unmarshal(w.Body.Bytes(), &body)
				if body["field"] != "name" {
					t.Fatalf("field=%v body=%s", body["field"], w.Body)
				}
			} else if problemCode(t, w) != tc.code {
				t.Fatalf("code body=%s", w.Body)
			}
			if tc.status == 503 && bytesContains(w.Body.Bytes(), secretErr) {
				t.Fatalf("infrastructure detail leaked: %s", w.Body)
			}
		})
	}
}

func TestDeleteHouseholdHTTPContract(t *testing.T) {
	lifecycle := &lifecycleFake{}
	r := householdRouter(&fakeService{}, lifecycle)
	target := "/api/v1/households/" + memberID

	if w := serve(t, r, http.MethodDelete, target, "", nil); w.Code != 428 {
		t.Fatalf("missing if-match status=%d", w.Code)
	}
	w := serve(t, r, http.MethodDelete, target, "", map[string]string{"If-Match": `"3"`})
	if w.Code != 204 || w.Header().Get("Cache-Control") != "no-store" || w.Body.Len() != 0 {
		t.Fatalf("success status=%d headers=%v body=%q", w.Code, w.Header(), w.Body.String())
	}
	if lifecycle.lastAuth != household.AuthorityHouseholdAdmin || lifecycle.lastExpected != 3 {
		t.Fatalf("delete args auth=%q expected=%d", lifecycle.lastAuth, lifecycle.lastExpected)
	}
}

func TestDeleteHouseholdErrorMapping(t *testing.T) {
	cases := []struct {
		name   string
		err    error
		status int
		code   string
	}{
		{"member", household.ErrAdminRequired, 403, "admin_required"},
		{"not found", household.ErrNotFound, 404, "not_found"},
		{"stale", household.ErrPreconditionFailed, 412, "precondition_failed"},
		{"last household", household.ErrLastHousehold, 409, "last_household"},
		{"unknown failure", errors.New(secretErr), 503, "unavailable"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := householdRouter(&fakeService{}, &lifecycleFake{deleteErr: tc.err})
			w := serve(t, r, http.MethodDelete, "/api/v1/households/"+memberID, "", map[string]string{"If-Match": `"1"`})
			if w.Code != tc.status || problemCode(t, w) != tc.code {
				t.Fatalf("status=%d body=%s want=%d/%s", w.Code, w.Body, tc.status, tc.code)
			}
		})
	}
}

// The rename body is read by the shared core: a wrong media type is 415 and an
// unknown key is 400 invalid_request, and neither reaches the lifecycle.
func TestRenameHouseholdBodyRefusalsRunBeforeService(t *testing.T) {
	lifecycle := &lifecycleFake{}
	r := householdRouter(&fakeService{}, lifecycle)
	target := "/api/v1/households/" + memberID
	ifMatch := map[string]string{"If-Match": `"1"`}

	if w := serve(t, r, http.MethodPatch, target, renameBody, withContentType(ifMatch, "text/plain")); w.Code != 415 || problemCode(t, w) != "unsupported_media_type" {
		t.Fatalf("wrong media type status=%d body=%s", w.Code, w.Body)
	}
	if w := serve(t, r, http.MethodPatch, target, `{"name":"Home","extra":true}`, ifMatch); w.Code != 400 || problemCode(t, w) != "invalid_request" {
		t.Fatalf("unknown field status=%d body=%s", w.Code, w.Body)
	}
	if len(lifecycle.calls) != 0 {
		t.Fatalf("service called for a refused body: %v", lifecycle.calls)
	}
}

// The update body accepts name, timezone, or both. An omitted field reaches the
// service as nil, so it is left unchanged; an empty object never does.
func TestUpdateHouseholdBodyFieldsAndEmptyObject(t *testing.T) {
	ifMatch := map[string]string{"If-Match": `"1"`}
	target := "/api/v1/households/" + memberID

	lifecycle := &lifecycleFake{renamed: household.Household{ID: memberID, Name: "Home", Timezone: "UTC", Version: 2}}
	r := householdRouter(&fakeService{viewerRole: household.RoleAdmin}, lifecycle)
	if w := serve(t, r, http.MethodPatch, target, `{"timezone":"Europe/Prague"}`, ifMatch); w.Code != 200 {
		t.Fatalf("timezone-only status=%d body=%s", w.Code, w.Body)
	}
	if lifecycle.lastName != nil || lifecycle.lastTimezone == nil || *lifecycle.lastTimezone != "Europe/Prague" {
		t.Fatalf("timezone-only passed name=%v timezone=%v", lifecycle.lastName, lifecycle.lastTimezone)
	}

	lifecycle = &lifecycleFake{renamed: household.Household{ID: memberID, Name: "Home", Timezone: "UTC", Version: 2}}
	r = householdRouter(&fakeService{viewerRole: household.RoleAdmin}, lifecycle)
	if w := serve(t, r, http.MethodPatch, target, `{"name":"Home","timezone":"Europe/Prague"}`, ifMatch); w.Code != 200 {
		t.Fatalf("combined status=%d body=%s", w.Code, w.Body)
	}
	if lifecycle.lastNameValue() != "Home" || lifecycle.lastTimezone == nil || *lifecycle.lastTimezone != "Europe/Prague" {
		t.Fatalf("combined passed name=%v timezone=%v", lifecycle.lastName, lifecycle.lastTimezone)
	}

	empty := &lifecycleFake{}
	r = householdRouter(&fakeService{}, empty)
	if w := serve(t, r, http.MethodPatch, target, `{}`, ifMatch); w.Code != 400 || problemCode(t, w) != "invalid_request" {
		t.Fatalf("empty object status=%d body=%s", w.Code, w.Body)
	}
	if len(empty.calls) != 0 {
		t.Fatalf("empty object reached the service: %v", empty.calls)
	}
}

// An invalid timezone is the service's 422 with field timezone and code
// invalid_iana_timezone; the transport maps it without a new code path.
func TestUpdateHouseholdTimezoneValidationProblem(t *testing.T) {
	r := householdRouter(&fakeService{}, &lifecycleFake{renameErr: &household.ValidationError{Field: "timezone", Code: "invalid_iana_timezone"}})
	w := serve(t, r, http.MethodPatch, "/api/v1/households/"+memberID, `{"timezone":"Nowhere/Nothing"}`, map[string]string{"If-Match": `"1"`})
	if w.Code != 422 {
		t.Fatalf("status=%d body=%s", w.Code, w.Body)
	}
	var body map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &body)
	if body["field"] != "timezone" || body["code"] != "invalid_iana_timezone" {
		t.Fatalf("problem=%s", w.Body)
	}
}

func withContentType(headers map[string]string, contentType string) map[string]string {
	out := map[string]string{"Content-Type": contentType}
	for key, value := range headers {
		out[key] = value
	}
	return out
}

// A membership removed after a committed rename must not turn the successful
// rename into a 404: the read failure is reported as 503.
func TestRenameHouseholdPostCommitReadFailureIsUnavailable(t *testing.T) {
	lifecycle := &lifecycleFake{renamed: household.Household{ID: memberID, Name: "Home", Timezone: "UTC", Version: 2}}
	svc := &fakeService{viewerRole: household.RoleAdmin, err: household.ErrNotFound}
	r := householdRouter(svc, lifecycle)
	w := serve(t, r, http.MethodPatch, "/api/v1/households/"+memberID, renameBody, map[string]string{"If-Match": `"1"`})
	if w.Code != 503 || problemCode(t, w) != "unavailable" {
		t.Fatalf("status=%d body=%s", w.Code, w.Body)
	}
	if lifecycle.lastNameValue() != "Veselí home" {
		t.Fatalf("rename did not run before the read: name=%q", lifecycle.lastNameValue())
	}
}

func TestGetHouseholdDeletableAdminOnly(t *testing.T) {
	admin := &lifecycleFake{deletable: false}
	w := serve(t, householdRouter(&fakeService{viewerRole: household.RoleAdmin}, admin), http.MethodGet, "/api/v1/households/"+memberID, "", nil)
	requireStatus(t, w, http.StatusOK)
	var adminBody map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &adminBody)
	if v, ok := adminBody["deletable"]; !ok || v != false {
		t.Fatalf("admin GET must carry deletable=false when the last household: %s", w.Body)
	}

	member := &lifecycleFake{deletable: true}
	w = serve(t, householdRouter(&fakeService{viewerRole: household.RoleMember}, member), http.MethodGet, "/api/v1/households/"+memberID, "", nil)
	requireStatus(t, w, http.StatusOK)
	var memberBody map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &memberBody)
	if _, ok := memberBody["deletable"]; ok {
		t.Fatalf("member GET must omit deletable: %s", w.Body)
	}
	for _, call := range member.calls {
		if call == "Deletable" {
			t.Fatalf("member GET must not compute deletable: %v", member.calls)
		}
	}
}

func TestGetHouseholdDeletableCountFailureIsUnavailable(t *testing.T) {
	r := householdRouter(&fakeService{viewerRole: household.RoleAdmin}, &lifecycleFake{deletableErr: errors.New(secretErr)})
	w := serve(t, r, http.MethodGet, "/api/v1/households/"+memberID, "", nil)
	if w.Code != 503 || problemCode(t, w) != "unavailable" {
		t.Fatalf("status=%d body=%s", w.Code, w.Body)
	}
	if bytesContains(w.Body.Bytes(), secretErr) {
		t.Fatalf("infrastructure detail leaked: %s", w.Body)
	}
}

func bytesContains(data []byte, s string) bool {
	return strings.Contains(string(data), s)
}

// The admin routes share the rename and delete core. Each route runs the
// instance-admin pre-check first, so a non-admin never reaches the lifecycle.
func TestAdminRenameAndDeleteHTTPContract(t *testing.T) {
	lifecycle := &lifecycleFake{deletable: true, renamed: household.Household{ID: adminHouseholdID, Name: "Home", Timezone: "UTC", Version: 4, AdminCount: 1}}
	r := chi.NewRouter()
	NewAdmin(&instanceAdminFake{}, lifecycle, func(next http.Handler) http.Handler { return next }, func(context.Context) (string, bool) { return "instance-admin", true }).Register(r)
	target := "/api/v1/admin/households/" + adminHouseholdID

	w := serve(t, r, http.MethodPatch, target, renameBody, map[string]string{"If-Match": `"3"`})
	requireStatus(t, w, http.StatusOK)
	if w.Header().Get("ETag") != `"4"` {
		t.Fatalf("etag=%q", w.Header().Get("ETag"))
	}
	var body map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &body)
	if body["deletable"] != true {
		t.Fatalf("admin PATCH must carry deletable: %s", w.Body)
	}
	if body["adminCount"] != float64(1) {
		t.Fatalf("admin PATCH must carry the rename's adminCount: %s", w.Body)
	}
	if lifecycle.lastAuth != household.AuthorityInstanceAdmin {
		t.Fatalf("admin rename authority=%q", lifecycle.lastAuth)
	}

	w = serve(t, r, http.MethodDelete, target, "", map[string]string{"If-Match": `"4"`})
	if w.Code != 204 || lifecycle.lastAuth != household.AuthorityInstanceAdmin || lifecycle.lastExpected != 4 {
		t.Fatalf("admin delete status=%d auth=%q expected=%d", w.Code, lifecycle.lastAuth, lifecycle.lastExpected)
	}
}

// The admin PATCH takes a timezone-only body too, and hands the zone to the same core with the instance-admin authority.
func TestAdminUpdateTimezoneOnlyPassesThrough(t *testing.T) {
	lifecycle := &lifecycleFake{renamed: household.Household{ID: adminHouseholdID, Name: "Home", Timezone: "Europe/Prague", Version: 4}}
	r := chi.NewRouter()
	NewAdmin(&instanceAdminFake{}, lifecycle, func(next http.Handler) http.Handler { return next }, func(context.Context) (string, bool) { return "instance-admin", true }).Register(r)
	target := "/api/v1/admin/households/" + adminHouseholdID

	w := serve(t, r, http.MethodPatch, target, `{"timezone":"Europe/Prague"}`, map[string]string{"If-Match": `"3"`})
	requireStatus(t, w, http.StatusOK)
	if lifecycle.lastAuth != household.AuthorityInstanceAdmin || lifecycle.lastName != nil || lifecycle.lastTimezone == nil || *lifecycle.lastTimezone != "Europe/Prague" {
		t.Fatalf("admin timezone update auth=%q name=%v timezone=%v", lifecycle.lastAuth, lifecycle.lastName, lifecycle.lastTimezone)
	}
	if lifecycle.lastExpected != 3 {
		t.Fatalf("admin timezone update expected=%d", lifecycle.lastExpected)
	}
}

func TestAdminRenameAndDeleteRequireInstanceAdminFirst(t *testing.T) {
	lifecycle := &lifecycleFake{}
	service := &instanceAdminFake{gateErr: household.ErrInstanceAdminRequired}
	r := chi.NewRouter()
	NewAdmin(service, lifecycle, func(next http.Handler) http.Handler { return next }, func(context.Context) (string, bool) { return "u", true }).Register(r)
	target := "/api/v1/admin/households/" + adminHouseholdID

	for _, method := range []string{http.MethodPatch, http.MethodDelete} {
		w := serve(t, r, method, target, renameBody, map[string]string{"If-Match": `"1"`})
		if w.Code != 403 || problemCode(t, w) != "instance_admin_required" {
			t.Fatalf("%s status=%d body=%s", method, w.Code, w.Body)
		}
	}
	if len(lifecycle.calls) != 0 {
		t.Fatalf("lifecycle reached without the grant: %v", lifecycle.calls)
	}
}

func TestAdminListAndCreateOmitDeletable(t *testing.T) {
	service := &instanceAdminFake{households: []household.AdminHousehold{{ID: adminHouseholdID, Name: "Home", Timezone: "UTC"}}}
	lifecycle := &lifecycleFake{deletable: true}
	r := chi.NewRouter()
	NewAdmin(service, lifecycle, func(next http.Handler) http.Handler { return next }, func(context.Context) (string, bool) { return "u", true }).Register(r)
	w := serve(t, r, http.MethodGet, "/api/v1/admin/households", "", nil)
	requireStatus(t, w, http.StatusOK)
	if strings.Contains(w.Body.String(), "deletable") {
		t.Fatalf("list must not carry deletable: %s", w.Body)
	}
	for _, call := range lifecycle.calls {
		if call == "Deletable" {
			t.Fatalf("list must not compute deletable: %v", lifecycle.calls)
		}
	}
}
