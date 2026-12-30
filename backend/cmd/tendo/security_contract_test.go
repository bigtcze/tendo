package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/config"
	"github.com/bigtcze/tendo/backend/internal/platform/httpx"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// contractOperation is one OpenAPI operation and its declared security scheme.
// scheme is "" for operations declared with `security: []`.
type contractOperation struct{ method, path, scheme string }

var (
	contractPathLine     = regexp.MustCompile(`^  (/\S*):$`)
	contractMethodLine   = regexp.MustCompile(`^    (get|put|post|patch|delete):$`)
	contractSecurityLine = regexp.MustCompile(`^      security:\s*(.*)$`)
	contractSchemeLine   = regexp.MustCompile(`^        - ([A-Za-z]+): \[\]$`)
	contractInlineScheme = regexp.MustCompile(`^\[\{ ([A-Za-z]+): \[\] \}\]$`)
	contractPathKeyLine  = regexp.MustCompile(`^    ([A-Za-z$-]+):`)
	contractListEntry    = regexp.MustCompile(`^        - `)
)

// readContractSecurity extracts the per-operation security requirement from
// api/openapi.yaml. It fails closed: every operation must declare security
// explicitly with a single known scheme or `[]`, so a new operation or a
// compound requirement cannot silently escape this test.
func readContractSecurity(t *testing.T) []contractOperation {
	t.Helper()
	f, err := os.Open("../../../api/openapi.yaml")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var ops []contractOperation
	var path string
	current := -1
	pendingList, consumedList := false, false
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 1<<20), 1<<20)
	for scanner.Scan() {
		line := scanner.Text()
		if line == "components:" {
			break
		}
		if pendingList {
			pendingList = false
			m := contractSchemeLine.FindStringSubmatch(line)
			if m == nil {
				t.Fatalf("%s %s: unsupported security list entry %q", ops[current].method, ops[current].path, line)
			}
			ops[current].scheme = m[1]
			consumedList = true
			continue
		}
		if consumedList {
			consumedList = false
			if contractListEntry.MatchString(line) {
				t.Fatalf("%s %s: alternative security requirements are not supported by this test: %q", ops[current].method, ops[current].path, line)
			}
		}
		if m := contractPathLine.FindStringSubmatch(line); m != nil {
			path, current = m[1], -1
			continue
		}
		if m := contractMethodLine.FindStringSubmatch(line); m != nil {
			ops = append(ops, contractOperation{method: strings.ToUpper(m[1]), path: path, scheme: "?"})
			current = len(ops) - 1
			continue
		}
		if m := contractPathKeyLine.FindStringSubmatch(line); m != nil {
			switch m[1] {
			case "summary", "description", "parameters", "servers":
			default:
				t.Fatalf("%s: unsupported path item key %q", path, m[1])
			}
			current = -1
			continue
		}
		if m := contractSecurityLine.FindStringSubmatch(line); m != nil && current >= 0 {
			switch value := strings.TrimSpace(m[1]); {
			case value == "[]":
				ops[current].scheme = ""
			case value == "":
				pendingList = true
			case contractInlineScheme.MatchString(value):
				ops[current].scheme = contractInlineScheme.FindStringSubmatch(value)[1]
			default:
				t.Fatalf("%s %s: unsupported security requirement %q", ops[current].method, ops[current].path, value)
			}
		}
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	for _, op := range ops {
		switch op.scheme {
		case "", "SessionCookie", "SetupToken", "McpBearer":
		default:
			t.Fatalf("%s %s: missing or unknown security scheme %q", op.method, op.path, op.scheme)
		}
	}
	if len(ops) < 25 {
		t.Fatalf("parsed only %d contract operations; parser out of sync with api/openapi.yaml", len(ops))
	}
	return ops
}

var contractPathParam = regexp.MustCompile(`\{[A-Za-z]+\}`)

