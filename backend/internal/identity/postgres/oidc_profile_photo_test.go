package postgres

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/bigtcze/tendo/backend/internal/identity/oidcprovider"
	"github.com/bigtcze/tendo/backend/internal/platform/security"
	"github.com/bigtcze/tendo/backend/internal/testoidc"
)

const (
	photoFirstURL  = "https://cdn.example.test/first.png"
	photoSecondURL = "https://cdn.example.test/second.png"
)

// photoState reads the stored photo pair of one identity. ok is false when
// the identity has no photo, or does not exist yet.
func photoState(t *testing.T, ctx context.Context, admin *pgxpool.Pool, issuer, subject string) (url, revision string, ok bool) {
	t.Helper()
	var u, r *string
	err := admin.QueryRow(ctx, `SELECT picture_url, picture_revision FROM oidc_identities WHERE issuer=$1 AND subject=$2`, issuer, subject).Scan(&u, &r)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", false
	}
	if err != nil {
		t.Fatal(err)
	}
	if u == nil || r == nil {
		if (u == nil) != (r == nil) {
			t.Fatalf("picture pair split: url=%v revision=%v", u, r)
		}
		return "", "", false
	}
	return *u, *r, true
}

// photoService builds the real OIDC service over the testoidc provider and
// Postgres, as the admission test does. It returns the capturing adapter the
// round trip reads the authorization URL and state from.
func photoService(t *testing.T, app *pgxpool.Pool, fake *testoidc.Provider) (*identity.OIDCService, *captureOIDCProvider) {
	t.Helper()
	fake.RedirectURI = "http://tendo.test/api/v1/auth/oidc/callback"
	repo := New(app, nil)
	sessions, err := identity.NewSessionService(repo, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	sessions.SetPasswordVerifier(security.NewPasswordGate(2).VerifyPassword)
	adapter := &captureOIDCProvider{Provider: oidcprovider.New(fake.Issuer(), fake.ClientID, fake.ClientSecret, &http.Client{Timeout: 3 * time.Second}, time.Now, true)}
	service, err := identity.NewOIDCService(repo, adapter, fake.Issuer(), fake.ClientID, "Test", "http://tendo.test", time.Now, nil, sessions.VerifyCurrentPassword)
	if err != nil {
		t.Fatal(err)
	}
	service.SetAllowHTTPPicture(true)
	return service, adapter
}

// signInWithPicture runs one real login round trip for subject and returns the
// callback result. picture is the claim the provider emits ("" means absent).
func signInWithPicture(t *testing.T, ctx context.Context, fake *testoidc.Provider, service *identity.OIDCService, adapter *captureOIDCProvider, subject, picture string) identity.OIDCCallbackResult {
	t.Helper()
	fake.Subject = subject
	fake.Subjects = []string{subject}
	fake.Profiles = map[string]testoidc.TestProfile{subject: {Picture: picture}}
	start, err := service.Start(ctx, identity.OIDCStartParams{Purpose: identity.OIDCPurposeLogin})
	if err != nil {
		t.Fatal(err)
	}
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	auth, err := url.Parse(adapter.lastURL)
	if err != nil {
		t.Fatal(err)
	}
	response, err := client.Get(auth.String())
	if err != nil {
		t.Fatal(err)
	}
	location, err := url.Parse(response.Header.Get("Location"))
	_ = response.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	result, err := service.Callback(ctx, url.Values{"state": {adapter.last.State}, "code": {location.Query().Get("code")}}, start.BrowserToken, "")
	if err != nil {
		t.Fatal(err)
	}
	return result
}

// TestOIDCProfilePhotoInvitedFirstSignInStoresPhoto proves the invitation
// first-login path: the picture rides the pending continuation and the account
// created from it gets the stored photo, with a revision.
func TestOIDCProfilePhotoInvitedFirstSignInStoresPhoto(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	_, house := invitationFixture(t, ctx, admin)
	repo := jitRepo(app)
	now := time.Now().UTC().Truncate(time.Second)
	inviteRaw := make([]byte, 32)
	for i := range inviteRaw {
		inviteRaw[i] = 240
	}
	inviteHash := sha256.Sum256(inviteRaw)
	if _, err := admin.Exec(ctx, `INSERT INTO household_invitations(household_id,created_by_user_id,creation_key,token_hash,created_at,expires_at)
		SELECT $1,id,'photo-invite',$2,$3,$4 FROM user_accounts LIMIT 1`, house, inviteHash[:], now, now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	_, handleHash := jitHandle(239)
	subject := "subject-photo-invite"
	outcome, err := repo.ResolveLogin(ctx, identity.OIDCLoginRequest{
		Verified:          identity.OIDCVerifiedIdentity{Issuer: jitIssuer, Subject: subject, Email: "invited@example.test", EmailVerified: true},
		Photo:             identity.OIDCPhoto{URL: photoFirstURL, Revision: "0123456789abcdef0123456789abcdef"},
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
	if _, _, ok := photoState(t, ctx, admin, jitIssuer, subject); ok {
		t.Fatal("photo written before the account exists")
	}
	_, session := jitSession(238, now)
	created, err := repo.CreatePendingAccount(ctx, identity.OIDCPendingAccountParams{
		HandleHash: handleHash, Issuer: jitIssuer, ClientID: jitClient, Login: "member-photo0001", Session: session, Now: now,
	})
	if err != nil {
		t.Fatal(err)
	}
	if created.Invitation != identity.OIDCInvitationAccepted {
		t.Fatalf("invitation outcome=%+v", created)
	}
	storedURL, storedRevision, ok := photoState(t, ctx, admin, jitIssuer, subject)
	if !ok || storedURL != photoFirstURL || storedRevision != "0123456789abcdef0123456789abcdef" {
		t.Fatalf("stored photo=%q/%q ok=%v", storedURL, storedRevision, ok)
	}
}

// TestOIDCProfilePhotoRefreshAndClear drives a real sign-in per state: a
// changed picture changes the stored URL and revision, an unchanged URL still
// gets a fresh revision, and an absent claim clears the photo without
// blocking sign-in.
func TestOIDCProfilePhotoRefreshAndClear(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	if _, err := admin.Exec(ctx, `TRUNCATE user_accounts, household_memberships, households CASCADE`); err != nil {
		t.Fatal(err)
	}
	fake, err := testoidc.New()
	if err != nil {
		t.Fatal(err)
	}
	defer fake.Close()
	service, adapter := photoService(t, app, fake)
	subject := "subject-photo-refresh"
	var user string
	if err := admin.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES($1) RETURNING id::text`, fmt.Sprintf("photo_refresh_%d", time.Now().UnixNano())).Scan(&user); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, `INSERT INTO oidc_identities(issuer,subject,user_id,created_at) VALUES($1,$2,$3,now())`, fake.Issuer(), subject, user); err != nil {
		t.Fatal(err)
	}

	first := signInWithPicture(t, ctx, fake, service, adapter, subject, photoFirstURL)
	if first.SessionToken == "" {
		t.Fatalf("first sign-in refused: %+v", first)
	}
	url1, rev1, ok := photoState(t, ctx, admin, fake.Issuer(), subject)
	if !ok || url1 != photoFirstURL || rev1 == "" {
		t.Fatalf("after first sign-in photo=%q/%q ok=%v", url1, rev1, ok)
	}

	changed := signInWithPicture(t, ctx, fake, service, adapter, subject, photoSecondURL)
	if changed.SessionToken == "" {
		t.Fatalf("changed-picture sign-in refused: %+v", changed)
	}
	url2, rev2, _ := photoState(t, ctx, admin, fake.Issuer(), subject)
	if url2 != photoSecondURL || rev2 == rev1 {
		t.Fatalf("changed picture stored url=%q revision unchanged=%v", url2, rev2 == rev1)
	}

	same := signInWithPicture(t, ctx, fake, service, adapter, subject, photoSecondURL)
	if same.SessionToken == "" {
		t.Fatalf("unchanged-URL sign-in refused: %+v", same)
	}
	_, rev3, _ := photoState(t, ctx, admin, fake.Issuer(), subject)
	if rev3 == rev2 {
		t.Fatal("an unchanged URL must still get a new revision")
	}

	absent := signInWithPicture(t, ctx, fake, service, adapter, subject, "")
	if absent.SessionToken == "" {
		t.Fatalf("absent-claim sign-in blocked: %+v", absent)
	}
	if _, _, ok := photoState(t, ctx, admin, fake.Issuer(), subject); ok {
		t.Fatal("an absent claim must clear the stored photo")
	}

	invalid := signInWithPicture(t, ctx, fake, service, adapter, subject, "ftp://cdn.example.test/bad.png")
	if invalid.SessionToken == "" {
		t.Fatalf("invalid-claim sign-in blocked: %+v", invalid)
	}
	if _, _, ok := photoState(t, ctx, admin, fake.Issuer(), subject); ok {
		t.Fatal("an invalid claim must clear the stored photo")
	}
}

// TestOIDCProfilePhotoLinkStoresPhoto proves the account-page link flow: an
// existing signed-in account links a provider identity whose picture claim is
// stored on that link.
func TestOIDCProfilePhotoLinkStoresPhoto(t *testing.T) {
	ctx, admin, app, _ := invitationPools(t)
	if _, err := admin.Exec(ctx, `TRUNCATE user_accounts, household_memberships, households CASCADE`); err != nil {
		t.Fatal(err)
	}
	fake, err := testoidc.New()
	if err != nil {
		t.Fatal(err)
	}
	defer fake.Close()
	service, adapter := photoService(t, app, fake)
	var user string
	if err := admin.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES($1) RETURNING id::text`, fmt.Sprintf("photo_link_%d", time.Now().UnixNano())).Scan(&user); err != nil {
		t.Fatal(err)
	}
	passwordHash, err := security.HashPassword("correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, `INSERT INTO local_credentials(user_id,password_hash) VALUES($1,$2)`, user, passwordHash); err != nil {
		t.Fatal(err)
	}
	linkRaw := make([]byte, 32)
	for i := range linkRaw {
		linkRaw[i] = 235
	}
	linkToken := base64.RawURLEncoding.EncodeToString(linkRaw)
	linkHash := sha256.Sum256([]byte(linkToken))
	var linkSession string
	if err := admin.QueryRow(ctx, `INSERT INTO user_sessions(user_id,token_hash,created_at,expires_at,sign_in_method) VALUES($1,$2,now(),now()+interval '1 day','password') RETURNING id::text`, user, linkHash[:]).Scan(&linkSession); err != nil {
		t.Fatal(err)
	}
	subject := "subject-photo-link"
	fake.Subject = subject
	fake.Subjects = []string{subject}
	fake.Profiles = map[string]testoidc.TestProfile{subject: {Picture: photoFirstURL}}
	start, err := service.Start(ctx, identity.OIDCStartParams{
		Purpose:         identity.OIDCPurposeLink,
		Principal:       identity.Principal{UserID: user},
		Session:         identity.SessionInfo{ID: linkSession, Principal: identity.Principal{UserID: user}},
		CurrentPassword: "correct horse battery",
	})
	if err != nil {
		t.Fatal(err)
	}
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	auth, err := url.Parse(adapter.lastURL)
	if err != nil {
		t.Fatal(err)
	}
	response, err := client.Get(auth.String())
	if err != nil {
		t.Fatal(err)
	}
	location, err := url.Parse(response.Header.Get("Location"))
	_ = response.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	result, err := service.Callback(ctx, url.Values{"state": {adapter.last.State}, "code": {location.Query().Get("code")}}, start.BrowserToken, linkToken)
	if err != nil {
		t.Fatal(err)
	}
	if result.Destination != "/account#oidc=connected" || result.SessionToken == "" {
		t.Fatalf("link result=%+v", result)
	}
	storedURL, storedRevision, ok := photoState(t, ctx, admin, fake.Issuer(), subject)
	if !ok || storedURL != photoFirstURL || storedRevision == "" {
		t.Fatalf("linked photo=%q/%q ok=%v", storedURL, storedRevision, ok)
	}
}
