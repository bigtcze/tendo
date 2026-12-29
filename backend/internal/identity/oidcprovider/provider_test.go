package oidcprovider

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"net/url"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/bigtcze/tendo/backend/internal/testoidc"
	"github.com/coreos/go-oidc/v3/oidc"
)

func TestProviderValidation(t *testing.T) {
	cases := []struct {
		name  string
		fault testoidc.Faults
		want  error
	}{
		{name: "bad signature", fault: testoidc.Faults{BadSignature: true}},
		{name: "JWKS unavailable", fault: testoidc.Faults{JWKSUnavailable: true}, want: identity.ErrOIDCProviderUnavailable},
		{name: "wrong issuer", fault: testoidc.Faults{WrongIssuer: true}},
		{name: "wrong audience", fault: testoidc.Faults{WrongAudience: true}},
		{name: "wrong azp", fault: testoidc.Faults{WrongAZP: true}},
		{name: "multi audience missing azp", fault: testoidc.Faults{MultiAudienceNoAZP: true}},
		{name: "expired", fault: testoidc.Faults{Expired: true}},
		{name: "future iat", fault: testoidc.Faults{FutureIssuedAt: true}},
		{name: "missing iat", fault: testoidc.Faults{MissingIssuedAt: true}},
		{name: "string iat", fault: testoidc.Faults{StringIssuedAt: true}},
		{name: "nonce mismatch", fault: testoidc.Faults{NonceMismatch: true}},
		{name: "missing id token", fault: testoidc.Faults{MissingIDToken: true}},
		{name: "empty subject", fault: testoidc.Faults{SubjectEmpty: true}},
		{name: "non-ascii subject", fault: testoidc.Faults{SubjectNonASCII: true}},
		{name: "long subject", fault: testoidc.Faults{SubjectTooLong: true}},
		{name: "disallowed algorithm", fault: testoidc.Faults{DisallowedAlgorithm: true}},
		{name: "undersized RSA signing key", fault: testoidc.Faults{WeakRSAKey: true}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fake, err := testoidc.New()
			if err != nil {
				t.Fatal(err)
			}
			defer fake.Close()
			fake.Faults = tc.fault
			p := New(fake.Issuer(), fake.ClientID, fake.ClientSecret, &http.Client{Timeout: 2 * time.Second}, time.Now, true)
			code, authURL := authorize(t, p, fake, identity.OIDCPurposeLogin)
			_ = authURL
			_, err = p.Exchange(context.Background(), identity.OIDCExchangeParams{Code: code, RedirectURL: fake.Issuer() + "/callback", PKCEVerifier: "verifier-value", Nonce: "nonce-value"})
			want := tc.want
			if want == nil {
				want = identity.ErrOIDCAuthenticationFailed
			}
			if !errors.Is(err, want) {
				t.Fatalf("error=%v, want %v", err, want)
			}
		})
	}
}

type concurrentKeySet struct {
	started chan struct{}
	release chan struct{}
}

func (s *concurrentKeySet) VerifySignature(_ context.Context, jwt string) ([]byte, error) {
	if jwt == "outage" {
		close(s.started)
		<-s.release
		return nil, errors.New("fetching keys JWKS returned 503")
	}
	<-s.started
	return []byte("valid payload"), nil
}

func TestParallelJWKSOutageDoesNotMisclassifyValidVerification(t *testing.T) {
	set := &concurrentKeySet{started: make(chan struct{}), release: make(chan struct{})}
	observed := &observedKeySet{remote: set}
	outageObserver, validObserver := &verificationObserver{}, &verificationObserver{}
	outageDone := make(chan error, 1)
	go func() {
		_, _ = observed.VerifySignature(context.WithValue(context.Background(), verificationObserverKey{}, outageObserver), "outage")
		outageDone <- classifyVerificationError(outageObserver)
	}()
	_, validErr := observed.VerifySignature(context.WithValue(context.Background(), verificationObserverKey{}, validObserver), "valid")
	close(set.release)
	outageErr := <-outageDone
	if validErr != nil || validObserver.keySetErr != nil {
		t.Fatalf("valid verification contaminated: err=%v recorded=%v", validErr, validObserver.keySetErr)
	}
	if !errors.Is(outageErr, identity.ErrOIDCProviderUnavailable) {
		t.Fatalf("outage error=%v", outageErr)
	}
}

