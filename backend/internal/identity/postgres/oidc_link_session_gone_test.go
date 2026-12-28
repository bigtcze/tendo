package postgres

import (
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/identity"
)

// TestOIDCLinkRefusesAnInitiatingSessionThatIsNoLongerLive: a browser can lose
// its initiating session while it is at the provider (logout, expiry, or
// deletion). The link must then fail with ErrOIDCSessionChanged and change
// nothing: no identity is linked, no replacement session is issued, and the
// account keeps its existing sessions.
func TestOIDCLinkRefusesAnInitiatingSessionThatIsNoLongerLive(t *testing.T) {
	cases := []struct {
		name    string
		expired bool
	}{
		{name: "initiating session was logged out", expired: false},
		{name: "initiating session expired at the provider", expired: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx, admin, app, _ := invitationPools(t)
			repo := jitRepo(app)
			now := time.Now().UTC().Truncate(time.Second)
			login := fmt.Sprintf("oidc_gone_%t_%d", tc.expired, time.Now().UnixNano())
			var user string
			if err := admin.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES($1) RETURNING id::text`, login).Scan(&user); err != nil {
				t.Fatal(err)
			}
			// The initiating session is inserted already gone, or with an expiry
			// that is not after the callback time. Either way the guarded DELETE
			// must find nothing.
			expires := now.Add(time.Hour)
			if tc.expired {
				expires = now.Add(-time.Minute)
			}
			var session string
			seed := byte(150)
			if tc.expired {
				seed = 160
			}
			if err := admin.QueryRow(ctx, `INSERT INTO user_sessions(user_id,token_hash,created_at,expires_at,sign_in_method) VALUES($1,$2,$3,$4,'password') RETURNING id::text`,
				user, bytes32(seed), now.Add(-time.Hour), expires).Scan(&session); err != nil {
				t.Fatal(err)
			}
			if !tc.expired {
				if _, err := admin.Exec(ctx, `DELETE FROM user_sessions WHERE id=$1::uuid`, session); err != nil {
					t.Fatal(err)
				}
			}

			verified := identity.OIDCVerifiedIdentity{Issuer: "https://gone.issuer.test", Subject: "gone-subject"}
			replacement := bytes32(seed + 1)
			_, err := repo.LinkAndCreateSession(ctx, identity.OIDCFlow{UserID: user, SessionID: session}, verified,
				identity.NewSession{Method: identity.SignInOIDC, UserID: user, TokenHash: replacement, CreatedAt: now, ExpiresAt: now.Add(time.Hour)}, bytes32(seed+2))
			if !errors.Is(err, identity.ErrOIDCSessionChanged) {
				t.Fatalf("link err=%v, want ErrOIDCSessionChanged", err)
			}

			var identities, issued int
			if err := admin.QueryRow(ctx, `SELECT count(*) FROM oidc_identities WHERE issuer=$1 AND subject=$2`, verified.Issuer, verified.Subject).Scan(&identities); err != nil || identities != 0 {
				t.Fatalf("identity linked despite a gone session: count=%d err=%v", identities, err)
			}
			if err := admin.QueryRow(ctx, `SELECT count(*) FROM user_sessions WHERE token_hash=$1`, replacement).Scan(&issued); err != nil || issued != 0 {
				t.Fatalf("replacement session issued despite a gone session: count=%d err=%v", issued, err)
			}
		})
	}
}
