package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/config"
	"github.com/bigtcze/tendo/backend/internal/platform/database"
	"github.com/bigtcze/tendo/backend/internal/platform/security"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// The foreign-ID matrix (#458 item 2) drives the production HTTP composition
// over real PostgreSQL. An admin of household A attacks household B through
// foreign paths, A paths carrying B identifiers, and A bodies referencing B
// subjects and accounts. Every refusal must answer the documented status and
// problem, leak nothing about B, and leave every public table byte-identical.
// Each refused request is then replayed by its legitimate owner against a
// fresh seed, so a refusal that only came from a malformed request, or a
// digest that cannot see the write, fails the test. The attacks run twice: as a
// plain household admin, and as an instance administrator who is not a member
// of household B. ADR 0020 keeps instance authority on /api/v1/admin/... only,
// so the grant must not open a single household route.

const foreignPublicURL = "http://127.0.0.1"

// unknownID is a well-formed UUID that names nothing in any household.
const unknownID = "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b99"

var notFoundProblem = map[string]any{"type": "about:blank", "title": "Not Found", "status": float64(404), "code": "not_found"}

type foreignMatrix struct {
	t      *testing.T
	ctx    context.Context
	admin  *pgxpool.Pool
	app    *pgxpool.Pool
	hash   string
	tokens map[string]string
}

type foreignSeed struct {
	householdA, householdB                     string
	mallory, alice, victor, bob                string
	subjectA, personMallory, spareA            string
	subjectB, personBob, spareB                string
	itemA, itemB, itemBDone, completionB, invB string
}

// actorID maps an attack's actor login to the seeded account it authenticates
// as. An actor that is not a seeded login maps to no account, so any stamp on
// it is a foreign write.
func (s foreignSeed) actorID(login string) string {
	switch login {
	case "mallory":
		return s.mallory
	case "alice":
		return s.alice
	case "victor":
		return s.victor
	case "bob":
		return s.bob
	}
	return ""
}

type foreignRequest struct {
	actor, method, path, body, ifMatch, idem string
}

type foreignCase struct {
	name   string
	attack foreignRequest
	status int
	code   string // problem code of a refusal; empty for a 200 filtered read
	field  string
	// unknown is the attack with the foreign reference replaced by unknownID;
	// its refusal must be byte-identical, so nothing distinguishes a foreign
	// reference from a missing one.
	unknown *foreignRequest
	// summary marks a filtered summary read whose counters must all be zero.
	summary bool
	// control is the same operation by its legitimate owner. A control that
	// writes must change the digest; a read or refused control must not.
	control         *foreignRequest
	controlStatus   int
	controlContains string
}

func newForeignMatrix(t *testing.T) *foreignMatrix {
	t.Helper()
	appURL, adminURL := os.Getenv("TEST_DATABASE_URL"), os.Getenv("TEST_DATABASE_ADMIN_URL")
	if appURL == "" && adminURL == "" {
		// The unit gate runs this package without PostgreSQL; the integration
		// gate (scripts/setup-integration.sh) always supplies both variables.
		t.Skip("real PostgreSQL integration environment is not configured")
	}
	if appURL == "" || adminURL == "" {
		t.Fatal("TEST_DATABASE_URL and TEST_DATABASE_ADMIN_URL are both required for the real PostgreSQL foreign-ID matrix")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Minute)
	t.Cleanup(cancel)
	open := func(url string) *pgxpool.Pool {
		pool, err := pgxpool.New(ctx, url)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(pool.Close)
		return pool
	}
	m := &foreignMatrix{t: t, ctx: ctx, admin: open(adminURL), app: open(appURL), tokens: map[string]string{}}
	if err := database.Migrate(ctx, m.admin); err != nil {
		t.Fatal(err)
	}
	hash, err := security.HashPassword("correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	m.hash = hash
	for i, actor := range []string{"mallory", "alice", "victor", "bob"} {
		m.tokens[actor] = base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{byte(i + 1)}, 32))
	}
	t.Cleanup(func() {
		m.exec(`TRUNCATE user_accounts, households, household_member_removals, mcp_clients CASCADE; UPDATE installation_state SET setup_required=true`)
	})
	return m
}

// with returns the matrix bound to a subtest, so helper failures are reported
// by the subtest that hit them.
func (m *foreignMatrix) with(t *testing.T) *foreignMatrix {
	bound := *m
	bound.t = t
	return &bound
}

func (m *foreignMatrix) exec(sql string, args ...any) {
	m.t.Helper()
	if _, err := m.admin.Exec(m.ctx, sql, args...); err != nil {
		m.t.Fatalf("%s: %v", sql, err)
	}
}

func (m *foreignMatrix) id(sql string, args ...any) string {
	m.t.Helper()
	var id string
	if err := m.admin.QueryRow(m.ctx, sql, args...).Scan(&id); err != nil {
		m.t.Fatalf("%s: %v", sql, err)
	}
	return id
}

