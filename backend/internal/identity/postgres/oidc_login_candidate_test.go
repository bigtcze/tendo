package postgres

import (
	"context"
	"crypto/sha256"
	"sync"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/identity"
)

// candidateResolve starts a first OIDC login with a derived login candidate and
// returns the pending outcome. The subject has no email, so the continuation is
// always a new-account continuation.
func candidateResolve(t *testing.T, repo *Repository, subject, candidate string, handleHash []byte, now time.Time) identity.OIDCLoginOutcome {
	t.Helper()
	_, session := jitSession(1, now)
	outcome, err := repo.ResolveLogin(context.Background(), identity.OIDCLoginRequest{
		Verified:          identity.OIDCVerifiedIdentity{Issuer: jitIssuer, Subject: subject},
		LoginCandidate:    candidate,
		Session:           session,
		PendingHandleHash: handleHash,
		ClientID:          jitClient,
		Now:               now,
		PendingExpiresAt:  now.Add(identity.OIDCPendingLifetime),
	})
	if err != nil {
		t.Fatal(err)
	}
	return outcome
}

func TestOIDCJITLoginCandidate(t *testing.T) {
	cases := []struct {
		name      string
		taken     []string
		candidate string
		want      string
	}{
		{"candidate becomes the login", nil, "anna.novak", "anna.novak"},
		{"taken candidate takes suffix 2", []string{"anna.novak"}, "anna.novak", "anna.novak2"},
		{"suffix skips taken numbers", []string{"anna.novak", "anna.novak2"}, "anna.novak", "anna.novak3"},
		{"no candidate keeps the generated login", nil, "", "member-gen00001"},
	}
	for index, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx, admin, app, _ := invitationPools(t)
			if _, err := admin.Exec(ctx, `TRUNCATE user_accounts, household_memberships, households CASCADE`); err != nil {
				t.Fatal(err)
			}
			for _, login := range tc.taken {
				if _, err := admin.Exec(ctx, `INSERT INTO user_accounts(login) VALUES($1)`, login); err != nil {
					t.Fatal(err)
				}
			}
			repo := jitRepo(app)
			now := time.Now().UTC().Truncate(time.Second)
			_, handleHash := jitHandle(byte(210 + index))
			subject := "subject-candidate-" + string(rune('a'+index))
			candidateResolve(t, repo, subject, tc.candidate, handleHash, now)
			_, session := jitSession(byte(220+index), now)
			created, err := repo.CreatePendingAccount(ctx, identity.OIDCPendingAccountParams{
				HandleHash: handleHash, Issuer: jitIssuer, ClientID: jitClient, Login: "member-gen00001", Session: session, Now: now,
			})
			if err != nil {
				t.Fatal(err)
			}
			if created.Login != tc.want {
				t.Fatalf("login=%q want %q", created.Login, tc.want)
			}
			var stored string
			if err := admin.QueryRow(ctx, `SELECT login FROM user_accounts WHERE id=$1`, created.UserID).Scan(&stored); err != nil || stored != tc.want {
				t.Fatalf("stored login=%q err=%v", stored, err)
			}
		})
	}
}

// TestOIDCJITLoginCandidateConcurrentCreation holds an uncommitted account with
// the candidate login, starts two creations that must wait on it, and only then
// commits. Both creations must end up on distinct suffixes without a unique
// violation, whatever the interleaving.
func TestOIDCJITLoginCandidateConcurrentCreation(t *testing.T) {
	ctx, admin, app, observer := invitationPools(t)
	if _, err := admin.Exec(ctx, `TRUNCATE user_accounts, household_memberships, households CASCADE`); err != nil {
		t.Fatal(err)
	}
	repo := jitRepo(app)
	now := time.Now().UTC().Truncate(time.Second)
	handles := make([][]byte, 2)
	for index := range handles {
		_, handle := jitHandle(byte(214 + index))
		handles[index] = handle
		candidateResolve(t, repo, "subject-race-"+string(rune('a'+index)), "anna.novak", handle, now)
	}

	holder, err := admin.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = holder.Rollback(ctx) }()
	if _, err := holder.Exec(ctx, `INSERT INTO user_accounts(login) VALUES('anna.novak')`); err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	logins := make([]string, len(handles))
	errs := make([]error, len(handles))
	for index := range handles {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			_, session := jitSession(byte(224+index), now)
			created, err := repo.CreatePendingAccount(context.Background(), identity.OIDCPendingAccountParams{
				HandleHash: handles[index], Issuer: jitIssuer, ClientID: jitClient, Login: "member-race0000" + string(rune('a'+index)), Session: session, Now: now,
			})
			errs[index] = err
			logins[index] = created.Login
		}(index)
	}
	// Both creations must be blocked on the held login before the holder
	// commits, so the conflict path (DO NOTHING, then the next suffix) runs.
	waitForBlockedStatements(t, ctx, observer, "%INSERT INTO user_accounts%", len(handles))
	if err := holder.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	wg.Wait()

	seen := map[string]bool{}
	for index := range handles {
		if errs[index] != nil {
			t.Fatalf("creation %d: %v", index, errs[index])
		}
		seen[logins[index]] = true
	}
	if !seen["anna.novak2"] || !seen["anna.novak3"] || len(seen) != 2 {
		t.Fatalf("logins=%v, want anna.novak2 and anna.novak3", logins)
	}
}

