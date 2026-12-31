package postgres

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/household"
	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ADR 0030 repository behaviour, against real PostgreSQL through the runtime
// role: the first write, the one-minute throttle, a skipped locked row that
// does not wait on the lock, a deleted account that is never written, and the cleared value
// after deletion.

func activityValue(t *testing.T, ctx context.Context, admin *pgxpool.Pool, user string) *time.Time {
	t.Helper()
	var at *time.Time
	if err := admin.QueryRow(ctx, `SELECT last_activity_at FROM user_accounts WHERE id=$1::uuid`, user).Scan(&at); err != nil {
		t.Fatal(err)
	}
	return at
}

func TestAccountActivityFirstWriteAndThrottleBoundary(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	if _, err := admin.Exec(ctx, `TRUNCATE mcp_clients, user_accounts, household_memberships, households CASCADE`); err != nil {
		t.Fatal(err)
	}
	user := newLiveAccount(t, ctx, admin, "activity_throttle")
	repo := New(app, nil)
	base := time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC)

	// First write: NULL is unknown, so the stamp is written.
	if err := repo.RecordAccountActivity(ctx, user, base); err != nil {
		t.Fatal(err)
	}
	if got := activityValue(t, ctx, admin, user); got == nil || !got.Equal(base) {
		t.Fatalf("first write stamped %v, want %v", got, base)
	}

	// Inside the minute: no change, so the stored value stays the first one.
	if err := repo.RecordAccountActivity(ctx, user, base.Add(59*time.Second)); err != nil {
		t.Fatal(err)
	}
	if got := activityValue(t, ctx, admin, user); got == nil || !got.Equal(base) {
		t.Fatalf("write inside the minute moved the stamp to %v", got)
	}

	// Exactly one minute later is still inside the throttle: the comparison is
	// strict (ADR 0030), so the stamp is kept until the minute has passed.
	if err := repo.RecordAccountActivity(ctx, user, base.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if got := activityValue(t, ctx, admin, user); got == nil || !got.Equal(base) {
		t.Fatalf("write at exactly one minute moved the stamp to %v; the strict boundary keeps %v", got, base)
	}

	// Just past one minute: the write happens.
	past := base.Add(time.Minute + time.Second)
	if err := repo.RecordAccountActivity(ctx, user, past); err != nil {
		t.Fatal(err)
	}
	if got := activityValue(t, ctx, admin, user); got == nil || !got.Equal(past) {
		t.Fatalf("write past the one-minute throttle stamped %v, want %v", got, past)
	}
}

// A row another transaction holds is skipped at once: the write does not wait
// for the lock and reports no error, and the held row keeps its old value.
func TestAccountActivitySkipsLockedRowWithoutWaiting(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	if _, err := admin.Exec(ctx, `TRUNCATE mcp_clients, user_accounts, household_memberships, households CASCADE`); err != nil {
		t.Fatal(err)
	}
	user := newLiveAccount(t, ctx, admin, "activity_locked")
	tx, err := admin.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err = tx.Exec(ctx, `SELECT 1 FROM user_accounts WHERE id=$1::uuid FOR UPDATE`, user); err != nil {
		t.Fatal(err)
	}

	done := make(chan error, 1)
	go func() { done <- New(app, nil).RecordAccountActivity(ctx, user, time.Now()) }()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("locked row returned an error: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("activity write waited on a locked account row")
	}
	if got := activityValue(t, ctx, admin, user); got != nil {
		t.Fatalf("locked row was stamped while another transaction held it: %v", got)
	}
}

// A deleted account matches nothing: the stamp must never reappear after
// the tombstone, even if a request races the deletion.
func TestAccountActivityNeverWritesDeletedAccount(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	if _, err := admin.Exec(ctx, `TRUNCATE mcp_clients, user_accounts, household_memberships, households CASCADE`); err != nil {
		t.Fatal(err)
	}
	user := newLiveAccount(t, ctx, admin, "activity_deleted")
	now := time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC)
	// Delete through the real eraser, so the tombstone satisfies its constraint.
	tx, err := admin.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err = NewAccountEraser(tx).AnonymizeAccount(ctx, user, now); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err = New(app, nil).RecordAccountActivity(ctx, user, now.Add(time.Hour)); err != nil {
		t.Fatalf("deleted account returned an error: %v", err)
	}
	if got := activityValue(t, ctx, admin, user); got != nil {
		t.Fatalf("deleted account was stamped: %v", got)
	}
}

// Anonymization clears the stamp in the same statement as the tombstone.
func TestAnonymizeAccountClearsActivity(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	if _, err := admin.Exec(ctx, `TRUNCATE mcp_clients, user_accounts, household_memberships, households CASCADE`); err != nil {
		t.Fatal(err)
	}
	user := newLiveAccount(t, ctx, admin, "activity_erased")
	now := time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC)
	if err := New(app, nil).RecordAccountActivity(ctx, user, now); err != nil {
		t.Fatal(err)
	}
	if got := activityValue(t, ctx, admin, user); got == nil {
		t.Fatal("precondition: activity not recorded")
	}
	tx, err := admin.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err = NewAccountEraser(tx).AnonymizeAccount(ctx, user, now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if err = tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if got := activityValue(t, ctx, admin, user); got != nil {
		t.Fatalf("anonymized account kept activity %v", got)
	}
}

// The directory returns lastActivityAt as null when unknown and as the stored
// UTC instant when recorded (ADR 0030).
func TestDirectoryReportsActivityNullOrSet(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	if _, err := admin.Exec(ctx, `TRUNCATE mcp_clients, user_accounts, household_memberships, households CASCADE`); err != nil {
		t.Fatal(err)
	}
	unknown := newLiveAccount(t, ctx, admin, "dir_unknown")
	known := newLiveAccount(t, ctx, admin, "dir_known")
	at := time.Date(2026, 12, 30, 8, 15, 0, 0, time.UTC)
	if err := New(app, nil).RecordAccountActivity(ctx, known, at); err != nil {
		t.Fatal(err)
	}
	accounts, err := NewAccountDirectory(app).ListDirectoryAccounts(ctx, household.DirectoryPage{Search: "dir_", Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]*time.Time{}
	for _, a := range accounts {
		seen[a.UserID] = a.LastActivityAt
	}
	if v, ok := seen[unknown]; !ok || v != nil {
		t.Fatalf("unknown account lastActivityAt=%v present=%v, want nil", v, ok)
	}
	if v := seen[known]; v == nil || !v.Equal(at) || v.Location() != time.UTC {
		t.Fatalf("known account lastActivityAt=%v, want %v in UTC", v, at)
	}
}

// Both credential paths run one shared statement (ADR 0030). The MCP adapter
// must stamp the account through the same SQL, and a malformed ID is refused
// before the database is asked.
func TestMCPAccountActivityUsesTheSharedStatement(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	if _, err := admin.Exec(ctx, `TRUNCATE mcp_clients, user_accounts, household_memberships, households CASCADE`); err != nil {
		t.Fatal(err)
	}
	user := newLiveAccount(t, ctx, admin, "activity_mcp")
	at := time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC)
	if err := NewMCPRepository(app).RecordAccountActivity(ctx, user, at); err != nil {
		t.Fatal(err)
	}
	if got := activityValue(t, ctx, admin, user); got == nil || !got.Equal(at) {
		t.Fatalf("MCP path stamped %v, want %v", got, at)
	}
	if err := NewMCPRepository(app).RecordAccountActivity(ctx, "not-a-uuid", at); !errors.Is(err, identity.ErrUnauthenticated) {
		t.Fatalf("malformed MCP owner err=%v; want ErrUnauthenticated", err)
	}
}