// newApp builds the production handler, so every seed starts with fresh
// in-memory rate limiters.
func (m *foreignMatrix) newApp() http.Handler {
	m.t.Helper()
	app, err := productionApp(config.Config{PublicURL: foreignPublicURL, DBTimeout: 5 * time.Second}, m.app, fakeSPA, make(chan struct{}))
	if err != nil {
		m.t.Fatal(err)
	}
	return app
}

func (m *foreignMatrix) user(login string) string {
	m.t.Helper()
	id := m.id(`INSERT INTO user_accounts(login) VALUES ($1) RETURNING id::text`, login)
	m.exec(`INSERT INTO local_credentials(user_id, password_hash) VALUES ($1::uuid, $2)`, id, m.hash)
	digest := sha256.Sum256([]byte(m.tokens[login]))
	m.exec(`INSERT INTO user_sessions(user_id, token_hash, created_at, expires_at, sign_in_method)
		VALUES ($1::uuid, $2, now(), now()+interval '1 day', 'password')`, id, digest[:])
	return id
}

func (m *foreignMatrix) subject(householdID, kind, name, linked string) string {
	m.t.Helper()
	var link *string
	if linked != "" {
		link = &linked
	}
	return m.id(`INSERT INTO subjects(household_id, type, name, linked_user_id) VALUES ($1::uuid, $2, $3, $4::uuid) RETURNING id::text`, householdID, kind, name, link)
}

func (m *foreignMatrix) item(householdID, subjectID, title, responsible string) string {
	m.t.Helper()
	var owner *string
	if responsible != "" {
		owner = &responsible
	}
	return m.id(`INSERT INTO items(household_id, subject_id, title, responsible_user_id) VALUES ($1::uuid, $2::uuid, $3, $4::uuid) RETURNING id::text`, householdID, subjectID, title, owner)
}

// seed resets the installation to household A (admin mallory, member alice)
// and household B (admin victor, member bob) with subjects, member persons,
// items, a real completion receipt, a pending invitation and an outstanding
// password reset in B.
func (m *foreignMatrix) seed(app http.Handler) foreignSeed {
	m.t.Helper()
	m.exec(`TRUNCATE user_accounts, households, household_member_removals, mcp_clients CASCADE; UPDATE installation_state SET setup_required=false`)
	s := foreignSeed{
		householdA: m.id(`INSERT INTO households(name, timezone) VALUES ('Alpha home', 'UTC') RETURNING id::text`),
		householdB: m.id(`INSERT INTO households(name, timezone) VALUES ('Bravo secret home', 'UTC') RETURNING id::text`),
		mallory:    m.user("mallory"), alice: m.user("alice"), victor: m.user("victor"), bob: m.user("bob"),
	}
	for _, membership := range [][3]string{{s.mallory, s.householdA, "admin"}, {s.alice, s.householdA, "member"}, {s.victor, s.householdB, "admin"}, {s.bob, s.householdB, "member"}} {
		m.exec(`INSERT INTO household_memberships(user_id, household_id, role) VALUES ($1::uuid, $2::uuid, $3)`, membership[0], membership[1], membership[2])
	}
	m.exec(`UPDATE user_accounts SET default_household_id=$2::uuid WHERE id=$1::uuid`, s.victor, s.householdB)
	s.subjectA = m.subject(s.householdA, "home", "Alpha flat", "")
	s.personMallory = m.subject(s.householdA, "person", "Mallory", s.mallory)
	s.spareA = m.subject(s.householdA, "person", "Alpha lodger", "")
	s.subjectB = m.subject(s.householdB, "vehicle", "Bravo secret car", "")
	s.personBob = m.subject(s.householdB, "person", "Bravo secret Bob", s.bob)
	s.spareB = m.subject(s.householdB, "person", "Bravo secret lodger", "")
	s.itemA = m.item(s.householdA, s.subjectA, "Alpha boiler", s.mallory)
	s.itemB = m.item(s.householdB, s.subjectB, "Bravo secret oil", "")
	s.itemBDone = m.item(s.householdB, s.subjectB, "Bravo secret tyres", "")
	// Seeded timestamps sit an hour in the past: the server clock stamps the
	// later revocation, and revoked_at >= created_at must hold despite skew
	// between the test host and the database container.
	s.invB = m.id(`INSERT INTO household_invitations(household_id, created_by_user_id, creation_key, token_hash, created_at, expires_at)
		VALUES ($1::uuid, $2::uuid, 'seed-invitation', decode(md5(random()::text)||md5(random()::text), 'hex'), now()-interval '1 hour', now()+interval '7 days') RETURNING id::text`, s.householdB, s.victor)
	m.exec(`INSERT INTO password_reset_tokens(household_id, target_user_id, created_by_user_id, token_hash, created_at, expires_at)
		VALUES ($1::uuid, $2::uuid, $3::uuid, decode(md5(random()::text)||md5(random()::text), 'hex'), now()-interval '1 hour', now()+interval '1 hour')`, s.householdB, s.bob, s.victor)
	w := m.do(app, foreignRequest{"victor", http.MethodPost, householdPath(s.householdB, "/items/"+s.itemBDone+"/completions"), "{}", "1", "seed-completion"})
	if w.Code != http.StatusCreated {
		m.t.Fatalf("seed completion status=%d body=%s", w.Code, w.Body)
	}
	var created struct{ ID string }
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil || created.ID == "" {
		m.t.Fatalf("seed completion body=%s err=%v", w.Body, err)
	}
	s.completionB = created.ID
	return s
}