func TestJWKSUnavailableIsProviderUnavailable(t *testing.T) {
	fake, err := testoidc.New()
	if err != nil {
		t.Fatal(err)
	}
	defer fake.Close()
	p := New(fake.Issuer(), fake.ClientID, fake.ClientSecret, &http.Client{Timeout: 2 * time.Second}, time.Now, true)
	code, _ := authorize(t, p, fake, identity.OIDCPurposeLogin)
	fake.Faults.JWKSUnavailable = true
	_, err = p.Exchange(context.Background(), identity.OIDCExchangeParams{Code: code, RedirectURL: fake.Issuer() + "/callback", PKCEVerifier: "verifier-value", Nonce: "nonce-value"})
	if !errors.Is(err, identity.ErrOIDCProviderUnavailable) {
		t.Fatalf("error=%v, want provider unavailable", err)
	}
}

func TestSupportedSigningAlgorithms(t *testing.T) {
	allowed := []string{oidc.RS256, oidc.RS384, oidc.RS512, oidc.ES256, oidc.ES384, oidc.ES512, oidc.PS256, oidc.PS384, oidc.PS512, oidc.EdDSA}
	t.Run("all supported algorithms", func(t *testing.T) {
		got := supportedSigningAlgorithms(allowed)
		if len(got) != len(allowed) {
			t.Fatalf("algorithms=%v, want %v", got, allowed)
		}
		for i := range allowed {
			if got[i] != allowed[i] {
				t.Fatalf("algorithms=%v, want %v", got, allowed)
			}
		}
	})
	t.Run("unsupported algorithms", func(t *testing.T) {
		for _, algorithm := range []string{"HS256", "none", "", "rs256"} {
			if got := supportedSigningAlgorithms([]string{algorithm}); len(got) != 0 {
				t.Errorf("algorithm %q retained in %v", algorithm, got)
			}
		}
	})
	t.Run("empty input", func(t *testing.T) {
		if got := supportedSigningAlgorithms(nil); len(got) != 0 {
			t.Fatalf("algorithms=%v, want empty", got)
		}
	})
	t.Run("discovery filters unsupported", func(t *testing.T) {
		fake, err := testoidc.New()
		if err != nil {
			t.Fatal(err)
		}
		defer fake.Close()
		fake.SigningAlgorithms = []string{"HS256", "RS256"}
		p := New(fake.Issuer(), fake.ClientID, fake.ClientSecret, nil, nil, true)
		_, _, algorithms, err := p.discovery(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if len(algorithms) != 1 || algorithms[0] != oidc.RS256 {
			t.Fatalf("stored algorithms=%v, want [%s]", algorithms, oidc.RS256)
		}
	})
}

func TestUnsupportedDiscoveryAlgorithmsKeepGoOIDCDefault(t *testing.T) {
	fake, err := testoidc.New()
	if err != nil {
		t.Fatal(err)
	}
	defer fake.Close()
	fake.SigningAlgorithms = []string{"HS256", "none"}
	p := New(fake.Issuer(), fake.ClientID, fake.ClientSecret, nil, nil, true)
	code, _ := authorize(t, p, fake, identity.OIDCPurposeLogin)
	verified, err := p.Exchange(context.Background(), identity.OIDCExchangeParams{Code: code, RedirectURL: fake.Issuer() + "/callback", PKCEVerifier: "verifier-value", Nonce: "nonce-value"})
	if err != nil || verified.Subject != "subject-1" {
		t.Fatalf("unsupported-only discovery did not retain RS256 default: identity=%+v err=%v", verified, err)
	}
}

func TestFractionalIssuedAtNumericDateAccepted(t *testing.T) {
	fake, err := testoidc.New()
	if err != nil {
		t.Fatal(err)
	}
	defer fake.Close()
	fake.Faults.FractionalIssuedAt = true
	p := New(fake.Issuer(), fake.ClientID, fake.ClientSecret, &http.Client{Timeout: 2 * time.Second}, time.Now, true)
	code, _ := authorize(t, p, fake, identity.OIDCPurposeLogin)
	verified, err := p.Exchange(context.Background(), identity.OIDCExchangeParams{Code: code, RedirectURL: fake.Issuer() + "/callback", PKCEVerifier: "verifier-value", Nonce: "nonce-value"})
	if err != nil || verified.Subject != "subject-1" {
		t.Fatalf("fractional NumericDate rejected: %+v err=%v", verified, err)
	}
}

func TestProviderSuccessAndAuthorizationParameters(t *testing.T) {
	fake, err := testoidc.New()
	if err != nil {
		t.Fatal(err)
	}
	defer fake.Close()
	p := New(fake.Issuer(), fake.ClientID, fake.ClientSecret, nil, nil, true)
	verifier := "verifier-value"
	for _, purpose := range []identity.OIDCPurpose{identity.OIDCPurposeLogin, identity.OIDCPurposeLink} {
		a := identity.OIDCAuthorizationParams{Issuer: fake.Issuer(), ClientID: fake.ClientID, RedirectURL: fake.Issuer() + "/callback", State: "independent-state", Nonce: "fresh-nonce", PKCEVerifier: verifier, Purpose: purpose}
		auth, err := p.AuthorizationURL(context.Background(), a)
		if err != nil {
			t.Fatal(err)
		}
		u, err := url.Parse(auth)
		if err != nil {
			t.Fatal(err)
		}
		q := u.Query()
		sum := sha256.Sum256([]byte(verifier))
		if q.Get("code_challenge") != base64.RawURLEncoding.EncodeToString(sum[:]) || q.Get("code_challenge_method") != "S256" || q.Get("scope") != "openid profile email" || q.Get("response_type") != "code" || q.Get("nonce") != a.Nonce || q.Get("state") != a.State || q.Get("redirect_uri") != a.RedirectURL {
			t.Fatalf("authorization params=%v", q)
		}
		if purpose == identity.OIDCPurposeLink && q.Get("prompt") != "login" {
			t.Fatalf("link prompt=%q", q.Get("prompt"))
		}
		if purpose == identity.OIDCPurposeLogin && q.Has("prompt") {
			t.Fatalf("login prompt unexpectedly present: %v", q)
		}
	}
	code, _ := authorize(t, p, fake, identity.OIDCPurposeLogin)
	verified, err := p.Exchange(context.Background(), identity.OIDCExchangeParams{Code: code, RedirectURL: fake.Issuer() + "/callback", PKCEVerifier: "verifier-value", Nonce: "nonce-value"})
	if err != nil || verified.Issuer != fake.Issuer() || verified.Subject != "subject-1" || verified.Email != "" || verified.EmailVerified {
		t.Fatalf("identity=%+v err=%v", verified, err)
	}
	if scope := fake.TokenScope(); scope != "openid profile email" {
		t.Fatalf("token request scope=%q", scope)
	}
	cachedCode, _ := authorize(t, p, fake, identity.OIDCPurposeLogin)
	fake.Faults.JWKSUnavailable = true
	cachedIdentity, err := p.Exchange(context.Background(), identity.OIDCExchangeParams{Code: cachedCode, RedirectURL: fake.Issuer() + "/callback", PKCEVerifier: verifier, Nonce: "nonce-value"})
	if err != nil || cachedIdentity.Subject != "subject-1" {
		t.Fatalf("cached-key verification identity=%+v err=%v", cachedIdentity, err)
	}
}

func TestDiscoveryRequirements(t *testing.T) {
	cases := []struct {
		name      string
		fault     testoidc.Faults
		allowHTTP bool
	}{
		{name: "HTTP JWKS rejected in HTTPS mode", fault: testoidc.Faults{SecureAuthEndpoints: true, WrongJWKSHTTP: true}},
		{name: "missing authorization endpoint", fault: testoidc.Faults{MissingAuthEndpoint: true}, allowHTTP: true},
		{name: "missing token endpoint", fault: testoidc.Faults{MissingTokenEndpoint: true}, allowHTTP: true},
		{name: "missing JWKS URI", fault: testoidc.Faults{MissingJWKSURI: true}, allowHTTP: true},
		{name: "response types omit code", fault: testoidc.Faults{NoCodeResponseType: true}, allowHTTP: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fake, err := testoidc.New()
			if err != nil {
				t.Fatal(err)
			}
			defer fake.Close()
			fake.Faults = tc.fault
			p := New(fake.Issuer(), fake.ClientID, fake.ClientSecret, nil, nil, tc.allowHTTP)
			_, err = p.AuthorizationURL(context.Background(), identity.OIDCAuthorizationParams{Issuer: fake.Issuer(), ClientID: fake.ClientID})
			if !errors.Is(err, identity.ErrOIDCProviderUnavailable) {
				t.Fatalf("error=%v, want provider unavailable", err)
			}
		})
	}
}