// TestOIDCJITRepeatSignInNeverOverwritesLogin checks that the login is set only
// at creation: a repeat sign-in with a different candidate, or a login changed
// directly in the database, leaves the stored login untouched.
func TestOIDCJITRepeatSignInNeverOverwritesLogin(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	if _, err := admin.Exec(ctx, `TRUNCATE user_accounts, household_memberships, households CASCADE`); err != nil {
		t.Fatal(err)
	}
	repo := jitRepo(app)
	now := time.Now().UTC().Truncate(time.Second)
	_, handleHash := jitHandle(230)
	candidateResolve(t, repo, "subject-stable", "anna.novak", handleHash, now)
	_, session := jitSession(231, now)
	created, err := repo.CreatePendingAccount(ctx, identity.OIDCPendingAccountParams{
		HandleHash: handleHash, Issuer: jitIssuer, ClientID: jitClient, Login: "member-stable01", Session: session, Now: now,
	})
	if err != nil {
		t.Fatal(err)
	}
	if created.Login != "anna.novak" {
		t.Fatalf("created login=%q", created.Login)
	}
	if _, err := admin.Exec(ctx, `UPDATE user_accounts SET login='manual.rename' WHERE id=$1`, created.UserID); err != nil {
		t.Fatal(err)
	}

	_, secondHandle := jitHandle(232)
	outcome, err := repo.ResolveLogin(ctx, identity.OIDCLoginRequest{
		Verified:          identity.OIDCVerifiedIdentity{Issuer: jitIssuer, Subject: "subject-stable"},
		LoginCandidate:    "other.person",
		Session:           identity.NewSession{Method: identity.SignInOIDC, TokenHash: make([]byte, 32), CreatedAt: now, ExpiresAt: now.Add(time.Hour)},
		PendingHandleHash: secondHandle,
		ClientID:          jitClient,
		Now:               now,
		PendingExpiresAt:  now.Add(identity.OIDCPendingLifetime),
	})
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Resolution != identity.OIDCLoginSignedIn {
		t.Fatalf("repeat sign-in outcome=%+v", outcome)
	}
	var stored string
	if err := admin.QueryRow(ctx, `SELECT login FROM user_accounts WHERE id=$1`, created.UserID).Scan(&stored); err != nil || stored != "manual.rename" {
		t.Fatalf("repeat sign-in changed login to %q err=%v", stored, err)
	}
}