// secrets are household B facts household A must never observe.
func (s foreignSeed) secrets() []string {
	return []string{s.householdB, s.victor, s.bob, s.subjectB, s.personBob, s.spareB, s.itemB, s.itemBDone, s.completionB, s.invB, "Bravo", "victor", "bob"}
}

func householdPath(householdID, rest string) string {
	return "/api/v1/households/" + householdID + rest
}

func (m *foreignMatrix) do(app http.Handler, r foreignRequest) *httptest.ResponseRecorder {
	var body io.Reader
	if r.body != "" {
		body = strings.NewReader(r.body)
	}
	req := httptest.NewRequest(r.method, foreignPublicURL+r.path, body)
	req.Header.Set("Origin", foreignPublicURL)
	if r.body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if r.ifMatch != "" {
		req.Header.Set("If-Match", `"`+r.ifMatch+`"`)
	}
	if r.idem != "" {
		req.Header.Set("Idempotency-Key", r.idem)
	}
	req.AddCookie(&http.Cookie{Name: "tendo_session", Value: m.tokens[r.actor]})
	w := httptest.NewRecorder()
	app.ServeHTTP(w, req)
	return w
}

// activityStamps reads every account's last_activity_at, keyed by user ID.
func (m *foreignMatrix) activityStamps() map[string]string {
	m.t.Helper()
	rows, err := m.admin.Query(m.ctx, `SELECT id::text, coalesce(last_activity_at::text, '') FROM user_accounts`)
	if err != nil {
		m.t.Fatal(err)
	}
	defer rows.Close()
	stamps := map[string]string{}
	for rows.Next() {
		var id, at string
		if err := rows.Scan(&id, &at); err != nil {
			m.t.Fatal(err)
		}
		stamps[id] = at
	}
	if err := rows.Err(); err != nil {
		m.t.Fatal(err)
	}
	return stamps
}

// stampsOnlyActor fails unless the only account whose last_activity_at changed
// is the actor's own row (ADR 0030). The digest drops only the actor's stamp, so
// this is the check that stops a request from stamping a foreign account.
func (m *foreignMatrix) stampsOnlyActor(before, after map[string]string, actor string) {
	m.t.Helper()
	for id, at := range after {
		if before[id] != at && id != actor {
			m.t.Fatalf("request for %s stamped foreign account %s: %q -> %q", actor, id, before[id], at)
		}
	}
}

// digest renders every row of every public table, all columns, in a stable
// order, so any insert, update or delete anywhere changes the result. The
// acting account's last_activity_at (ADR 0030) is the one stamp an
// authenticated request may write, so it is left out for actor only; every
// other account's stamp is compared, and so is every other column.
func (m *foreignMatrix) digest(actor string) string {
	m.t.Helper()
	rows, err := m.admin.Query(m.ctx, `SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`)
	if err != nil {
		m.t.Fatal(err)
	}
	tables, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil || len(tables) == 0 {
		m.t.Fatalf("list tables=%v err=%v", tables, err)
	}
	parts := make([]string, 0, len(tables))
	for _, table := range tables {
		var digest string
		query := `SELECT count(*)::text||':'||coalesce(md5(string_agg(r::text, ',' ORDER BY r::text)), '-') FROM public.` + pgx.Identifier{table}.Sanitize() + ` r`
		var args []any
		if table == "user_accounts" {
			// Only the acting row loses its stamp; every other row keeps it.
			query = `SELECT count(*)::text||':'||coalesce(md5(string_agg(j::text, ',' ORDER BY j::text)), '-') FROM (SELECT CASE WHEN r.id = $1::uuid THEN to_jsonb(r) - 'last_activity_at' ELSE to_jsonb(r) END AS j FROM public.user_accounts r) s`
			args = []any{actor}
		}
		if err := m.admin.QueryRow(m.ctx, query, args...).Scan(&digest); err != nil {
			m.t.Fatalf("digest %s: %v", table, err)
		}
		parts = append(parts, table+"="+digest)
	}
	return strings.Join(parts, " ")
}

