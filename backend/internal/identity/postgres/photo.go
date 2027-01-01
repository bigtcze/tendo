package postgres

import (
	"context"
	"errors"

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/bigtcze/tendo/backend/internal/identity"
	identitydb "github.com/bigtcze/tendo/backend/internal/identity/postgres/dbgen"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

// IssuerPhotos serves the stored profile photos of the configured OIDC issuer.
// It is the identity-owned source behind the session photo version, the
// household photo-version port and the photo endpoint. It performs no network
// I/O: a photo is fetched only by the endpoint, after the row is read.
type IssuerPhotos struct {
	repo   *Repository
	issuer string
}

// PhotosFor binds photo reads to the configured issuer. Only that issuer's
// identities carry a photo this installation shows.
func (r *Repository) PhotosFor(issuer string) *IssuerPhotos {
	return &IssuerPhotos{repo: r, issuer: issuer}
}

// PhotoRevisionsByUserIDs returns the photo revision of each listed account. An
// account without a photo is absent from the map.
func (p *IssuerPhotos) PhotoRevisionsByUserIDs(ctx context.Context, ids []string) (map[string]string, error) {
	return p.repo.PhotoRevisionsByUserIDs(ctx, p.issuer, ids)
}

// PhotoByUserID returns one account's stored photo. found is false when the
// account has none, or when the ID is malformed.
func (p *IssuerPhotos) PhotoByUserID(ctx context.Context, userID string) (identity.OIDCPhoto, bool, error) {
	var id pgtype.UUID
	if err := id.Scan(userID); err != nil {
		return identity.OIDCPhoto{}, false, nil
	}
	row, err := identitydb.New(p.repo.pool).PhotoByUserID(ctx, identitydb.PhotoByUserIDParams{Issuer: p.issuer, UserID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return identity.OIDCPhoto{}, false, nil
	}
	if err != nil {
		return identity.OIDCPhoto{}, false, err
	}
	if !row.PictureUrl.Valid || !row.PictureRevision.Valid {
		return identity.OIDCPhoto{}, false, nil
	}
	return identity.OIDCPhoto{URL: row.PictureUrl.String, Revision: row.PictureRevision.String}, true, nil
}

// Ensure the household port stays satisfied by the identity adapter.
var _ household.PhotoVersionLookup = (*IssuerPhotos)(nil)