func TestDiscoveryFailureNotCachedOnSameProvider(t *testing.T) {
	fake, err := testoidc.New()
	if err != nil {
		t.Fatal(err)
	}
	defer fake.Close()
	fake.Faults.DiscoveryUnavailable = true
	p := New(fake.Issuer(), fake.ClientID, fake.ClientSecret, nil, nil, true)
	params := identity.OIDCAuthorizationParams{Issuer: fake.Issuer(), ClientID: fake.ClientID}
	if _, err = p.AuthorizationURL(context.Background(), params); !errors.Is(err, identity.ErrOIDCProviderUnavailable) {
		t.Fatalf("first discovery error=%v", err)
	}
	fake.Faults.DiscoveryUnavailable = false
	if _, err = p.AuthorizationURL(context.Background(), params); err != nil {
		t.Fatalf("same instance did not recover: %v", err)
	}
}

func TestRedirectPolicyRejectsDowngradeAndCapsRedirects(t *testing.T) {
	p := New("https://issuer.test", "client", "secret", nil, nil, false)
	prev, _ := http.NewRequest(http.MethodGet, "https://issuer.test/start", nil)
	next, _ := http.NewRequest(http.MethodGet, "http://issuer.test/next", nil)
	if err := p.RedirectPolicy()(next, []*http.Request{prev}); err == nil {
		t.Fatal("HTTPS downgrade accepted")
	}
	if err := p.RedirectPolicy()(prev, []*http.Request{prev, prev, prev}); err == nil {
		t.Fatal("redirect limit not enforced")
	}
}