func foreignCases(s foreignSeed) []foreignCase {
	a, b := func(rest string) string { return householdPath(s.householdA, rest) }, func(rest string) string { return householdPath(s.householdB, rest) }
	get := func(actor, path string) *foreignRequest {
		return &foreignRequest{actor: actor, method: http.MethodGet, path: path}
	}
	notFound := func(name string, attack foreignRequest, control *foreignRequest, controlStatus int) foreignCase {
		return foreignCase{name: name, attack: attack, status: http.StatusNotFound, code: "not_found", control: control, controlStatus: controlStatus}
	}
	invalidRef := func(name string, attack foreignRequest, foreignID, field string, control *foreignRequest, controlStatus int) foreignCase {
		unknown := attack
		unknown.body = strings.ReplaceAll(attack.body, foreignID, unknownID)
		return foreignCase{name: name, attack: attack, status: http.StatusUnprocessableEntity, code: "invalid_reference", field: field,
			unknown: &unknown, control: control, controlStatus: controlStatus}
	}
	zeroSummary := func(name, filter, foreignID, ownID string) foreignCase {
		return foreignCase{name: name, attack: *get("mallory", a("/items/summary?"+filter+"="+foreignID)), status: http.StatusOK, summary: true,
			control: get("mallory", a("/items/summary?"+filter+"="+ownID)), controlStatus: http.StatusOK, controlContains: `"total":1`}
	}
	emptyRead := func(name, attackPath, controlPath, contains string) foreignCase {
		return foreignCase{name: name, attack: *get("mallory", attackPath), status: http.StatusOK, control: get("mallory", controlPath), controlStatus: http.StatusOK, controlContains: contains}
	}
	transfer := func(subjectID, currentID string) string {
		return `{"subjectId":"` + subjectID + `","subjectVersion":1,"currentSubjectId":"` + currentID + `","currentSubjectVersion":1}`
	}
	var cases []foreignCase
	// Foreign household path: every household-scoped read and write is 404.
	for _, read := range []struct{ name, rest string }{
		{"get household", ""}, {"list members", "/members"}, {"list subjects", "/subjects"}, {"get subject", "/subjects/" + s.subjectB},
		{"list items", "/items"}, {"item summary", "/items/summary"}, {"get item", "/items/" + s.itemB},
		{"list completions", "/items/" + s.itemBDone + "/completions"}, {"get member person", "/members/" + s.bob + "/person"},
		{"list accounts", "/accounts"}, {"get account", "/accounts/" + s.bob}, {"list invitations", "/invitations"},
	} {
		cases = append(cases, notFound("foreign path "+read.name, *get("mallory", b(read.rest)), get("victor", b(read.rest)), http.StatusOK))
	}
	for _, write := range []struct {
		name   string
		r      foreignRequest
		status int
	}{
		{"create subject", foreignRequest{method: http.MethodPost, path: b("/subjects"), body: `{"name":"Shed","type":"home"}`, idem: "matrix-subject"}, http.StatusCreated},
		{"update subject", foreignRequest{method: http.MethodPatch, path: b("/subjects/" + s.subjectB), body: `{"name":"Renamed"}`, ifMatch: "1"}, http.StatusOK},
		{"transfer member person", foreignRequest{method: http.MethodPut, path: b("/members/" + s.bob + "/person"), body: transfer(s.spareB, s.personBob)}, http.StatusOK},
		{"create item", foreignRequest{method: http.MethodPost, path: b("/items"), body: `{"title":"Planted","subjectId":"` + s.subjectB + `"}`, idem: "matrix-item"}, http.StatusCreated},
		{"update item", foreignRequest{method: http.MethodPatch, path: b("/items/" + s.itemB), body: `{"title":"Renamed"}`, ifMatch: "1"}, http.StatusOK},
		{"complete item", foreignRequest{method: http.MethodPost, path: b("/items/" + s.itemB + "/completions"), body: "{}", ifMatch: "1", idem: "matrix-complete"}, http.StatusCreated},
		{"undo completion", foreignRequest{method: http.MethodPatch, path: b("/items/" + s.itemBDone + "/completions/" + s.completionB), body: `{"undone":true}`, ifMatch: "2"}, http.StatusOK},
		{"create invitation", foreignRequest{method: http.MethodPost, path: b("/invitations"), body: "{}", idem: "matrix-invitation"}, http.StatusCreated},
		{"revoke invitation", foreignRequest{method: http.MethodDelete, path: b("/invitations/" + s.invB)}, http.StatusNoContent},
		{"change account role", foreignRequest{method: http.MethodPatch, path: b("/accounts/" + s.bob), body: `{"role":"admin"}`, ifMatch: "1"}, http.StatusOK},
		{"remove account", foreignRequest{method: http.MethodDelete, path: b("/accounts/" + s.bob), ifMatch: "1"}, http.StatusNoContent},
		{"issue password reset", foreignRequest{method: http.MethodPost, path: b("/accounts/" + s.bob + "/password-reset"), body: "{}"}, http.StatusCreated},
		{"revoke password reset", foreignRequest{method: http.MethodDelete, path: b("/accounts/" + s.bob + "/password-reset")}, http.StatusNoContent},
	} {
		attack, control := write.r, write.r
		attack.actor, control.actor = "mallory", "victor"
		cases = append(cases, notFound("foreign path "+write.name, attack, &control, write.status))
	}
	// Direct add into a foreign household (ADR 0029): the household admin check
	// runs before any login lookup, so a non-member gets 404 for any login.
	cases = append(cases, notFound("foreign path add account directly",
		foreignRequest{actor: "mallory", method: http.MethodPost, path: b("/accounts"), body: `{"login":"nobody_matrix"}`}, nil, 0))
	// Own household path carrying household B identifiers: 404, never a write.
	for _, mixed := range []struct {
		name          string
		r             foreignRequest
		control       *foreignRequest
		controlStatus int
	}{
		{"get item", foreignRequest{method: http.MethodGet, path: a("/items/" + s.itemB)}, get("victor", b("/items/"+s.itemB)), http.StatusOK},
		{"update item", foreignRequest{method: http.MethodPatch, path: a("/items/" + s.itemB), body: `{"title":"Renamed"}`, ifMatch: "1"},
			&foreignRequest{"victor", http.MethodPatch, b("/items/" + s.itemB), `{"title":"Renamed"}`, "1", ""}, http.StatusOK},
		{"complete item", foreignRequest{method: http.MethodPost, path: a("/items/" + s.itemB + "/completions"), body: "{}", ifMatch: "1", idem: "matrix-complete"},
			&foreignRequest{"victor", http.MethodPost, b("/items/" + s.itemB + "/completions"), "{}", "1", "matrix-complete"}, http.StatusCreated},
		{"list completions", foreignRequest{method: http.MethodGet, path: a("/items/" + s.itemBDone + "/completions")}, get("victor", b("/items/"+s.itemBDone+"/completions")), http.StatusOK},
		{"undo completion", foreignRequest{method: http.MethodPatch, path: a("/items/" + s.itemBDone + "/completions/" + s.completionB), body: `{"undone":true}`, ifMatch: "2"},
			&foreignRequest{"victor", http.MethodPatch, b("/items/" + s.itemBDone + "/completions/" + s.completionB), `{"undone":true}`, "2", ""}, http.StatusOK},
		{"undo foreign completion on own item", foreignRequest{method: http.MethodPatch, path: a("/items/" + s.itemA + "/completions/" + s.completionB), body: `{"undone":true}`, ifMatch: "1"}, nil, 0},
		{"get subject", foreignRequest{method: http.MethodGet, path: a("/subjects/" + s.subjectB)}, get("victor", b("/subjects/"+s.subjectB)), http.StatusOK},
		{"update subject", foreignRequest{method: http.MethodPatch, path: a("/subjects/" + s.subjectB), body: `{"name":"Renamed"}`, ifMatch: "1"},
			&foreignRequest{"victor", http.MethodPatch, b("/subjects/" + s.subjectB), `{"name":"Renamed"}`, "1", ""}, http.StatusOK},
		{"get foreign member person", foreignRequest{method: http.MethodGet, path: a("/members/" + s.bob + "/person")}, get("victor", b("/members/"+s.bob+"/person")), http.StatusOK},
		{"transfer foreign member", foreignRequest{method: http.MethodPut, path: a("/members/" + s.bob + "/person"), body: transfer(s.spareB, s.personBob)},
			&foreignRequest{"victor", http.MethodPut, b("/members/" + s.bob + "/person"), transfer(s.spareB, s.personBob), "", ""}, http.StatusOK},
		{"transfer own member from foreign current subject", foreignRequest{method: http.MethodPut, path: a("/members/" + s.mallory + "/person"), body: transfer(s.spareA, s.personBob)},
			&foreignRequest{"mallory", http.MethodPut, a("/members/" + s.mallory + "/person"), transfer(s.spareA, s.personMallory), "", ""}, http.StatusOK},
		{"transfer own member to foreign subject", foreignRequest{method: http.MethodPut, path: a("/members/" + s.mallory + "/person"), body: transfer(s.spareB, s.personMallory)},
			&foreignRequest{"mallory", http.MethodPut, a("/members/" + s.mallory + "/person"), transfer(s.spareA, s.personMallory), "", ""}, http.StatusOK},
		{"get foreign account", foreignRequest{method: http.MethodGet, path: a("/accounts/" + s.bob)}, get("victor", b("/accounts/"+s.bob)), http.StatusOK},
		{"change foreign account role", foreignRequest{method: http.MethodPatch, path: a("/accounts/" + s.bob), body: `{"role":"admin"}`, ifMatch: "1"},
			&foreignRequest{"victor", http.MethodPatch, b("/accounts/" + s.bob), `{"role":"admin"}`, "1", ""}, http.StatusOK},
		{"remove foreign account", foreignRequest{method: http.MethodDelete, path: a("/accounts/" + s.bob), ifMatch: "1"},
			&foreignRequest{"victor", http.MethodDelete, b("/accounts/" + s.bob), "", "1", ""}, http.StatusNoContent},
		{"issue foreign password reset", foreignRequest{method: http.MethodPost, path: a("/accounts/" + s.bob + "/password-reset"), body: "{}"},
			&foreignRequest{"victor", http.MethodPost, b("/accounts/" + s.bob + "/password-reset"), "{}", "", ""}, http.StatusCreated},
		{"revoke foreign password reset", foreignRequest{method: http.MethodDelete, path: a("/accounts/" + s.bob + "/password-reset")},
			&foreignRequest{"victor", http.MethodDelete, b("/accounts/" + s.bob + "/password-reset"), "", "", ""}, http.StatusNoContent},
		{"revoke foreign invitation", foreignRequest{method: http.MethodDelete, path: a("/invitations/" + s.invB)},
			&foreignRequest{"victor", http.MethodDelete, b("/invitations/" + s.invB), "", "", ""}, http.StatusNoContent},
	} {
		attack := mixed.r
		attack.actor = "mallory"
		cases = append(cases, notFound("own path with foreign id: "+mixed.name, attack, mixed.control, mixed.controlStatus))
	}
	// Own household bodies referencing household B: 422 invalid_reference.
	cases = append(cases,
		invalidRef("create item with foreign subject", foreignRequest{"mallory", http.MethodPost, a("/items"), `{"title":"Planted","subjectId":"` + s.subjectB + `"}`, "", "matrix-ref-1"}, s.subjectB, "subjectId",
			&foreignRequest{"mallory", http.MethodPost, a("/items"), `{"title":"Planted","subjectId":"` + s.subjectA + `"}`, "", "matrix-ref-1"}, http.StatusCreated),
		invalidRef("create item with foreign responsible", foreignRequest{"mallory", http.MethodPost, a("/items"), `{"title":"Planted","subjectId":"` + s.subjectA + `","responsibleUserId":"` + s.bob + `"}`, "", "matrix-ref-2"}, s.bob, "responsibleUserId",
			&foreignRequest{"mallory", http.MethodPost, a("/items"), `{"title":"Planted","subjectId":"` + s.subjectA + `","responsibleUserId":"` + s.alice + `"}`, "", "matrix-ref-2"}, http.StatusCreated),
		invalidRef("update item to foreign subject", foreignRequest{"mallory", http.MethodPatch, a("/items/" + s.itemA), `{"subjectId":"` + s.subjectB + `"}`, "1", ""}, s.subjectB, "subjectId",
			&foreignRequest{"mallory", http.MethodPatch, a("/items/" + s.itemA), `{"subjectId":"` + s.personMallory + `"}`, "1", ""}, http.StatusOK),
		invalidRef("update item to foreign responsible", foreignRequest{"mallory", http.MethodPatch, a("/items/" + s.itemA), `{"responsibleUserId":"` + s.bob + `"}`, "1", ""}, s.bob, "responsibleUserId",
			&foreignRequest{"mallory", http.MethodPatch, a("/items/" + s.itemA), `{"responsibleUserId":"` + s.alice + `"}`, "1", ""}, http.StatusOK),
		// With a valid household A member the same body reaches 409
		// member_person_exists (links go through transfer), which proves the
		// 422 came from the reference check.
		invalidRef("create person linked to foreign account", foreignRequest{"mallory", http.MethodPost, a("/subjects"), `{"name":"Spy","type":"person","linkedUserId":"` + s.bob + `"}`, "", "matrix-ref-3"}, s.bob, "linkedUserId",
			&foreignRequest{"mallory", http.MethodPost, a("/subjects"), `{"name":"Spy","type":"person","linkedUserId":"` + s.alice + `"}`, "", "matrix-ref-3"}, http.StatusConflict),
		invalidRef("link subject to foreign account", foreignRequest{"mallory", http.MethodPatch, a("/subjects/" + s.spareA), `{"linkedUserId":"` + s.bob + `"}`, "1", ""}, s.bob, "linkedUserId",
			&foreignRequest{"mallory", http.MethodPatch, a("/subjects/" + s.spareA), `{"linkedUserId":"` + s.alice + `"}`, "1", ""}, http.StatusConflict),
		invalidRef("default household to foreign household", foreignRequest{"mallory", http.MethodPatch, "/api/v1/session", `{"defaultHouseholdId":"` + s.householdB + `"}`, "", ""}, s.householdB, "defaultHouseholdId",
			&foreignRequest{"mallory", http.MethodPatch, "/api/v1/session", `{"defaultHouseholdId":"` + s.householdA + `"}`, "", ""}, http.StatusOK),
		// Foreign filter values select nothing in the caller's household.
		emptyRead("filter items by foreign subject", a("/items?subjectId="+s.subjectB), a("/items?subjectId="+s.subjectA), s.itemA),
		emptyRead("filter items by foreign responsible", a("/items?responsibleUserId="+s.bob), a("/items?responsibleUserId="+s.mallory), s.itemA),
		emptyRead("filter subjects by foreign id", a("/subjects?id="+s.subjectB), a("/subjects?id="+s.subjectA), s.subjectA),
		zeroSummary("summarize items by foreign subject", "subjectId", s.subjectB, s.subjectA),
		zeroSummary("summarize items by foreign responsible", "responsibleUserId", s.bob, s.mallory),
	)
	return cases
}