// TestComposedRoutesEnforceContractSecurity replaces the generated
// SessionCookieScopes/SetupTokenScopes constants that oapi-codegen v2.8.0 no
// longer emits. Those constants never enforced anything; this test checks the
// real production composition instead: every /api/v1 contract operation is
// routed, SessionCookie operations reject a missing or duplicated session cookie
// with 401 before any persistence and authenticate a well-formed cookie against
// the session store before the handler runs, SetupToken operations reject a missing token
// with 401, and public operations are not guarded by session authentication.
func TestComposedRoutesEnforceContractSecurity(t *testing.T) {
	// The pool connects lazily to a closed port, so any handler that reaches
	// persistence fails fast with 503 instead of a security status.
	pool, err := pgxpool.New(t.Context(), "postgres://tendo@127.0.0.1:1/tendo?connect_timeout=1")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	cfg := config.Config{
		PublicURL:        "http://127.0.0.1",
		SetupToken:       strings.Repeat("A", 43) + "=",
		OIDCIssuer:       "http://127.0.0.1:1",
		OIDCClientID:     "client",
		OIDCClientSecret: "secret",
		OIDCDisplayName:  "Contract IdP",
	}
	routes := chi.NewRouter()
	if err := registerAPI(routes, cfg, pool, compositionOverrides{}); err != nil {
		t.Fatal(err)
	}

	registered := map[string]bool{}
	if err := chi.Walk(routes, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		registered[method+" "+route] = true
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	const validSetup = `{"login":"owner_contract","password":"correct horse battery","householdName":"Home","timezone":"Europe/Prague"}`
	// Expected anonymous outcomes for public operations with a valid request.
	// Persistence is unreachable, so reaching the service yields 503.
	publicOutcomes := map[string]struct {
		body   string
		status int
		code   string
	}{
		"GET /api/v1/auth/setup":                 {"", http.StatusServiceUnavailable, "unavailable"},
		"GET /api/v1/auth/oidc":                  {"", http.StatusOK, ""},
		"POST /api/v1/auth/oidc/start":           {`{"purpose":"login"}`, http.StatusServiceUnavailable, "oidc_unavailable"},
		"GET /api/v1/auth/oidc/callback":         {"", http.StatusSeeOther, ""},
		"GET /api/v1/auth/oidc/pending":          {"", http.StatusNotFound, "pending_not_found"},
		"DELETE /api/v1/auth/oidc/pending":       {"", http.StatusNoContent, ""},
		"POST /api/v1/auth/oidc/pending/account": {"", http.StatusNotFound, "pending_not_found"},
		"POST /api/v1/auth/oidc/pending/link":    {`{"login":"owner_contract","password":"correct horse battery"}`, http.StatusNotFound, "pending_not_found"},
		"POST /api/v1/session":                   {`{"login":"owner_contract","password":"correct horse battery"}`, http.StatusServiceUnavailable, "unavailable"},
		// Registration is closed in this test config, so the create route answers
		// 404 registration_disabled and the status route reports closed
		// without reading persistence.
		"GET /api/v1/auth/registration":        {"", http.StatusOK, ""},
		"POST /api/v1/auth/registration":       {`{"login":"member_contract","password":"correct horse battery"}`, http.StatusNotFound, "registration_disabled"},
		"DELETE /api/v1/session":               {"", http.StatusNoContent, ""},
		"POST /api/v1/auth/invitations/accept": {`{"token":"` + strings.Repeat("A", 43) + `","login":"member_contract","password":"correct horse battery"}`, http.StatusServiceUnavailable, "unavailable"},
		"POST /api/v1/auth/password-reset":     {`{"token":"` + strings.Repeat("A", 43) + `","password":"correct horse battery"}`, http.StatusServiceUnavailable, "unavailable"},
	}
	client := 0

	contract := map[string]bool{}
	production := productionTestApp(t, cfg)
	for _, op := range readContractSecurity(t) {
		key := op.method + " " + op.path
		if !strings.HasPrefix(op.path, "/api/v1/") {
			contract[key] = true
			// Non-/api, non-/health operations are the MCP surface. Each must be
			// routed (declared but unrouted fails), and while MCP is disabled each
			// answers the unknown-path 404 problem+json, never the SPA. Health
			// operations are not MCP and answer 200, so they are excluded.
			if !strings.HasPrefix(op.path, "/health/") {
				if !registered[key] {
					t.Errorf("%s: declared in the contract but not routed", key)
					continue
				}
				checkMCPDisabledOperation(t, production, op.method, op.path, cfg.PublicURL)
			}
			continue
		}
		contract[key] = true
		if !registered[key] {
			t.Errorf("%s: declared in the contract but not routed", key)
			continue
		}
		// The MCP consent operations are SessionCookie operations under /api/v1,
		// but MCP is disabled in production and the disabled check runs before
		// session authentication, so they answer the unknown-path 404. Their 401
		// and session wiring are pinned with MCP enabled in the httpapi tests.
		// The connected-apps operations are the exception: they work whether or
		// not MCP is enabled, so they are ordinary SessionCookie operations below.
		if strings.HasPrefix(op.path, "/api/v1/mcp/") && !mcpConnectedAppsPaths[op.path] {
			if op.scheme != "SessionCookie" {
				t.Errorf("%s: MCP consent operation must declare SessionCookie, got %q", key, op.scheme)
			}
			checkMCPDisabledOperation(t, production, op.method, contractPathParam.ReplaceAllString(op.path, "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b61"), cfg.PublicURL)
			continue
		}
		target := contractPathParam.ReplaceAllString(op.path, "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b61")
		sendWith := func(body string, header http.Header, cookies ...string) *httptest.ResponseRecorder {
			client++
			r := httptest.NewRequest(op.method, target, strings.NewReader(body))
			r.RemoteAddr = fmt.Sprintf("192.0.2.%d:1234", client%250+1)
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("Origin", cfg.PublicURL)
			r.Header.Set("Idempotency-Key", "contract-security")
			r.Header.Set("If-Match", `"1"`)
			for name, values := range header {
				r.Header[name] = values
			}
			for _, c := range cookies {
				r.AddCookie(&http.Cookie{Name: "tendo_session", Value: c})
			}
			w := httptest.NewRecorder()
			routes.ServeHTTP(w, r)
			return w
		}
		send := func(cookies ...string) *httptest.ResponseRecorder { return sendWith("{}", nil, cookies...) }
		code := func(w *httptest.ResponseRecorder) string {
			var body struct {
				Code string `json:"code"`
			}
			_ = json.Unmarshal(w.Body.Bytes(), &body)
			return body.Code
		}
		t.Run(key, func(t *testing.T) {
			switch op.scheme {
			case "SessionCookie":
				token := strings.Repeat("A", 43)
				for name, w := range map[string]*httptest.ResponseRecorder{"missing cookie": send(), "duplicated cookie": send(token, token)} {
					if w.Code != http.StatusUnauthorized || code(w) != "unauthenticated" || w.Header().Get("Cache-Control") != "no-store" {
						t.Fatalf("%s: status=%d body=%s headers=%v", name, w.Code, w.Body, w.Header())
					}
				}
				// Handlers also fail closed with 401 when no principal is present,
				// so a 401 alone cannot prove the session middleware is wired. A
				// well-formed cookie must reach the (unreachable) session store and
				// fail with 503; a handler without the middleware would answer 401.
				if w := send(token); w.Code != http.StatusServiceUnavailable || code(w) != "unavailable" {
					t.Fatalf("well-formed cookie did not reach session authentication: status=%d body=%s", w.Code, w.Body)
				}
			case "SetupToken":
				for name, header := range map[string]http.Header{
					"missing token":    nil,
					"wrong token":      {"X-Tendo-Setup-Token": {strings.Repeat("B", 43) + "="}},
					"duplicated token": {"X-Tendo-Setup-Token": {cfg.SetupToken, cfg.SetupToken}},
				} {
					if w := sendWith(validSetup, header); w.Code != http.StatusUnauthorized || code(w) != "unauthorized" {
						t.Fatalf("%s: status=%d body=%s", name, w.Code, w.Body)
					}
				}
				// The configured token must pass authentication and reach the
				// service, which fails on the unreachable database.
				if w := sendWith(validSetup, http.Header{"X-Tendo-Setup-Token": {cfg.SetupToken}}); w.Code != http.StatusServiceUnavailable {
					t.Fatalf("correct setup token: status=%d body=%s", w.Code, w.Body)
				}
			default:
				// Public operations get a valid request and must reach their
				// handler's own outcome without any credential.
				want, ok := publicOutcomes[key]
				if !ok {
					t.Fatalf("no expected outcome for public operation; add it to publicOutcomes")
				}
				if w := sendWith(want.body, nil); w.Code != want.status || code(w) != want.code {
					t.Fatalf("anonymous request: status=%d body=%s, want %d %q", w.Code, w.Body, want.status, want.code)
				}
			}
		})
	}
	for key := range registered {
		if !contract[key] && !mcpPreflightRoutes[key] && !mcpEndpointRoutes[key] {
			t.Errorf("%s: routed but not declared in the contract", key)
		}
	}
}

// mcpConnectedAppsPaths are the connected-apps operations (ADR 0023, slice A4b).
// They are signed-in browser operations that work with MCP disabled, so the
// contract checks them as ordinary SessionCookie operations, not the disabled 404.
var mcpConnectedAppsPaths = map[string]bool{
	"/api/v1/mcp/grants":           true,
	"/api/v1/mcp/grants/{grantId}": true,
	// The own MCP settings (ADR 0023, slice B1b1) follow the same rule.
	"/api/v1/mcp/settings": true,
	// The personal AI app permissions (#942 slice 2) follow the same rule: they
	// work whether or not MCP is enabled, and answer 401 without a session.
	"/api/v1/mcp/permissions": true,
}

// mcpPreflightRoutes are the CORS preflight routes of the MCP endpoints. The
// OpenAPI contract forbids options: operations, so preflights are routed but
// not declared. Each one is listed here by name. Their disabled-404 behavior is
// pinned by TestProductionCompositionAnswersMCPDisabled404, which requests every
// OPTIONS path, not by this test, so the allowlist does not weaken the strict
// routed-but-undeclared check.
var mcpPreflightRoutes = map[string]bool{
	"OPTIONS /oauth/register":                           true,
	"OPTIONS /.well-known/oauth-protected-resource/mcp": true,
	"OPTIONS /.well-known/oauth-authorization-server":   true,
	"OPTIONS /oauth/token":                              true,
	"OPTIONS /oauth/revoke":                             true,
}

// mcpEndpointRoutes are the methods the /mcp endpoint is routed for. POST /mcp
// is the Streamable HTTP operation and is declared in the OpenAPI contract by
// the lead (McpBearer). The other methods are answered by the endpoint itself
// with 405 + Allow: POST (or 404 while MCP is disabled), so they are routed but
// not declared, the same as the preflights above.
var mcpEndpointRoutes = map[string]bool{
	"POST /mcp":    true,
	"GET /mcp":     true,
	"DELETE /mcp":  true,
	"PUT /mcp":     true,
	"PATCH /mcp":   true,
	"HEAD /mcp":    true,
	"OPTIONS /mcp": true,
	"TRACE /mcp":   true,
	"CONNECT /mcp": true,
	"QUERY /mcp":   true,
}

// TestContractUnsafeOperationsRequireOriginBeforeAuthentication pins the global
// browser-origin middleware in front of the real production composition: a
// state-changing contract operation without an Origin header is refused with
// 403 before the route handler or its authentication middleware runs.
//
// The requests carry a well-formed session cookie and the configured setup
// token, so a composition that authenticated first would answer 401 for a bad
// credential or 503 when it reached the unreachable database. A uniform 403
// therefore proves the origin decision comes first. The middleware answers with
// the code-less `about:blank` problem its contract fixture documents
// (api/oidc-middleware.test.mjs, origin_contract_test.go), so the assertion is
// the exact envelope rather than a `forbidden_origin` code that no middleware
// emits.
func TestContractUnsafeOperationsRequireOriginBeforeAuthentication(t *testing.T) {
	pool, err := pgxpool.New(t.Context(), "postgres://tendo@127.0.0.1:1/tendo?connect_timeout=1")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	cfg := config.Config{
		PublicURL:        "http://127.0.0.1",
		SetupToken:       strings.Repeat("A", 43) + "=",
		OIDCIssuer:       "http://127.0.0.1:1",
		OIDCClientID:     "client",
		OIDCClientSecret: "secret",
		OIDCDisplayName:  "Contract IdP",
	}
	var registerErr error
	app := httpx.NewAppWithRoutes(pool, time.Second, make(chan struct{}), httpx.OriginPolicy{PublicURL: cfg.PublicURL}, func(r chi.Router) {
		registerErr = registerAPI(r, cfg, pool, compositionOverrides{})
	})
	if registerErr != nil {
		t.Fatal(registerErr)
	}

	checked := 0
	for _, op := range readContractSecurity(t) {
		if !strings.HasPrefix(op.path, "/api/v1/") {
			continue
		}
		switch op.method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
			continue
		}
		checked++
		key := op.method + " " + op.path
		t.Run(key, func(t *testing.T) {
			target := contractPathParam.ReplaceAllString(op.path, "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b61")
			// The request must address the configured public authority, so the
			// only defect it carries is the missing Origin header; otherwise the
			// middleware would answer 421 for a foreign authority instead.
			r := httptest.NewRequest(op.method, cfg.PublicURL+target, strings.NewReader("{}"))
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("X-Tendo-Setup-Token", cfg.SetupToken)
			r.AddCookie(&http.Cookie{Name: "tendo_session", Value: strings.Repeat("A", 43)})
			w := httptest.NewRecorder()
			app.ServeHTTP(w, r)

			if w.Code != http.StatusForbidden {
				t.Fatalf("status=%d body=%s, want 403 before authentication", w.Code, w.Body)
			}
			var body struct {
				Type   string  `json:"type"`
				Title  string  `json:"title"`
				Status float64 `json:"status"`
				Code   string  `json:"code"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatalf("body=%s: %v", w.Body, err)
			}
			if body.Type != "about:blank" || body.Title != "Forbidden" || body.Status != http.StatusForbidden || body.Code != "" {
				t.Fatalf("body=%s, want the documented code-less Forbidden problem", w.Body)
			}
		})
	}
	if checked == 0 {
		t.Fatal("parsed no unsafe contract operations; parser out of sync with api/openapi.yaml")
	}
}
