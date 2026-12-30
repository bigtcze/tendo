package httpapi

import (
	"encoding/json"
	"slices"
	"strings"

	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/modelcontextprotocol/go-sdk/jsonrpc"
)

// stepUpScope decides the step-up challenge (#457 slice B3, MCP 2025-11-25
// "Scope Challenge Handling"). It challenges only a single tools/call request
// with an id whose params name a registered tool, when the tool's scope is not
// held but the policy allows it for the household the call names (#942). A
// call naming no household is judged by the token-level union. scope is then
// the held scopes plus the missing one, sorted, so a client that re-authorizes
// keeps what it had and asks only for what the policy allows.
//
// The decision is advisory: anything else passes through, and the scope
// middleware (requireToolScope) and the household gate still decide every call.
// A name this parser reads differently from the SDK can only cost a challenge,
// never admit a call.
func (e *MCPEndpoint) stepUpScope(body []byte, access identity.MCPAccess) (string, bool) {
	call, ok := toolsCallTarget(body)
	if !ok {
		return "", false
	}
	scope, known := e.required[call.name]
	if !known || slices.Contains(access.Scopes, scope) || !stepUpAllowed(access.Policy, call, scope) {
		return "", false
	}
	allowed := access.Policy.Allowed()
	wanted := []string{scope}
	for _, held := range access.Scopes {
		if slices.Contains(allowed, held) && !slices.Contains(wanted, held) {
			wanted = append(wanted, held)
		}
	}
	slices.Sort(wanted)
	return strings.Join(wanted, " "), true
}

// stepUpAllowed is the per-call policy answer for a challenge. A call naming a
// household gets that household's decision, so a client is never told to
// re-consent for a household that still refuses. A non-member gets the
// instance and personal answer, the same as the gate's, so membership does not
// show. A call naming no household gets the token-level union.
func stepUpAllowed(policy identity.MCPPolicyRecord, call toolsCall, scope string) bool {
	if call.hasHousehold {
		return policy.HouseholdAllows(call.householdID, scope)
	}
	return slices.Contains(policy.Allowed(), scope)
}

// toolsCall is the tool a single tools/call names and the householdId it
// passes, when it passes one.
type toolsCall struct {
	name         string
	householdID  string
	hasHousehold bool
}

// toolsCallTarget returns params.name of a single JSON-RPC tools/call request
// that carries an id, with params.arguments.householdId when present. It
// decodes with the SDK's JSON-RPC decoder and reads the exact keys; a
// notification, another method, a non-object params or a non-string name is
// not a call to challenge. A householdId that is not a string is not
// challenged at all: the gate refuses that call.
func toolsCallTarget(body []byte) (toolsCall, bool) {
	msg, err := jsonrpc.DecodeMessage(body)
	if err != nil {
		return toolsCall{}, false
	}
	req, ok := msg.(*jsonrpc.Request)
	if !ok || !req.ID.IsValid() || req.Method != "tools/call" {
		return toolsCall{}, false
	}
	// An exact-key map: a struct decode would match "Name" as "name".
	var params map[string]json.RawMessage
	if json.Unmarshal(req.Params, &params) != nil {
		return toolsCall{}, false
	}
	var call toolsCall
	if json.Unmarshal(params["name"], &call.name) != nil || call.name == "" {
		return toolsCall{}, false
	}
	var args map[string]json.RawMessage
	if json.Unmarshal(params["arguments"], &args) != nil {
		return call, true
	}
	raw, present := args["householdId"]
	if !present {
		return call, true
	}
	if json.Unmarshal(raw, &call.householdID) != nil {
		return toolsCall{}, false
	}
	call.hasHousehold = true
	return call, true
}
