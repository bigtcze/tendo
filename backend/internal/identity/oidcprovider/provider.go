package oidcprovider

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

type Provider struct {
	issuer, clientID, clientSecret string
	client                         *http.Client
	clock                          func() time.Time
	allowHTTP                      bool
	mu                             sync.Mutex
	discovered                     *oidc.Provider
	keySet                         *observedKeySet
	algorithms                     []string
}

func New(issuer, clientID, secret string, client *http.Client, clock func() time.Time, allowHTTP bool) *Provider {
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	} else {
		copy := *client
		client = &copy
		if client.Timeout == 0 {
			client.Timeout = 10 * time.Second
		}
	}
	priorCheck := client.CheckRedirect
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 3 {
			return errors.New("OIDC redirect limit exceeded")
		}
		if len(via) > 0 && strings.EqualFold(via[len(via)-1].URL.Scheme, "https") && strings.EqualFold(req.URL.Scheme, "http") {
			return errors.New("OIDC HTTPS downgrade refused")
		}
		if priorCheck != nil {
			return priorCheck(req, via)
		}
		return nil
	}
	if clock == nil {
		clock = time.Now
	}
	return &Provider{issuer: issuer, clientID: clientID, clientSecret: secret, client: client, clock: clock, allowHTTP: allowHTTP}
}

type discoveryClaims struct {
	AuthorizationEndpoint  string   `json:"authorization_endpoint"`
	TokenEndpoint          string   `json:"token_endpoint"`
	JWKSURI                string   `json:"jwks_uri"`
	ResponseTypesSupported []string `json:"response_types_supported"`
	SigningAlgorithms      []string `json:"id_token_signing_alg_values_supported"`
}

func (p *Provider) discovery(ctx context.Context) (*oidc.Provider, *observedKeySet, []string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.discovered != nil {
		return p.discovered, p.keySet, p.algorithms, nil
	}
	ctx = oidc.ClientContext(ctx, p.client)
	provider, err := oidc.NewProvider(ctx, p.issuer)
	if err != nil {
		return nil, nil, nil, identity.ErrOIDCProviderUnavailable
	}
	var claims discoveryClaims
	if err = provider.Claims(&claims); err != nil {
		return nil, nil, nil, identity.ErrOIDCProviderUnavailable
	}
	for _, endpoint := range []string{claims.AuthorizationEndpoint, claims.TokenEndpoint, claims.JWKSURI} {
		if endpoint == "" || validateEndpoint(endpoint, p.allowHTTP) != nil {
			return nil, nil, nil, identity.ErrOIDCProviderUnavailable
		}
	}
	if len(claims.ResponseTypesSupported) > 0 {
		found := false
		for _, responseType := range claims.ResponseTypesSupported {
			if responseType == "code" {
				found = true
				break
			}
		}
		if !found {
			return nil, nil, nil, identity.ErrOIDCProviderUnavailable
		}
	}
	p.discovered = provider
	p.algorithms = supportedSigningAlgorithms(claims.SigningAlgorithms)
	p.keySet = newKeySet(p.client, claims.JWKSURI)
	return provider, p.keySet, p.algorithms, nil
}

func supportedSigningAlgorithms(advertised []string) []string {
	// Mirror go-oidc's RS/ES/PS/EdDSA supportedAlgorithms allowlist; ML-DSA
	// (go-oidc v3.22.0, Go 1.27) is deliberately not admitted. Do not admit
	// algorithms such as HS256 or none from provider metadata.
	allowed := map[string]bool{
		oidc.RS256: true, oidc.RS384: true, oidc.RS512: true,
		oidc.ES256: true, oidc.ES384: true, oidc.ES512: true,
		oidc.PS256: true, oidc.PS384: true, oidc.PS512: true,
		oidc.EdDSA: true,
	}
	filtered := make([]string, 0, len(advertised))
	for _, alg := range advertised {
		if allowed[alg] {
			filtered = append(filtered, alg)
		}
	}
	return filtered
}

func validateEndpoint(raw string, allowHTTP bool) error {
	u, err := url.Parse(raw)
	if err != nil || !u.IsAbs() || u.Host == "" || u.User != nil || u.Fragment != "" ||
		(u.Scheme != "https" && u.Scheme != "http") || (u.Scheme == "http" && !allowHTTP) {
		return errors.New("invalid OIDC endpoint")
	}
	return nil
}

