package postgres

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/jackc/pgx/v5/pgxpool"
)

// installIdentityCollisionTrigger makes the identity insert for one marker
// subject collide with an existing (user_id, issuer) row. The collision is a
// real unique violation on oidc_identities_user_id_issuer_key raised by the
// database, so the repository's savepoint and conflict mapping run unchanged.
// The trigger is removed at cleanup.
func installIdentityCollisionTrigger(t *testing.T, ctx context.Context, admin *pgxpool.Pool, marker, name string) {
	t.Helper()
	_, err := admin.Exec(ctx, fmt.Sprintf(`
CREATE OR REPLACE FUNCTION %[1]s() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE clash text;
BEGIN
  IF NEW.subject = '%[2]s' THEN
    SELECT subject INTO clash FROM oidc_identities WHERE user_id = NEW.user_id AND issuer = NEW.issuer LIMIT 1;
    IF clash IS NULL THEN
      -- Deterministic race: a second identity for the same account and issuer
      -- is inserted before this row, so this insert hits the unique key.
      INSERT INTO oidc_identities(issuer, subject, user_id, created_at)
      VALUES (NEW.issuer, '%[2]s-rival', NEW.user_id, NEW.created_at);
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER %[1]s BEFORE INSERT ON oidc_identities FOR EACH ROW EXECUTE FUNCTION %[1]s()`, name, marker))
	if err != nil {
		t.Fatalf("install identity collision trigger: %v", err)
	}
	t.Cleanup(func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_, _ = admin.Exec(cleanup, fmt.Sprintf(`DROP TRIGGER IF EXISTS %[1]s ON oidc_identities; DROP FUNCTION IF EXISTS %[1]s()`, name))
	})
}

// TestOIDCPendingAccountIdentityCollisionRollsBackTheNewAccount: a unique
// identity collision inside the pending-account creation must undo the
// half-created account (savepoint rollback), report a conflict, and still
// consume the continuation. The conflicting owner is not changed.
func TestOIDCPendingAccountIdentityCollisionRollsBackTheNewAccount(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	repo := jitRepo(app)
	now := time.Now().UTC().Truncate(time.Second)
	const marker = "subject-collide-create"
	login := fmt.Sprintf("collide_create_%d", now.UnixNano())
	_, handleHash := jitHandle(170)
	jitResolve(t, repo, identity.OIDCVerifiedIdentity{Issuer: jitIssuer, Subject: marker}, handleHash, now, nil)
	installIdentityCollisionTrigger(t, ctx, admin, marker, "tendo_collide_create")

	_, session := jitSession(171, now)
	_, err := repo.CreatePendingAccount(ctx, identity.OIDCPendingAccountParams{
		HandleHash: handleHash, Issuer: jitIssuer, ClientID: jitClient, Login: login, Session: session, Now: now,
	})
	if !errors.Is(err, identity.ErrOIDCConflict) {
		t.Fatalf("collision err=%v, want ErrOIDCConflict", err)
	}

	var accounts, identities, sessions int
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM user_accounts WHERE login=$1`, login).Scan(&accounts); err != nil || accounts != 0 {
		t.Fatalf("half-created account survived the rollback: accounts=%d err=%v", accounts, err)
	}
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM oidc_identities WHERE subject=$1`, marker).Scan(&identities); err != nil || identities != 0 {
		t.Fatalf("subject identity survived the rollback: %d err=%v", identities, err)
	}
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM user_sessions WHERE token_hash=$1`, session.TokenHash).Scan(&sessions); err != nil || sessions != 0 {
		t.Fatalf("session created for a conflicted continuation: %d err=%v", sessions, err)
	}
	var pending int
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM oidc_pending_logins WHERE handle_hash=$1`, handleHash).Scan(&pending); err != nil || pending != 0 {
		t.Fatalf("conflict kept the continuation: %d err=%v", pending, err)
	}
}
