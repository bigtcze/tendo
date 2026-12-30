package postgres

// Real-PostgreSQL acceptance for MCP permission inheritance (#942, ADR 0023).
// The instance, household and personal values are set in SQL (the household and
// personal write routes are slice 2). Every read goes through the production
// path: a real token, a real tools/call, the real services and the per-call
// household gate. The table exercises tendo:read, one permission at a time.

import (
	"net/http"
	"strings"
	"testing"

	"github.com/bigtcze/tendo/backend/internal/household"
	identityapp "github.com/bigtcze/tendo/backend/internal/identity"
	identityhttp "github.com/bigtcze/tendo/backend/internal/identity/httpapi"
)

// mcpInheritanceCase is one row of the acceptance table. instance is whether
// the installation default admits tendo:read; household is inherit, allow or
// deny; personal is inherit, allow or deny.
type mcpInheritanceCase struct {
	name      string
	instance  bool
	household string
	personal  string
	wantRead  bool
}

var mcpInheritanceTable = []mcpInheritanceCase{
	{name: "instance deny, household inherit, personal inherit", instance: false, household: "inherit", personal: "inherit", wantRead: false},
	{name: "instance deny, household allow, personal inherit", instance: false, household: "allow", personal: "inherit", wantRead: true},
	{name: "instance deny, household allow, personal deny", instance: false, household: "allow", personal: "deny", wantRead: false},
	{name: "instance allow, household deny, personal allow", instance: true, household: "deny", personal: "allow", wantRead: true},
	{name: "instance allow, household deny, personal inherit", instance: true, household: "deny", personal: "inherit", wantRead: false},
}

// setInstanceRead sets the installation default for tendo:read. The default
// write scope stays as the installation shipped it.
func (f *mcpEndpointFixture) setInstanceRead(t *testing.T, allowed bool) {
	t.Helper()
	scopes := []string{identityapp.MCPScopeWrite}
	if allowed {
		scopes = []string{identityapp.MCPScopeRead, identityapp.MCPScopeWrite}
	}
	if _, err := f.admin.Exec(f.ctx, `UPDATE mcp_installation_policy SET default_max_scopes=$1`, scopes); err != nil {
		t.Fatal(err)
	}
}

// setHouseholdRead writes the household's explicit tendo:read value. inherit
// stores NULL, the same as a household with no row.
func (f *mcpEndpointFixture) setHouseholdRead(t *testing.T, householdID, value string) {
	t.Helper()
	var v *bool
	switch value {
	case "allow":
		v = new(bool)
		*v = true
	case "deny":
		v = new(bool)
	}
	if _, err := f.admin.Exec(f.ctx, `INSERT INTO mcp_household_policies(household_id, read_allowed) VALUES ($1::uuid, $2)
		ON CONFLICT (household_id) DO UPDATE SET read_allowed=EXCLUDED.read_allowed, version=mcp_household_policies.version+1`, householdID, v); err != nil {
		t.Fatal(err)
	}
}

// setPersonalRead writes the owner's personal tendo:read value. deny switches
// read off in user_scopes; allow adds it to user_allowed_scopes; inherit leaves
// the migration defaults.
func (f *mcpEndpointFixture) setPersonalRead(t *testing.T, user, value string) {
	t.Helper()
	var sql string
	switch value {
	case "deny":
		sql = `UPDATE mcp_account_policies SET user_scopes=ARRAY['tendo:write']::text[], user_allowed_scopes=ARRAY[]::text[] WHERE user_id=$1::uuid`
	case "allow":
		sql = `UPDATE mcp_account_policies SET user_scopes=ARRAY['tendo:read','tendo:write']::text[], user_allowed_scopes=ARRAY['tendo:read']::text[] WHERE user_id=$1::uuid`
	default:
		sql = `UPDATE mcp_account_policies SET user_scopes=ARRAY['tendo:read','tendo:write']::text[], user_allowed_scopes=ARRAY[]::text[] WHERE user_id=$1::uuid`
	}
	if _, err := f.admin.Exec(f.ctx, sql, user); err != nil {
		t.Fatal(err)
	}
}

// readAllowed reports whether list_items on the household returns data through
// the token. Any refusal is false; the refusal text is checked where it matters.
func (f *mcpEndpointFixture) readAllowed(token, householdID string) bool {
	return f.callTool(token, "list_items", map[string]any{"householdId": householdID}).error == ""
}