func (p *Provider) AuthorizationURL(ctx context.Context, a identity.OIDCAuthorizationParams) (string, error) {
	provider, _, _, err := p.discovery(ctx)
	if err != nil {
		return "", err
	}
	if a.Issuer != p.issuer || a.ClientID != p.clientID {
		return "", identity.ErrOIDCAuthenticationFailed
	}
	sum := sha256.Sum256([]byte(a.PKCEVerifier))
	cfg := oauth2.Config{
		ClientID: p.clientID, ClientSecret: p.clientSecret, Endpoint: provider.Endpoint(),
		RedirectURL: a.RedirectURL, Scopes: []string{oidc.ScopeOpenID, "profile", "email"},
	}
	options := []oauth2.AuthCodeOption{
		oauth2.SetAuthURLParam("nonce", a.Nonce),
		oauth2.SetAuthURLParam("code_challenge", base64.RawURLEncoding.EncodeToString(sum[:])),
		oauth2.SetAuthURLParam("code_challenge_method", "S256"),
		oauth2.SetAuthURLParam("response_mode", "query"),
	}
	if a.Purpose == identity.OIDCPurposeLink {
		options = append(options, oauth2.SetAuthURLParam("prompt", "login"))
	}
	return cfg.AuthCodeURL(a.State, options...), nil
}

type verificationObserver struct {
	keySetErr error
}

type verificationObserverKey struct{}

type observedKeySet struct {
	remote oidc.KeySet
}

func (s *observedKeySet) VerifySignature(ctx context.Context, jwt string) ([]byte, error) {
	payload, err := s.remote.VerifySignature(ctx, jwt)
	if observer, ok := ctx.Value(verificationObserverKey{}).(*verificationObserver); ok {
		observer.keySetErr = err
	}
	return payload, err
}

func classifyVerificationError(observer *verificationObserver) error {
	if observer != nil && isKeySetFetchError(observer.keySetErr) {
		return identity.ErrOIDCProviderUnavailable
	}
	return identity.ErrOIDCAuthenticationFailed
}

func isKeySetFetchError(err error) bool {
	// RemoteKeySet wraps fetch errors with this prefix; it exposes no typed fetch
	// error, and its fetch uses the construction context rather than this call's
	// context. The outage test pins this dependency behavior across upgrades.
	return err != nil && strings.HasPrefix(err.Error(), "fetching keys ")
}

func (p *Provider) Exchange(ctx context.Context, x identity.OIDCExchangeParams) (identity.OIDCVerifiedIdentity, error) {
	if x.CallbackIssuer != "" && x.CallbackIssuer != p.issuer {
		return identity.OIDCVerifiedIdentity{}, identity.ErrOIDCAuthenticationFailed
	}
	provider, keySet, algorithms, err := p.discovery(ctx)
	if err != nil {
		return identity.OIDCVerifiedIdentity{}, err
	}
	token, err := p.tokenRequest(ctx, provider, x)
	if err != nil {
		return identity.OIDCVerifiedIdentity{}, err
	}
	id, err := p.verifyIDToken(ctx, keySet, algorithms, token)
	if err != nil {
		return identity.OIDCVerifiedIdentity{}, err
	}
	return p.validateClaims(id, x.Nonce)
}

func (p *Provider) tokenRequest(ctx context.Context, provider *oidc.Provider, x identity.OIDCExchangeParams) (*oauth2.Token, error) {
	ctx = oidc.ClientContext(ctx, p.client)
	cfg := oauth2.Config{
		ClientID: p.clientID, ClientSecret: p.clientSecret, Endpoint: provider.Endpoint(),
		RedirectURL: x.RedirectURL, Scopes: []string{oidc.ScopeOpenID, "profile", "email"},
	}
	tok, err := cfg.Exchange(ctx, x.Code, oauth2.SetAuthURLParam("code_verifier", x.PKCEVerifier), oauth2.SetAuthURLParam("scope", "openid profile email"))
	if err != nil {
		var retrieve *oauth2.RetrieveError
		if errors.As(err, &retrieve) && retrieve.Response != nil && retrieve.Response.StatusCode >= 400 && retrieve.Response.StatusCode < 500 {
			return nil, identity.ErrOIDCAuthenticationFailed
		}
		return nil, identity.ErrOIDCProviderUnavailable
	}
	return tok, nil
}

func (p *Provider) verifyIDToken(ctx context.Context, keySet *observedKeySet, algorithms []string, token *oauth2.Token) (*oidc.IDToken, error) {
	raw, ok := token.Extra("id_token").(string)
	if !ok || raw == "" {
		return nil, identity.ErrOIDCAuthenticationFailed
	}
	observer := &verificationObserver{}
	ctx = oidc.ClientContext(ctx, p.client)
	ctx = context.WithValue(ctx, verificationObserverKey{}, observer)
	verifier := oidc.NewVerifier(p.issuer, keySet, &oidc.Config{ClientID: p.clientID, Now: p.clock, SupportedSigningAlgs: algorithms})
	id, err := verifier.Verify(ctx, raw)
	if err != nil {
		return nil, classifyVerificationError(observer)
	}
	return id, nil
}

