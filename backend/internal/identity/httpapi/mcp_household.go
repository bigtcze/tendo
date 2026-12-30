package httpapi

import (
	"context"
	"errors"

	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// MCPHouseholdPolicy reads the caller's current MCP policy for one tool call.
// The MCP service implements it; the read is per call and never cached (#942).
type MCPHouseholdPolicy interface {
	HouseholdPolicy(ctx context.Context, userID string) (identity.MCPPolicyRecord, error)
}

// MCPHouseholdScope is the one fail-closed household gate for MCP tools that
// take a householdId (#942). It runs after MCPUserID and before the service
// call, and householdID must be the exact value the handler passes to the
// service. It admits a call only when the caller's policy allows scope on that
// household. A switched-off installation or a deny refuses with
// ErrMCPToolNotFound, the answer a non-member gets, so a refused household
// cannot be told apart from one the caller never belonged to. A read error
// refuses with ErrMCPToolUnavailable instead: it is not a not-found, and it
// fails closed.
//
// The token-level union (MCPAccess.Scopes) never reaches this check: it only
// decides whether a token may call tools at all.
func MCPHouseholdScope(ctx context.Context, policy MCPHouseholdPolicy, req *mcp.CallToolRequest, householdID, scope string) error {
	userID, ok := MCPUserID(req, scope)
	if !ok {
		return ErrMCPToolNoPrincipal
	}
	record, err := policy.HouseholdPolicy(ctx, userID)
	switch {
	case errors.Is(err, identity.ErrMCPDisabled):
		// A switched-off installation answers like a refused household.
		return ErrMCPToolNotFound
	case err != nil:
		return ErrMCPToolUnavailable
	}
	if !record.HouseholdAllows(householdID, scope) {
		return ErrMCPToolNotFound
	}
	return nil
}