func TestForeignHouseholdIDsAreRefusedWithoutWritesAgainstPostgres(t *testing.T) {
	m := newForeignMatrix(t)
	for _, attacker := range []struct {
		name          string
		instanceAdmin bool
	}{{"household admin", false}, {"instance admin non-member", true}} {
		t.Run(attacker.name, func(t *testing.T) {
			m := m.with(t)
			app := m.newApp()
			s := m.seed(app)
			if attacker.instanceAdmin {
				m.grantInstanceAdmin(app, s)
			}
			// The household list shows only the attacker's own household.
			list := m.do(app, foreignRequest{actor: "mallory", method: http.MethodGet, path: "/api/v1/households"})
			var page struct{ Items []struct{ ID string } }
			if err := json.Unmarshal(list.Body.Bytes(), &page); list.Code != http.StatusOK || err != nil || len(page.Items) != 1 || page.Items[0].ID != s.householdA {
				t.Fatalf("household list status=%d body=%s err=%v; want only household A", list.Code, list.Body, err)
			}
			for _, tc := range foreignCases(s) {
				t.Run("attack/"+tc.name, func(t *testing.T) {
					m := m.with(t)
					actor := s.actorID(tc.attack.actor)
					before := m.digest(actor)
					stampsBefore := m.activityStamps()
					w := m.do(app, tc.attack)
					after := m.digest(actor)
					checkForeignRefusal(t, tc, w, s.secrets())
					if after != before {
						t.Fatalf("refused request changed the database:\nbefore %s\nafter  %s", before, after)
					}
					m.stampsOnlyActor(stampsBefore, m.activityStamps(), actor)
					if tc.unknown == nil {
						return
					}
					missing := m.do(app, *tc.unknown)
					if missing.Code != w.Code || !bytes.Equal(missing.Body.Bytes(), w.Body.Bytes()) {
						t.Fatalf("foreign reference answered %d %s but an unknown one %d %s; want identical", w.Code, w.Body, missing.Code, missing.Body)
					}
					if m.digest(actor) != before {
						t.Fatal("refused unknown reference changed the database")
					}
				})
			}
		})
	}
	// Case names and controls do not depend on the seed, so the control list is
	// built here and each control rebuilds its case against a fresh seed.
	for i, tc := range foreignCases(foreignSeed{}) {
		if tc.control == nil {
			continue
		}
		t.Run("control/"+tc.name, func(t *testing.T) {
			m := m.with(t)
			app := m.newApp()
			s := m.seed(app)
			tc := foreignCases(s)[i]
			actor := s.actorID(tc.control.actor)
			before := m.digest(actor)
			w := m.do(app, *tc.control)
			if w.Code != tc.controlStatus {
				t.Fatalf("legitimate %s %s status=%d body=%s; want %d", tc.control.method, tc.control.path, w.Code, w.Body, tc.controlStatus)
			}
			if tc.controlContains != "" && !strings.Contains(w.Body.String(), tc.controlContains) {
				t.Fatalf("legitimate read body=%s; want it to contain %s", w.Body, tc.controlContains)
			}
			writes := tc.control.method != http.MethodGet && tc.controlStatus < http.StatusBadRequest
			if changed := m.digest(actor) != before; changed != writes {
				t.Fatalf("legitimate %s %s changed the database=%v; want %v", tc.control.method, tc.control.path, changed, writes)
			}
		})
	}
}

