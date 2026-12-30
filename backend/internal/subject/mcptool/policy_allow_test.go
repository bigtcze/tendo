package mcptool

import (
	"context"

	"github.com/bigtcze/tendo/backend/internal/identity"
)

// allowAllPolicy is the household policy a fully enabled account has: both
// scopes allowed in every household. The handler tests use it so they keep
// asserting the service, not the gate. Gate refusals are tested in the
// PostgreSQL suite and in the httpapi package.
type allowAllPolicy struct{}

func (allowAllPolicy) HouseholdPolicy(context.Context, string) (identity.MCPPolicyRecord, error) {
	return identity.MCPPolicyRecord{
		InstallationFound: true, InstallationEnabled: true, DefaultAccountEnabled: true,
		DefaultMaxScopes: []string{identity.MCPScopeRead, identity.MCPScopeWrite},
		AccountFound:     true, UserEnabled: true,
		UserScopes: []string{identity.MCPScopeRead, identity.MCPScopeWrite},
	}, nil
}
