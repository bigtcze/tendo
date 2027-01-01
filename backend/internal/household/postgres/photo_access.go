package postgres

import (
	"context"

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/bigtcze/tendo/backend/internal/household/postgres/dbgen"
	"github.com/jackc/pgx/v5/pgtype"
)

// PhotoAccessRepository reads the household fact behind a profile photo
// visibility decision from household_memberships. It never reads identity
// tables such as oidc_identities, user_accounts or sessions.
type PhotoAccessRepository struct {
	queries *dbgen.Queries
}

// NewPhotoAccessRepository wires the visibility reads to db.
func NewPhotoAccessRepository(db dbgen.DBTX) *PhotoAccessRepository {
	return &PhotoAccessRepository{queries: dbgen.New(db)}
}

// PhotoViewAccess returns the visibility facts for one actor and one target. A
// malformed ID grants nothing.
func (r *PhotoAccessRepository) PhotoViewAccess(ctx context.Context, actorID, targetID string) (household.PhotoViewAccess, error) {
	var actor, target pgtype.UUID
	if err := actor.Scan(actorID); err != nil {
		return household.PhotoViewAccess{}, nil
	}
	if err := target.Scan(targetID); err != nil {
		return household.PhotoViewAccess{}, nil
	}
	shares, err := r.queries.PhotoViewAccess(ctx, dbgen.PhotoViewAccessParams{ActorID: actor, TargetID: target})
	if err != nil {
		return household.PhotoViewAccess{}, err
	}
	return household.PhotoViewAccess{SharesHousehold: shares}, nil
}
