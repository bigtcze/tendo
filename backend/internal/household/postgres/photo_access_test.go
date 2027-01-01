package postgres

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/bigtcze/tendo/backend/internal/platform/database"
)

// TestPhotoViewersAgainstPostgres checks the household-owned visibility rule
// over real PostgreSQL: a household co-member sees the photo, an unrelated
// account does not, and deleting the co-member's membership refuses access.
func TestPhotoViewersAgainstPostgres(t *testing.T) {
	appURL, adminURL := os.Getenv("TEST_DATABASE_URL"), os.Getenv("TEST_DATABASE_ADMIN_URL")
	if appURL == "" || adminURL == "" {
		t.Fatal("TEST_DATABASE_URL and TEST_DATABASE_ADMIN_URL are required for real PostgreSQL photo visibility tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	admin, app := connect(t, ctx, adminURL), connect(t, ctx, appURL)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	reset := func() {
		t.Helper()
		c, cc := context.WithTimeout(context.Background(), 10*time.Second)
		defer cc()
		if _, err := admin.Exec(c, `TRUNCATE user_accounts, household_memberships, households CASCADE; UPDATE installation_state SET setup_required=true`); err != nil {
			t.Fatalf("reset fixtures: %v", err)
		}
	}
	reset()
	defer reset()

	newUser := func(login string) string {
		t.Helper()
		var id string
		if err := admin.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES ($1) RETURNING id::text`, login).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	newHousehold := func(name string) string {
		t.Helper()
		var id string
		if err := admin.QueryRow(ctx, `INSERT INTO households(name, timezone) VALUES ($1, 'UTC') RETURNING id::text`, name).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	join := func(user, hh, role string) {
		t.Helper()
		if _, err := admin.Exec(ctx, `INSERT INTO household_memberships(user_id, household_id, role) VALUES ($1::uuid, $2::uuid, $3)`, user, hh, role); err != nil {
			t.Fatal(err)
		}
	}

	shared := newHousehold("Photo shared")
	member := newUser("photo_member")
	coMember := newUser("photo_comember")
	stranger := newUser("photo_stranger")
	join(member, shared, "member")
	join(coMember, shared, "member")
	otherHousehold := newHousehold("Photo other")
	join(stranger, otherHousehold, "member")

	viewers := household.NewPhotoViewers(NewPhotoAccessRepository(app))
	may := func(actor, target string) bool {
		t.Helper()
		got, err := viewers.MayViewPhoto(ctx, actor, target)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}

	if !may(member, coMember) {
		t.Fatal("a household co-member must see the photo")
	}
	if may(stranger, member) {
		t.Fatal("an unrelated account must not see the photo")
	}
	if !may(member, member) {
		t.Fatal("an account must see its own photo")
	}

	// A malformed actor or target grants nothing and reports no error; a
	// well-formed pair reads the live facts.
	repo := NewPhotoAccessRepository(app)
	for _, bad := range []struct{ actor, target string }{{"not-a-uuid", member}, {member, "not-a-uuid"}} {
		access, err := repo.PhotoViewAccess(ctx, bad.actor, bad.target)
		if err != nil || access.SharesHousehold {
			t.Fatalf("malformed %+v access=%+v err=%v, want no facts and no error", bad, access, err)
		}
	}
	access, err := repo.PhotoViewAccess(ctx, member, coMember)
	if err != nil || !access.SharesHousehold {
		t.Fatalf("co-member access=%+v err=%v, want a shared household", access, err)
	}

	// Deleting the co-member's membership row removes the shared household fact,
	// and the next read refuses the photo.
	if _, err := admin.Exec(ctx, `DELETE FROM household_memberships WHERE household_id=$1::uuid AND user_id=$2::uuid`, shared, coMember); err != nil {
		t.Fatal(err)
	}
	if may(member, coMember) {
		t.Fatal("a removed co-member must not see the photo")
	}

	// An instance administrator who shares no household with the account gets no
	// extra access: the grant does not open a photo.
	if _, err := admin.Exec(ctx, `INSERT INTO instance_admins(user_id, granted_at, grant_source) VALUES ($1::uuid, now(), 'cli')`, stranger); err != nil {
		t.Fatal(err)
	}
	if may(stranger, member) {
		t.Fatal("an instance administrator with no shared household must not see the photo")
	}
}