func TestTokenEndpointErrorsAreTyped(t *testing.T) {
	for _, tc := range []struct {
		name    string
		fault   testoidc.Faults
		timeout time.Duration
		want    error
	}{{name: "server error", fault: testoidc.Faults{TokenServerError: true}, timeout: time.Second, want: identity.ErrOIDCProviderUnavailable}, {name: "timeout", fault: testoidc.Faults{Delay: 150 * time.Millisecond}, timeout: 20 * time.Millisecond, want: identity.ErrOIDCProviderUnavailable}, {name: "invalid grant", fault: testoidc.Faults{InvalidGrant: true}, timeout: time.Second, want: identity.ErrOIDCAuthenticationFailed}} {
		t.Run(tc.name, func(t *testing.T) {
			fake, err := testoidc.New()
			if err != nil {
				t.Fatal(err)
			}
			defer fake.Close()
			fake.Faults = tc.fault
			p := New(fake.Issuer(), fake.ClientID, fake.ClientSecret, &http.Client{Timeout: tc.timeout}, time.Now, true)
			code, _ := authorize(t, p, fake, identity.OIDCPurposeLogin)
			_, err = p.Exchange(context.Background(), identity.OIDCExchangeParams{Code: code, RedirectURL: fake.Issuer() + "/callback", PKCEVerifier: "verifier-value", Nonce: "nonce-value"})
			if !errors.Is(err, tc.want) {
				t.Fatalf("error=%v want %v", err, tc.want)
			}
		})
	}
}