func (p *Provider) validateClaims(id *oidc.IDToken, nonce string) (identity.OIDCVerifiedIdentity, error) {
	if id.Nonce != nonce || id.Issuer != p.issuer || id.Subject == "" || len(id.Subject) > 255 || id.IssuedAt.After(p.clock().Add(time.Minute)) {
		return identity.OIDCVerifiedIdentity{}, identity.ErrOIDCAuthenticationFailed
	}
	var claims struct {
		Azp      string       `json:"azp"`
		IssuedAt *json.Number `json:"iat"`
	}
	if id.Claims(&claims) != nil || claims.IssuedAt == nil {
		return identity.OIDCVerifiedIdentity{}, identity.ErrOIDCAuthenticationFailed
	}
	if err := validateIssuedAt(claims.IssuedAt, p.clock()); err != nil {
		return identity.OIDCVerifiedIdentity{}, err
	}
	if len(id.Audience) > 1 && claims.Azp != p.clientID || claims.Azp != "" && claims.Azp != p.clientID {
		return identity.OIDCVerifiedIdentity{}, identity.ErrOIDCAuthenticationFailed
	}
	if !validSubject(id.Subject) {
		return identity.OIDCVerifiedIdentity{}, identity.ErrOIDCAuthenticationFailed
	}
	email, emailVerified := verifiedEmailClaims(id.Claims)
	return identity.OIDCVerifiedIdentity{Issuer: id.Issuer, Subject: id.Subject, Email: email, EmailVerified: emailVerified, Profile: profileClaims(id.Claims), Picture: pictureClaim(id.Claims, p.allowHTTP)}, nil
}

// pictureClaim reads the optional picture claim from the verified ID token
// only. A missing, non-string or unusable claim is absent: it never fails
// sign-in and never reaches storage (identity.ValidPictureURL decides).
func pictureClaim(claims func(any) error, allowHTTP bool) string {
	var raw struct {
		Picture any `json:"picture"`
	}
	if claims(&raw) != nil {
		return ""
	}
	text, ok := raw.Picture.(string)
	if !ok || !identity.ValidPictureURL(text, allowHTTP) {
		return ""
	}
	return text
}

// profileClaims reads the optional profile claims from the verified ID token
// only. A missing, non-string or malformed claim is simply absent: it never
// fails sign-in, and the login derivation skips it.
func profileClaims(claims func(any) error) identity.OIDCProfile {
	var raw struct {
		GivenName         any `json:"given_name"`
		FamilyName        any `json:"family_name"`
		Name              any `json:"name"`
		PreferredUsername any `json:"preferred_username"`
	}
	if claims(&raw) != nil {
		return identity.OIDCProfile{}
	}
	return identity.OIDCProfile{
		GivenName: stringClaim(raw.GivenName), FamilyName: stringClaim(raw.FamilyName),
		Name: stringClaim(raw.Name), PreferredUsername: stringClaim(raw.PreferredUsername),
	}
}

func stringClaim(value any) string {
	text, _ := value.(string)
	return text
}

// verifiedEmailClaims accepts an address only when the ID token carries the
// JSON boolean true for email_verified and the address is canonical. A string
// "true" proves nothing (some providers emit it for self-asserted addresses),
// and an unusable address is treated exactly like a missing one.
func verifiedEmailClaims(claims func(any) error) (string, bool) {
	var raw struct {
		Email         string          `json:"email"`
		EmailVerified json.RawMessage `json:"email_verified"`
	}
	if claims(&raw) != nil || len(raw.EmailVerified) == 0 {
		return "", false
	}
	var verified bool
	if json.Unmarshal(raw.EmailVerified, &verified) != nil || !verified {
		return "", false
	}
	canonical, ok := identity.CanonicalEmail(raw.Email)
	if !ok {
		return "", false
	}
	return canonical, true
}

func validateIssuedAt(value *json.Number, now time.Time) error {
	issuedAt, err := value.Float64()
	if err != nil || math.IsNaN(issuedAt) || math.IsInf(issuedAt, 0) || issuedAt < 0 || issuedAt > float64(now.Add(time.Minute).Unix()) {
		return identity.ErrOIDCAuthenticationFailed
	}
	return nil
}

func validSubject(subject string) bool {
	for _, r := range subject {
		if r < 0x21 || r > 0x7e {
			return false
		}
	}
	return true
}

// RedirectPolicy is exposed for focused verification of transport downgrade protection.
func (p *Provider) RedirectPolicy() func(*http.Request, []*http.Request) error {
	return p.client.CheckRedirect
}