// TestLoginRenameRepeatSignInKeepsRename is the #938 slice B regression: an
// instance administrator renames an SSO-only account through the identity
// rename adapter (ADR 0028), and the next sign-in of the same identity keeps the
// renamed login. Unlike the manual SQL update above, the rename runs on the
// runtime role and writes its audit row, so the test covers the real grants.
func TestLoginRenameRepeatSignInKeepsRename(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	if _, err := admin.Exec(ctx, `TRUNCATE user_accounts, household_memberships, households CASCADE`); err != nil {
		t.Fatal(err)
	}
	repo := jitRepo(app)
	now := time.Now().UTC().Truncate(time.Second)
	_, handleHash := jitHandle(250)
	candidateResolve(t, repo, "subject-rename", "anna.novak", handleHash, now)
	_, session := jitSession(251, now)
	created, err := repo.CreatePendingAccount(ctx, identity.OIDCPendingAccountParams{
		HandleHash: handleHash, Issuer: jitIssuer, ClientID: jitClient, Login: "member-rename01", Session: session, Now: now,
	})
	if err != nil {
		t.Fatal(err)
	}
	if created.Login != "anna.novak" {
		t.Fatalf("created login=%q", created.Login)
	}
	var actor string
	if err := admin.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES('rename.regression.actor') RETURNING id::text`).Scan(&actor); err != nil {
		t.Fatal(err)
	}

	tx, err := app.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	renamer := NewAccountRenamer(tx)
	stored, renameable, err := renamer.LockRenameableAccount(ctx, created.UserID)
	if err != nil || stored != "anna.novak" || !renameable {
		t.Fatalf("lock stored=%q renameable=%t err=%v", stored, renameable, err)
	}
	if err := renamer.RenameLogin(ctx, created.UserID, "renamed.person", actor, now); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	_, secondHandle := jitHandle(252)
	outcome, err := repo.ResolveLogin(ctx, identity.OIDCLoginRequest{
		Verified:          identity.OIDCVerifiedIdentity{Issuer: jitIssuer, Subject: "subject-rename"},
		LoginCandidate:    "anna.novak",
		Session:           identity.NewSession{Method: identity.SignInOIDC, TokenHash: make([]byte, 32), CreatedAt: now, ExpiresAt: now.Add(time.Hour)},
		PendingHandleHash: secondHandle,
		ClientID:          jitClient,
		Now:               now,
		PendingExpiresAt:  now.Add(identity.OIDCPendingLifetime),
	})
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Resolution != identity.OIDCLoginSignedIn {
		t.Fatalf("repeat sign-in outcome=%+v", outcome)
	}
	var stored2 string
	if err := admin.QueryRow(ctx, `SELECT login FROM user_accounts WHERE id=$1`, created.UserID).Scan(&stored2); err != nil || stored2 != "renamed.person" {
		t.Fatalf("repeat sign-in login=%q err=%v want renamed.person", stored2, err)
	}
	var audits int
	if err := admin.QueryRow(ctx, `SELECT count(*) FROM login_renames WHERE user_id=$1`, created.UserID).Scan(&audits); err != nil || audits != 1 {
		t.Fatalf("audit rows=%d err=%v want 1", audits, err)
	}
}

// TestOIDCJITDiscardCarriesLoginCandidate checks that a discarded account's
// login becomes the candidate of the new continuation, so the next account
// keeps the same name instead of a generated one.
func TestOIDCJITDiscardCarriesLoginCandidate(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	if _, err := admin.Exec(ctx, `TRUNCATE user_accounts, household_memberships, households CASCADE`); err != nil {
		t.Fatal(err)
	}
	repo := jitRepo(app)
	now := time.Now().UTC().Truncate(time.Second)
	_, handleHash := jitHandle(240)
	candidateResolve(t, repo, "subject-discard-login", "anna.novak", handleHash, now)
	_, session := jitSession(241, now)
	created, err := repo.CreatePendingAccount(ctx, identity.OIDCPendingAccountParams{
		HandleHash: handleHash, Issuer: jitIssuer, ClientID: jitClient, Login: "member-discard9", Session: session, Now: now,
	})
	if err != nil {
		t.Fatal(err)
	}
	if created.Login != "anna.novak" {
		t.Fatalf("created login=%q", created.Login)
	}
	_, newHash := jitHandle(242)
	if _, err := repo.DiscardOIDCAccount(ctx, identity.OIDCDiscardParams{
		HandleHash: newHash, UserID: created.UserID, Issuer: jitIssuer, ClientID: jitClient, Now: now, ExpiresAt: now.Add(identity.OIDCPendingLifetime),
	}); err != nil {
		t.Fatal(err)
	}
	_, nextSession := jitSession(243, now)
	next, err := repo.CreatePendingAccount(ctx, identity.OIDCPendingAccountParams{
		HandleHash: newHash, Issuer: jitIssuer, ClientID: jitClient, Login: "member-discard0", Session: nextSession, Now: now,
	})
	if err != nil {
		t.Fatal(err)
	}
	if next.Login != "anna.novak" {
		t.Fatalf("after discard login=%q, want anna.novak", next.Login)
	}
}

// TestOIDCJITInvitationUsesLoginCandidate checks that an invitation acceptance
// creates the account under the derived candidate and still joins the household.
func TestOIDCJITInvitationUsesLoginCandidate(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	_, house := invitationFixture(t, ctx, admin)
	repo := jitRepo(app)
	now := time.Now().UTC().Truncate(time.Second)
	inviteRaw := make([]byte, 32)
	for i := range inviteRaw {
		inviteRaw[i] = 246
	}
	inviteHash := sha256.Sum256(inviteRaw)
	if _, err := admin.Exec(ctx, `INSERT INTO household_invitations(household_id,created_by_user_id,creation_key,token_hash,created_at,expires_at)
		SELECT $1,id,'candidate-invite',$2,$3,$4 FROM user_accounts LIMIT 1`, house, inviteHash[:], now, now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	_, handleHash := jitHandle(244)
	outcome, err := repo.ResolveLogin(ctx, identity.OIDCLoginRequest{
		Verified:          identity.OIDCVerifiedIdentity{Issuer: jitIssuer, Subject: "subject-invite-candidate"},
		LoginCandidate:    "anna.novak",
		Session:           identity.NewSession{Method: identity.SignInOIDC, TokenHash: make([]byte, 32), CreatedAt: now, ExpiresAt: now.Add(time.Hour)},
		PendingHandleHash: handleHash,
		ClientID:          jitClient,
		InviteTokenHash:   inviteHash[:],
		Now:               now,
		PendingExpiresAt:  now.Add(identity.OIDCPendingLifetime),
	})
	if err != nil || outcome.Resolution != identity.OIDCLoginNeedsPending {
		t.Fatalf("outcome=%+v err=%v", outcome, err)
	}
	_, session := jitSession(245, now)
	created, err := repo.CreatePendingAccount(ctx, identity.OIDCPendingAccountParams{
		HandleHash: handleHash, Issuer: jitIssuer, ClientID: jitClient, Login: "member-invite0001", Session: session, Now: now,
	})
	if err != nil {
		t.Fatal(err)
	}
	if created.Invitation != identity.OIDCInvitationAccepted || created.DefaultHouseholdID != house {
		t.Fatalf("outcome=%+v", created)
	}
	if created.Login != "anna.novak" {
		t.Fatalf("invitation login=%q, want anna.novak", created.Login)
	}
}

// TestOIDCJITDiscardOddLegacyLoginIsNotACandidate checks that discarding an
// account whose login predates the login pattern does not fail on the
// login_candidate CHECK. The continuation falls back to a generated login.
func TestOIDCJITDiscardOddLegacyLoginIsNotACandidate(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	if _, err := admin.Exec(ctx, `TRUNCATE user_accounts, household_memberships, households CASCADE`); err != nil {
		t.Fatal(err)
	}
	repo := jitRepo(app)
	now := time.Now().UTC().Truncate(time.Second)
	_, handleHash := jitHandle(250)
	candidateResolve(t, repo, "subject-odd-legacy", "anna.novak", handleHash, now)
	_, session := jitSession(251, now)
	created, err := repo.CreatePendingAccount(ctx, identity.OIDCPendingAccountParams{
		HandleHash: handleHash, Issuer: jitIssuer, ClientID: jitClient, Login: "member-odd00001", Session: session, Now: now,
	})
	if err != nil {
		t.Fatal(err)
	}
	// A legacy login written before the pattern existed: uppercase and a space.
	if _, err := admin.Exec(ctx, `UPDATE user_accounts SET login='Legacy Odd' WHERE id=$1`, created.UserID); err != nil {
		t.Fatal(err)
	}
	_, newHash := jitHandle(252)
	if _, err := repo.DiscardOIDCAccount(ctx, identity.OIDCDiscardParams{
		HandleHash: newHash, UserID: created.UserID, Issuer: jitIssuer, ClientID: jitClient, Now: now, ExpiresAt: now.Add(identity.OIDCPendingLifetime),
	}); err != nil {
		t.Fatalf("discard of an odd legacy login: %v", err)
	}
	_, nextSession := jitSession(253, now)
	next, err := repo.CreatePendingAccount(ctx, identity.OIDCPendingAccountParams{
		HandleHash: newHash, Issuer: jitIssuer, ClientID: jitClient, Login: "member-odd00002", Session: nextSession, Now: now,
	})
	if err != nil {
		t.Fatal(err)
	}
	if next.Login != "member-odd00002" {
		t.Fatalf("after odd discard login=%q, want the generated fallback", next.Login)
	}
}