// TestForeignMCPGrantRevocationIsRefusedWithoutWritesAgainstPostgres: through
// the production composition, another account's connected app cannot be
// listed on GET /api/v1/mcp/grants or disconnected on DELETE
// /api/v1/mcp/grants/{grantId}, by a household admin or by an instance
// administrator. The refusal equals the one for an unknown grant and writes
// nothing; the owner's own request then revokes the same grant.
func TestForeignMCPGrantRevocationIsRefusedWithoutWritesAgainstPostgres(t *testing.T) {
	m := newForeignMatrix(t)
	for _, attacker := range []struct {
		name          string
		instanceAdmin bool
	}{{"household admin", false}, {"instance admin non-member", true}} {
		t.Run(attacker.name, func(t *testing.T) {
			m := m.with(t)
			app := m.newApp()
			s := m.seed(app)
			if attacker.instanceAdmin {
				m.grantInstanceAdmin(app, s)
			}
			m.exec(`INSERT INTO mcp_clients(client_id, client_name, redirect_uris, created_at)
				VALUES ('matrix-client-0001', 'Matrix client', ARRAY['https://client.test/callback'], now()-interval '1 hour')`)
			grant := m.id(`INSERT INTO mcp_grants(user_id, client_id, scopes, resource, created_at, expires_at)
				VALUES ($1::uuid, 'matrix-client-0001', ARRAY['tendo:read'], $2, now()-interval '1 hour', now()+interval '1 day') RETURNING id::text`,
				s.bob, foreignPublicURL+"/mcp")
			revoke := func(actor, grantID string) *httptest.ResponseRecorder {
				return m.do(app, foreignRequest{actor: actor, method: http.MethodDelete, path: "/api/v1/mcp/grants/" + grantID})
			}
			list := m.do(app, foreignRequest{actor: "mallory", method: http.MethodGet, path: "/api/v1/mcp/grants"})
			if list.Code != http.StatusOK || strings.Contains(list.Body.String(), grant) || !strings.Contains(list.Body.String(), `"items":[]`) {
				t.Fatalf("connected apps of the attacker status=%d body=%s; want an empty list", list.Code, list.Body)
			}
			if own := m.do(app, foreignRequest{actor: "bob", method: http.MethodGet, path: "/api/v1/mcp/grants"}); own.Code != http.StatusOK || !strings.Contains(own.Body.String(), grant) {
				t.Fatalf("connected apps of the owner status=%d body=%s; want the grant", own.Code, own.Body)
			}
			before := m.digest(s.mallory)
			w := revoke("mallory", grant)
			if m.digest(s.mallory) != before {
				t.Fatal("refused grant revocation changed the database")
			}
			want := map[string]any{"type": "about:blank", "title": "Not Found", "status": float64(404), "code": "mcp_grant_not_found"}
			var problem map[string]any
			if err := json.Unmarshal(w.Body.Bytes(), &problem); w.Code != http.StatusNotFound || err != nil || !reflect.DeepEqual(problem, want) {
				t.Fatalf("foreign grant revocation status=%d body=%s; want 404 %v", w.Code, w.Body, want)
			}
			if missing := revoke("mallory", unknownID); missing.Code != w.Code || !bytes.Equal(missing.Body.Bytes(), w.Body.Bytes()) {
				t.Fatalf("foreign grant answered %d %s but an unknown one %d %s; want identical", w.Code, w.Body, missing.Code, missing.Body)
			}
			if m.digest(s.mallory) != before {
				t.Fatal("refused unknown grant revocation changed the database")
			}
			if own := revoke("bob", grant); own.Code != http.StatusNoContent {
				t.Fatalf("owner revocation status=%d body=%s; want 204", own.Code, own.Body)
			}
			if got := m.id(`SELECT coalesce(revoke_reason, 'live') FROM mcp_grants WHERE id=$1::uuid`, grant); got != "user" {
				t.Fatalf("grant after the owner's revocation=%s; want revoked by the user", got)
			}
		})
	}
}