func authorize(t *testing.T, p *Provider, fake *testoidc.Provider, purpose identity.OIDCPurpose) (string, string) {
	t.Helper()
	// The fake provider only issues codes to a registered callback, so register the one this flow uses.
	fake.RedirectURI = fake.Issuer() + "/callback"
	verifier := "verifier-value"
	a := identity.OIDCAuthorizationParams{Issuer: fake.Issuer(), ClientID: fake.ClientID, RedirectURL: fake.RedirectURI, State: "state-value", Nonce: "nonce-value", PKCEVerifier: verifier, Purpose: purpose}
	auth, err := p.AuthorizationURL(context.Background(), a)
	if err != nil {
		t.Fatal(err)
	}
	u, _ := url.Parse(auth)
	client := &http.Client{CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Get(u.String())
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	loc, err := url.Parse(resp.Header.Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	code := loc.Query().Get("code")
	if code == "" {
		t.Fatalf("provider returned no code: status=%d location=%q", resp.StatusCode, resp.Header.Get("Location"))
	}
	return code, auth
}

func TestVerifiedEmailClaims(t *testing.T) {
	cases := []struct {
		name         string
		configured   map[string]testoidc.TestEmail
		wantEmail    string
		wantVerified bool
	}{
		{"boolean true", map[string]testoidc.TestEmail{"subject-1": {Address: "anna@example.test", Verified: true}}, "anna@example.test", true},
		{"boolean true with non-canonical domain", map[string]testoidc.TestEmail{"subject-1": {Address: "anna@EXAMPLE.test", Verified: true}}, "anna@example.test", true},
		{"string true is rejected", map[string]testoidc.TestEmail{"subject-1": {Address: "anna@example.test", Verified: "true"}}, "", false},
		{"boolean false is rejected", map[string]testoidc.TestEmail{"subject-1": {Address: "anna@example.test", Verified: false}}, "", false},
		{"missing claims", nil, "", false},
		{"unusable address is treated as missing", map[string]testoidc.TestEmail{"subject-1": {Address: "not-an-email", Verified: true}}, "", false},
		{"non-ascii address is treated as missing", map[string]testoidc.TestEmail{"subject-1": {Address: "anna@exämple.test", Verified: true}}, "", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fake, err := testoidc.New()
			if err != nil {
				t.Fatal(err)
			}
			defer fake.Close()
			fake.Emails = tc.configured
			p := New(fake.Issuer(), fake.ClientID, fake.ClientSecret, nil, nil, true)
			code, _ := authorize(t, p, fake, identity.OIDCPurposeLogin)
			verified, err := p.Exchange(context.Background(), identity.OIDCExchangeParams{Code: code, RedirectURL: fake.Issuer() + "/callback", PKCEVerifier: "verifier-value", Nonce: "nonce-value"})
			if err != nil {
				t.Fatal(err)
			}
			if verified.Email != tc.wantEmail || verified.EmailVerified != tc.wantVerified {
				t.Fatalf("identity=%+v", verified)
			}
		})
	}
}

func TestVerifiedProfileClaims(t *testing.T) {
	cases := []struct {
		name       string
		configured map[string]testoidc.TestProfile
		want       identity.OIDCProfile
	}{
		{"all claims", map[string]testoidc.TestProfile{"subject-1": {GivenName: "Šárka", FamilyName: "Nováková", Name: "Šárka Nováková", PreferredUsername: "sarka"}},
			identity.OIDCProfile{GivenName: "Šárka", FamilyName: "Nováková", Name: "Šárka Nováková", PreferredUsername: "sarka"}},
		{"missing claims are empty", nil, identity.OIDCProfile{}},
		{"partial claims keep only what is present", map[string]testoidc.TestProfile{"subject-1": {GivenName: "Anna"}},
			identity.OIDCProfile{GivenName: "Anna"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fake, err := testoidc.New()
			if err != nil {
				t.Fatal(err)
			}
			defer fake.Close()
			fake.Profiles = tc.configured
			p := New(fake.Issuer(), fake.ClientID, fake.ClientSecret, nil, nil, true)
			code, _ := authorize(t, p, fake, identity.OIDCPurposeLogin)
			verified, err := p.Exchange(context.Background(), identity.OIDCExchangeParams{Code: code, RedirectURL: fake.Issuer() + "/callback", PKCEVerifier: "verifier-value", Nonce: "nonce-value"})
			if err != nil {
				t.Fatalf("profile claims must never fail sign-in: %v", err)
			}
			if verified.Profile != tc.want {
				t.Fatalf("profile=%+v want %+v", verified.Profile, tc.want)
			}
		})
	}
}
