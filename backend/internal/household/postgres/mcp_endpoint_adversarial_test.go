package postgres

// Adversarial real-PostgreSQL tests for /mcp (V5-14, Issue #458): an upstream
// OIDC ID token is never an MCP access token, and no tool name outside the
// served set reaches an administrative effect, whatever the caller's authority.

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"

	"github.com/bigtcze/tendo/backend/internal/household"
	identityapp "github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/bigtcze/tendo/backend/internal/testoidc"
)

// upstreamIDToken runs the provider's real authorization code flow with PKCE
// for subject and returns the ID token it signs. The token is verified with
// go-oidc against the provider's discovery and keys, so it is a credential the
// relying party itself would accept, not a look-alike string.
func upstreamIDToken(t *testing.T, f *mcpEndpointFixture, p *testoidc.Provider, subject string) string {
	t.Helper()
	verifier := "upstream_verifier_" + strings.Repeat("v", 40)
	sum := sha256.Sum256([]byte(verifier))
	redirect := p.Issuer() + "/callback"
	p.RedirectURI = redirect
	client := &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	query := url.Values{
		"client_id": {p.ClientID}, "response_type": {"code"}, "redirect_uri": {redirect},
		"code_challenge_method": {"S256"}, "code_challenge": {base64.RawURLEncoding.EncodeToString(sum[:])},
		"state": {"s"}, "nonce": {"n"}, "sub": {subject},
	}
	authorize, err := http.NewRequestWithContext(f.ctx, http.MethodGet, p.Issuer()+"/authorize?"+query.Encode(), nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := client.Do(authorize)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	location, err := url.Parse(resp.Header.Get("Location"))
	if err != nil || resp.StatusCode != http.StatusFound || location.Query().Get("code") == "" {
		t.Fatalf("upstream authorize: status=%d location=%q err=%v", resp.StatusCode, resp.Header.Get("Location"), err)
	}
	form := url.Values{
		"client_id": {p.ClientID}, "client_secret": {p.ClientSecret}, "code": {location.Query().Get("code")},
		"code_verifier": {verifier}, "redirect_uri": {redirect},
	}
	exchange, err := http.NewRequestWithContext(f.ctx, http.MethodPost, p.Issuer()+"/token", strings.NewReader(form.Encode()))
	if err != nil {
		t.Fatal(err)
	}
	exchange.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err = client.Do(exchange)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var body struct {
		IDToken string `json:"id_token"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("upstream token: status=%d err=%v", resp.StatusCode, err)
	}
	provider, err := oidc.NewProvider(f.ctx, p.Issuer())
	if err != nil {
		t.Fatal(err)
	}
	verified, err := provider.Verifier(&oidc.Config{ClientID: p.ClientID}).Verify(f.ctx, body.IDToken)
	if err != nil {
		t.Fatalf("the upstream ID token must be genuine: %v", err)
	}
	if verified.Subject != subject || verified.Issuer != p.Issuer() {
		t.Fatalf("upstream ID token sub=%q iss=%q", verified.Subject, verified.Issuer)
	}
	return body.IDToken
}

// tableDigest renders every row of each table, all columns, in a stable order,
// so any insert, update or delete in them changes the result. last_activity_at
// (ADR 0030) is compared too; a refused credential that stamps an account fails.
func (f *mcpEndpointFixture) tableDigest(t *testing.T, tables ...string) string {
	t.Helper()
	parts := make([]string, 0, len(tables))
	for _, table := range tables {
		parts = append(parts, table+"="+f.scalar(t, `SELECT count(*)::text||':'||coalesce(md5(string_agg(r::text, ',' ORDER BY r::text)), '-') FROM `+table+` r`))
	}
	return strings.Join(parts, " ")
}

// authorityDigestAfterAuthentication is tableDigest with the acting account's
// last_activity_at left out of user_accounts. Use it only where actor's valid
// bearer authenticates and is then refused by scope (ADR 0030 stamps the
// caller's own row). Every other account's stamp and every other column of
// every table must stay identical.
func (f *mcpEndpointFixture) authorityDigestAfterAuthentication(t *testing.T, actor string, tables ...string) string {
	t.Helper()
	parts := make([]string, 0, len(tables))
	for _, table := range tables {
		if table == "user_accounts" {
			// Only the acting row loses its stamp; every other row keeps it.
			query := `SELECT count(*)::text||':'||coalesce(md5(string_agg(j::text, ',' ORDER BY j::text)), '-') FROM (SELECT CASE WHEN r.id = $1::uuid THEN to_jsonb(r) - 'last_activity_at' ELSE to_jsonb(r) END AS j FROM user_accounts r) s`
			parts = append(parts, table+"="+f.scalar(t, query, actor))
			continue
		}
		parts = append(parts, table+"="+f.scalar(t, `SELECT count(*)::text||':'||coalesce(md5(string_agg(r::text, ',' ORDER BY r::text)), '-') FROM `+table+` r`))
	}
	return strings.Join(parts, " ")
}

// mcpCredentialTables hold every MCP credential, its audit and the browser
// sessions: a refused bearer must issue, use, consume or revoke none of them.
var mcpCredentialTables = []string{"mcp_clients", "mcp_authorization_requests", "mcp_authorization_codes", "mcp_grants",
	"mcp_access_tokens", "mcp_refresh_tokens", "mcp_grant_events", "user_sessions", "oidc_identities"}

// authorityTables hold every authority an administrative tool could change:
// accounts, credentials, instance administrators, households, memberships and
// their audits, invitations, password resets and the MCP policies and grants.
var authorityTables = append([]string{"user_accounts", "local_credentials", "instance_admins", "instance_admin_revocations",
	"account_deletions", "households", "household_creations", "household_memberships", "household_role_changes",
	"household_member_removals", "household_member_assignments", "household_invitations", "password_reset_tokens",
	"mcp_installation_policy", "mcp_account_policies", "mcp_policy_events"}, mcpCredentialTables...)

// TestMCPEndpointRejectsGenuineUpstreamIDTokensAsBearer presents a valid,
// signed ID token of the account's own linked upstream identity as the MCP
// bearer: once with the ordinary relying-party audience and once with the
// audience set to the canonical MCP resource itself. Both are 401
// invalid_token with the exact resource challenge, and no MCP credential,
// authorization request, grant event, session or identity row changes. The account holds a live grant, so the refusal
// is the token kind, not a missing authorization.
func TestMCPEndpointRejectsGenuineUpstreamIDTokensAsBearer(t *testing.T) {
	f := newMCPEndpointFixture(t)
	user := f.newUser()
	f.password(user)
	f.join(user, f.newHousehold("upstream home"), household.RoleAdmin)
	f.grantInstanceAdmin(user)
	live := f.mint(t, user, identityapp.MCPScopeRead, identityapp.MCPScopeWrite)
	challenge := `Bearer error="invalid_token", resource_metadata="` + mcpEndpointIssuer + `/.well-known/oauth-protected-resource/mcp", scope="tendo:read tendo:write"`
	for name, audience := range map[string]string{
		"relying-party audience": "tendo-client",
		"mcp resource audience":  mcpEndpointResource,
	} {
		t.Run(name, func(t *testing.T) {
			provider, err := testoidc.NewWithOptions("", audience, "upstream-secret", "", []string{"subject-1"})
			if err != nil {
				t.Fatal(err)
			}
			defer provider.Close()
			if _, err := f.admin.Exec(f.ctx, `INSERT INTO oidc_identities(issuer, subject, user_id, created_at)
				VALUES($1, 'subject-1', $2::uuid, now())`, provider.Issuer(), user); err != nil {
				t.Fatalf("link identity: %v", err)
			}
			idToken := upstreamIDToken(t, f, provider, "subject-1")
			before := f.tableDigest(t, mcpCredentialTables...)
			for _, body := range []string{mcpEndpointInit, mcpEndpointListCall(11), `{"jsonrpc":"2.0","id":12,"method":"tools/list"}`} {
				reply := f.post(idToken, body)
				if reply.code != http.StatusUnauthorized || reply.body["error"] != "invalid_token" || reply.header.Get("WWW-Authenticate") != challenge {
					t.Fatalf("upstream ID token as bearer: status=%d challenge=%q body=%s; want 401 invalid_token",
						reply.code, reply.header.Get("WWW-Authenticate"), reply.raw)
				}
			}
			if after := f.tableDigest(t, mcpCredentialTables...); after != before {
				t.Fatalf("a refused upstream ID token wrote MCP state: %s -> %s", before, after)
			}
			if _, err := mcpEndpointParseList(f.post(live.AccessToken, mcpEndpointListCall(13))); err != nil {
				t.Fatalf("the account's real grant must still work: %v", err)
			}
		})
	}
}

// TestMCPEndpointRefusesAdministrativeToolNamesAgainstPostgres holds the most
// privileged grant there is: both scopes, issued to an instance administrator
// who administers one household and is a plain member of another. tools/list
// offers only the served read and write tools, and every administrative,
// elevation or unknown tool name, with plausible arguments aimed at both
// households and the other account, is the fixed scope refusal. No row of any
// authority table changes, so a handler that ran and then reported the refusal
// would still fail.
func TestMCPEndpointRefusesAdministrativeToolNamesAgainstPostgres(t *testing.T) {
	f := newMCPToolsFixture(t)
	w := newMCPToolsWorld(t, f)
	f.grantInstanceAdmin(w.userA)
	f.join(w.userA, w.houseB, household.RoleMember)
	token := f.writeToken(t, w.userA)

	list := f.post(token, `{"jsonrpc":"2.0","id":2,"method":"tools/list"}`)
	result, _ := list.body["result"].(map[string]any)
	offered, _ := result["tools"].([]any)
	names := make([]string, 0, len(offered))
	for _, tool := range offered {
		m, _ := tool.(map[string]any)
		names = append(names, m["name"].(string))
	}
	slices.Sort(names)
	served := []string{"complete_item", "create_item", "create_subject", "get_item", "get_subject", "list_completions",
		"list_households", "list_items", "list_subjects", "undo_completion", "update_item"}
	if list.code != http.StatusOK || !slices.Equal(names, served) {
		t.Fatalf("tools/list: status=%d tools=%v; want exactly %v", list.code, names, served)
	}

	// The valid bearer authenticates, so each refused call stamps the owner's
	// last_activity_at (ADR 0030). That stamp is the only change allowed here.
	before := f.authorityDigestAfterAuthentication(t, w.userA, authorityTables...)
	promote := map[string]any{"householdId": w.houseB, "userId": w.userA, "role": household.RoleAdmin, "version": 1}
	calls := map[string]map[string]any{
		"delete_account":          {"userId": w.userB, "confirmation": "x"},
		"grant_instance_admin":    {"userId": w.userB},
		"revoke_instance_admin":   {"userId": w.userA},
		"update_member_role":      promote,
		"change_role":             promote,
		"set_role":                promote,
		"remove_member":           {"householdId": w.houseB, "userId": w.userB, "version": 1},
		"create_invitation":       {"householdId": w.houseB, "role": household.RoleAdmin},
		"invite_member":           {"householdId": w.houseB, "role": household.RoleAdmin},
		"reset_password":          {"userId": w.userB},
		"create_household":        {"name": "x", "timezone": "UTC"},
		"delete_household":        {"householdId": w.houseB},
		"update_mcp_policy":       {"userId": w.userA, "enabled": true, "maxScopes": []string{"tendo:read", "tendo:write"}},
		"revoke_grant":            {"grantId": mcpToolsMissingID},
		"list_accounts":           {},
		"LIST_HOUSEHOLDS":         {},
		"list_households ":        {},
		"list_h\u043euseholds":    {},
		"tools/call":              {},
		"":                        {},
		"update_item\u0000remove": {"householdId": w.houseA, "itemId": w.itemA, "version": 1, "title": "x"},
	}
	for name, args := range calls {
		if got := f.callTool(token, name, args); got.error != mcpScopeRefusal {
			t.Fatalf("tool %q: %+v; want the fixed scope refusal", name, got)
		}
	}
	// A tools/call without params never reaches a tool: a 4xx, a JSON-RPC error
	// or the fail-closed tool error, never a successful result.
	bare := f.post(token, `{"jsonrpc":"2.0","id":15,"method":"tools/call"}`)
	bareResult, _ := bare.body["result"].(map[string]any)
	refused := bare.code == http.StatusBadRequest || (bare.code == http.StatusOK && (bare.body["error"] != nil || bareResult["isError"] == true))
	if !refused {
		t.Fatalf("tools/call without params: status=%d body=%s; want a refusal", bare.code, bare.raw)
	}
	if after := f.authorityDigestAfterAuthentication(t, w.userA, authorityTables...); after != before {
		t.Fatalf("refused administrative tool names changed authority:\n%s\n->\n%s", before, after)
	}
	if _, err := mcpEndpointParseList(f.post(token, mcpEndpointListCall(14))); err != nil {
		t.Fatalf("the grant must still serve the listed tools: %v", err)
	}
}