// grantInstanceAdmin makes mallory a live instance administrator and proves
// the grant works: the admin center shows household B to her. So a refusal in
// the matrix cannot come from a grant the server does not honour.
func (m *foreignMatrix) grantInstanceAdmin(app http.Handler, s foreignSeed) {
	m.t.Helper()
	m.exec(`INSERT INTO instance_admins(user_id, granted_at, grant_source) VALUES ($1::uuid, now()-interval '1 hour', 'cli')`, s.mallory)
	w := m.do(app, foreignRequest{actor: "mallory", method: http.MethodGet, path: "/api/v1/admin/households/" + s.householdB})
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "Bravo secret home") {
		m.t.Fatalf("instance admin reads household B in the admin center: status=%d body=%s; want 200 with its name", w.Code, w.Body)
	}
	w = m.do(app, foreignRequest{actor: "mallory", method: http.MethodGet, path: "/api/v1/session"})
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"instanceAdmin":true`) {
		m.t.Fatalf("session of the instance admin: status=%d body=%s; want instanceAdmin true", w.Code, w.Body)
	}
}

func checkForeignRefusal(t *testing.T, tc foreignCase, w *httptest.ResponseRecorder, secrets []string) {
	t.Helper()
	if w.Code != tc.status {
		t.Fatalf("%s %s status=%d body=%s; want %d", tc.attack.method, tc.attack.path, w.Code, w.Body, tc.status)
	}
	for _, secret := range secrets {
		if strings.Contains(w.Body.String(), secret) {
			t.Fatalf("response leaks household B fact %q: %s", secret, w.Body)
		}
	}
	if tc.summary {
		var counts map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &counts); err != nil || len(counts) < 2 {
			t.Fatalf("summary body=%s err=%v", w.Body, err)
		}
		for key, value := range counts {
			if key != "evaluatedOn" && value != float64(0) {
				t.Fatalf("summary %s=%v for a foreign filter; want every counter zero: %s", key, value, w.Body)
			}
		}
		return
	}
	if tc.code == "" {
		var page struct{ Items []json.RawMessage }
		if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil || page.Items == nil || len(page.Items) != 0 {
			t.Fatalf("filtered read body=%s err=%v; want an empty page", w.Body, err)
		}
		return
	}
	if w.Header().Get("Content-Type") != "application/problem+json" || w.Header().Get("ETag") != "" || w.Header().Get("Location") != "" || len(w.Header().Values("Set-Cookie")) != 0 {
		t.Fatalf("refusal headers=%v; want problem+json without ETag, Location or Set-Cookie", w.Header())
	}
	var problem map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &problem); err != nil {
		t.Fatalf("problem body=%s err=%v", w.Body, err)
	}
	if tc.status == http.StatusNotFound {
		if !reflect.DeepEqual(problem, notFoundProblem) {
			t.Fatalf("problem=%v; want exactly the indistinguishable %v", problem, notFoundProblem)
		}
		return
	}
	if problem["code"] != tc.code || problem["field"] != tc.field {
		t.Fatalf("problem=%v; want code %q field %q", problem, tc.code, tc.field)
	}
}
