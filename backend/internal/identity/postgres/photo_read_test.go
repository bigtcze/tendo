package postgres

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// seedPhotoIdentity inserts one account with an identity under issuer. picture
// is the stored URL and revision pair; a nil pair stores no photo.
func seedPhotoIdentity(t *testing.T, ctx context.Context, admin *pgxpool.Pool, issuer, subject string, pair *[2]string) string {
	t.Helper()
	var user string
	if err := admin.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES($1) RETURNING id::text`, fmt.Sprintf("photo_read_%d", time.Now().UnixNano())).Scan(&user); err != nil {
		t.Fatal(err)
	}
	var url, revision *string
	if pair != nil {
		url, revision = &pair[0], &pair[1]
	}
	if _, err := admin.Exec(ctx, `INSERT INTO oidc_identities(issuer,subject,user_id,created_at,picture_url,picture_revision) VALUES($1,$2,$3,now(),$4,$5)`, issuer, subject, user, url, revision); err != nil {
		t.Fatal(err)
	}
	return user
}

// TestIssuerPhotosReadsOnlyTheConfiguredIssuer checks that the read adapter returns a
// stored photo only for the configured issuer, and reports no photo for an
// unknown account, a malformed ID, and a cleared (NULL) pair.
func TestIssuerPhotosReadsOnlyTheConfiguredIssuer(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	if _, err := admin.Exec(ctx, `TRUNCATE user_accounts, household_memberships, households CASCADE`); err != nil {
		t.Fatal(err)
	}
	const revision = "0123456789abcdef0123456789abcdef"
	const otherIssuer = "https://other.test"
	photoed := seedPhotoIdentity(t, ctx, admin, jitIssuer, "subject-read-photo", &[2]string{photoFirstURL, revision})
	cleared := seedPhotoIdentity(t, ctx, admin, jitIssuer, "subject-read-cleared", nil)
	foreign := seedPhotoIdentity(t, ctx, admin, otherIssuer, "subject-read-foreign", &[2]string{photoSecondURL, revision})
	photos := jitRepo(app).PhotosFor(jitIssuer)

	got, found, err := photos.PhotoByUserID(ctx, photoed)
	if err != nil || !found || got.URL != photoFirstURL || got.Revision != revision {
		t.Fatalf("stored photo got=%+v found=%v err=%v", got, found, err)
	}
	if _, found, err := photos.PhotoByUserID(ctx, cleared); err != nil || found {
		t.Fatalf("cleared pair found=%v err=%v, want no photo", found, err)
	}
	if _, found, err := photos.PhotoByUserID(ctx, foreign); err != nil || found {
		t.Fatalf("other issuer found=%v err=%v, want no photo under the configured issuer", found, err)
	}
	if _, found, err := photos.PhotoByUserID(ctx, "00000000-0000-0000-0000-00000000dead"); err != nil || found {
		t.Fatalf("unknown account found=%v err=%v, want no photo", found, err)
	}
	if _, found, err := photos.PhotoByUserID(ctx, "not-a-uuid"); err != nil || found {
		t.Fatalf("malformed ID found=%v err=%v, want no photo and no error", found, err)
	}

	revisions, err := photos.PhotoRevisionsByUserIDs(ctx, []string{photoed, cleared, foreign})
	if err != nil {
		t.Fatal(err)
	}
	if len(revisions) != 1 || revisions[photoed] != revision {
		t.Fatalf("revisions=%v, want only the photoed account", revisions)
	}
	empty, err := photos.PhotoRevisionsByUserIDs(ctx, nil)
	if err != nil || len(empty) != 0 {
		t.Fatalf("empty list revisions=%v err=%v", empty, err)
	}
	if _, err := photos.PhotoRevisionsByUserIDs(ctx, []string{"not-a-uuid"}); err == nil {
		t.Fatal("a malformed ID in the list must fail, not be skipped")
	}
}