// TestMCPInheritanceAcceptanceTableAgainstPostgres runs the five-row table
// through real tool calls. Each row uses its own household so no state carries
// over, and the installation default is restored afterwards.
func TestMCPInheritanceAcceptanceTableAgainstPostgres(t *testing.T) {
	f := newMCPToolsFixture(t)
	w := newMCPToolsWorld(t, f)
	defer f.setInstanceRead(t, true)

	for _, tc := range mcpInheritanceTable {
		t.Run(tc.name, func(t *testing.T) {
			house := f.newHousehold("table " + tc.name)
			f.join(w.userA, house, household.RoleMember)
			f.setInstanceRead(t, tc.instance)
			f.setHouseholdRead(t, house, tc.household)
			f.setPersonalRead(t, w.userA, tc.personal)
			if got := f.readAllowed(w.tokenA, house); got != tc.wantRead {
				t.Fatalf("read allowed=%v, want %v", got, tc.wantRead)
			}
		})
	}
}

// TestMCPInheritanceClearingOverridesRestoresInheritAgainstPostgres sets an
// explicit household and personal value, then clears each back to inherit. The
// instance default decides again once both are cleared.
func TestMCPInheritanceClearingOverridesRestoresInheritAgainstPostgres(t *testing.T) {
	f := newMCPToolsFixture(t)
	w := newMCPToolsWorld(t, f)
	defer f.setInstanceRead(t, true)
	house := f.newHousehold("clearing")
	f.join(w.userA, house, household.RoleMember)
	token := w.tokenA

	f.setInstanceRead(t, false)
	f.setHouseholdRead(t, house, "allow")
	if !f.readAllowed(token, house) {
		t.Fatal("household allow did not admit the read")
	}

	f.setHouseholdRead(t, house, "inherit")
	if f.readAllowed(token, house) {
		t.Fatal("cleared household allow still admits the read against an instance deny")
	}

	f.setHouseholdRead(t, house, "allow")
	f.setPersonalRead(t, w.userA, "deny")
	if f.readAllowed(token, house) {
		t.Fatal("personal deny did not override the household allow")
	}

	f.setPersonalRead(t, w.userA, "inherit")
	if !f.readAllowed(token, house) {
		t.Fatal("clearing the personal deny did not restore the household allow")
	}
}

// TestMCPInheritanceSwitchingHouseholdsWithOneTokenAgainstPostgres proves one
// existing token follows each household's own value. The same token reads one
// household and is refused in the other, and flipping the values flips access
// with no re-consent.
func TestMCPInheritanceSwitchingHouseholdsWithOneTokenAgainstPostgres(t *testing.T) {
	f := newMCPToolsFixture(t)
	w := newMCPToolsWorld(t, f)
	defer f.setInstanceRead(t, true)
	houseA := f.newHousehold("switch a")
	houseB := f.newHousehold("switch b")
	f.join(w.userA, houseA, household.RoleMember)
	f.join(w.userA, houseB, household.RoleMember)
	token := w.tokenA

	f.setInstanceRead(t, false)
	f.setHouseholdRead(t, houseA, "allow")
	f.setHouseholdRead(t, houseB, "deny")
	if !f.readAllowed(token, houseA) || f.readAllowed(token, houseB) {
		t.Fatal("one token did not follow each household's own value")
	}

	f.setHouseholdRead(t, houseA, "deny")
	f.setHouseholdRead(t, houseB, "allow")
	if f.readAllowed(token, houseA) || !f.readAllowed(token, houseB) {
		t.Fatal("switching the households' values did not switch access on the same token")
	}
}

// TestMCPInheritanceNonMemberIndistinguishableAgainstPostgres proves a household
// the caller does not belong to answers exactly like a household the caller
// belongs to and the policy denies. A sibling household stays allowed, so the
// token is not refused for lack of any permitted household and the per-call
// gate or the service answers.
func TestMCPInheritanceNonMemberIndistinguishableAgainstPostgres(t *testing.T) {
	f := newMCPToolsFixture(t)
	w := newMCPToolsWorld(t, f)
	defer f.setInstanceRead(t, true)
	denied := f.newHousehold("member but denied")
	f.join(w.userA, denied, household.RoleMember)
	allowed := f.newHousehold("member and allowed")
	f.join(w.userA, allowed, household.RoleMember)
	stranger := f.newHousehold("never a member")
	f.setHouseholdRead(t, denied, "deny")
	f.setHouseholdRead(t, allowed, "allow")

	for _, instance := range []bool{false, true} {
		t.Run(map[bool]string{false: "instance deny", true: "instance allow"}[instance], func(t *testing.T) {
			f.setInstanceRead(t, instance)
			memberDenied := f.callTool(w.tokenA, "list_items", map[string]any{"householdId": denied})
			nonMember := f.callTool(w.tokenA, "list_items", map[string]any{"householdId": stranger})
			if memberDenied.error == "" || nonMember.error == "" {
				t.Fatal("a refused household answered with data")
			}
			if memberDenied.error != nonMember.error {
				t.Fatalf("member-but-denied and non-member answers differ:\n denied=%s\n stranger=%s",
					memberDenied.error, nonMember.error)
			}
			if !f.readAllowed(w.tokenA, allowed) {
				t.Fatal("the sibling household that should be allowed was refused")
			}
		})
	}
}

// TestMCPInheritanceNeverExpandsConsentAgainstPostgres proves a household allow
// and a personal allow for tendo:write do not widen a read-only grant. The write
// tool must not run through that token, and the item must not change.
func TestMCPInheritanceNeverExpandsConsentAgainstPostgres(t *testing.T) {
	f := newMCPToolsFixture(t)
	w := newMCPToolsWorld(t, f)
	defer f.setInstanceRead(t, true)
	token := f.mint(t, w.userA, identityapp.MCPScopeRead).AccessToken

	if _, err := f.admin.Exec(f.ctx, `INSERT INTO mcp_household_policies(household_id, write_allowed) VALUES ($1::uuid, true)
		ON CONFLICT (household_id) DO UPDATE SET write_allowed=true`, w.houseA); err != nil {
		t.Fatal(err)
	}
	if _, err := f.admin.Exec(f.ctx, `UPDATE mcp_account_policies SET user_allowed_scopes=ARRAY['tendo:write']::text[] WHERE user_id=$1::uuid`, w.userA); err != nil {
		t.Fatal(err)
	}

	// The grant holds only tendo:read, so the step-up answers 403 naming both
	// scopes before the tool runs, whatever the household and personal allows say.
	params := `{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"complete_item","arguments":{"householdId":"` + w.houseA + `","itemId":"` + w.itemA + `","version":1,"idempotencyKey":"no-expansion"}}}`
	reply := f.post(token, params)
	if reply.code != http.StatusForbidden || reply.header.Get("WWW-Authenticate") == "" {
		t.Fatalf("read-only grant under a write allow: status=%d challenge=%q; want the step-up 403", reply.code, reply.header.Get("WWW-Authenticate"))
	}
	if v := f.scalar(t, `SELECT version::text FROM items WHERE id=$1::uuid`, w.itemA); v != "1" {
		t.Fatalf("item version %s after the refused write; the write happened", v)
	}
}

// TestMCPInheritanceUppercaseHouseholdIDCannotSkipTheDenyAgainstPostgres is the
// #942 bypass regression. The household denies tendo:read and tendo:write while
// the instance allows both, so an uppercase id must not fall through to the
// instance value. A second household keeps the token union allowing both
// scopes, so a refusal can only come from the household gate or from step-up.
func TestMCPInheritanceUppercaseHouseholdIDCannotSkipTheDenyAgainstPostgres(t *testing.T) {
	f := newMCPToolsFixture(t)
	w := newMCPToolsWorld(t, f)
	f.setInstanceRead(t, true)
	f.join(w.userA, f.newHousehold("other"), household.RoleMember)
	if _, err := f.admin.Exec(f.ctx, `INSERT INTO mcp_household_policies(household_id, read_allowed, write_allowed)
		VALUES ($1::uuid, false, false)`, w.houseA); err != nil {
		t.Fatal(err)
	}
	readWrite := f.mint(t, w.userA, identityapp.MCPScopeRead, identityapp.MCPScopeWrite).AccessToken
	readOnly := f.mint(t, w.userA, identityapp.MCPScopeRead).AccessToken
	notFound := `{"content":[{"text":"` + identityhttp.ErrMCPToolNotFound.Error() + `","type":"text"}],"isError":true}`
	itemBefore := f.scalar(t, `SELECT version::text FROM items WHERE id=$1::uuid`, w.itemA)

	for name, house := range map[string]string{"canonical": w.houseA, "uppercase": strings.ToUpper(w.houseA)} {
		t.Run(name, func(t *testing.T) {
			if got := f.callTool(readWrite, "list_items", map[string]any{"householdId": house}); got.error != notFound {
				t.Fatalf("read tool through a household deny: %q; want the household not-found", got.error)
			}
			args := map[string]any{"householdId": house, "itemId": w.itemA, "version": 1, "idempotencyKey": "deny-" + name}
			if got := f.callTool(readWrite, "complete_item", args); got.error != notFound {
				t.Fatalf("write tool through a household deny: %q; want the household not-found", got.error)
			}
			// A read-only grant calls the write tool. The household denies
			// tendo:write, so step-up must not challenge the client.
			body := `{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"complete_item","arguments":{"householdId":"` +
				house + `","itemId":"` + w.itemA + `","version":1,"idempotencyKey":"stepup-` + name + `"}}}`
			if reply := f.post(readOnly, body); reply.code == http.StatusForbidden {
				t.Fatalf("step-up challenged a write the household denies: %s", reply.header.Get("WWW-Authenticate"))
			}
		})
	}
	if after := f.scalar(t, `SELECT version::text FROM items WHERE id=$1::uuid`, w.itemA); after != itemBefore {
		t.Fatalf("item version %s after refused writes; want %s", after, itemBefore)
	}
}
