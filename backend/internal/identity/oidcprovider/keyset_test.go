package oidcprovider

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	jose "github.com/go-jose/go-jose/v4"
)

const keySetTestIssuer = "https://issuer.test"

// jwksFixture serves a JWKS document that a test can replace between fetches.
type jwksFixture struct {
	mu   sync.Mutex
	body []byte
}

func newJWKSFixture(t *testing.T) (*jwksFixture, string) {
	t.Helper()
	f := &jwksFixture{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(f.body)
	}))
	t.Cleanup(srv.Close)
	return f, srv.URL
}

func (f *jwksFixture) publish(t *testing.T, keys ...jose.JSONWebKey) {
	t.Helper()
	body, err := json.Marshal(jose.JSONWebKeySet{Keys: keys})
	if err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.body = body
}

func publicJWK(key crypto.Signer, kid string, alg jose.SignatureAlgorithm) jose.JSONWebKey {
	return jose.JSONWebKey{Key: key.Public(), KeyID: kid, Algorithm: string(alg), Use: "sig"}
}

// signIDToken signs a minimal ID token. An empty kid omits the kid header.
func signIDToken(t *testing.T, alg jose.SignatureAlgorithm, key crypto.Signer, kid string) string {
	t.Helper()
	var signingKey any = key
	if kid != "" {
		signingKey = jose.JSONWebKey{Key: key, KeyID: kid}
	}
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: alg, Key: signingKey}, nil)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	payload, err := json.Marshal(map[string]any{
		"iss": keySetTestIssuer, "aud": "client", "sub": "subject-1",
		"iat": now.Unix(), "exp": now.Add(5 * time.Minute).Unix(),
	})
	if err != nil {
		t.Fatal(err)
	}
	signed, err := signer.Sign(payload)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := signed.CompactSerialize()
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

// verifyWithKeySet runs the same go-oidc verifier that Provider.verifyIDToken uses.
func verifyWithKeySet(keySet oidc.KeySet, alg jose.SignatureAlgorithm, raw string) error {
	verifier := oidc.NewVerifier(keySetTestIssuer, keySet, &oidc.Config{ClientID: "client", SupportedSigningAlgs: []string{string(alg)}})
	_, err := verifier.Verify(context.Background(), raw)
	return err
}

func rsaKey(t *testing.T, bits int) *rsa.PrivateKey {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, bits)
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func TestKeySetRejectsUndersizedRSAAndAcceptsCompliantKeys(t *testing.T) {
	weak := rsaKey(t, 1024)
	compliant := rsaKey(t, 2048)
	ecKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	_, edKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name     string
		alg      jose.SignatureAlgorithm
		key      crypto.Signer
		accepted bool
	}{
		{name: "RS256 1024-bit rejected", alg: jose.RS256, key: weak},
		{name: "PS256 1024-bit rejected", alg: jose.PS256, key: weak},
		{name: "RS256 2048-bit accepted", alg: jose.RS256, key: compliant, accepted: true},
		{name: "PS256 2048-bit accepted", alg: jose.PS256, key: compliant, accepted: true},
		{name: "ES256 P-256 accepted", alg: jose.ES256, key: ecKey, accepted: true},
		{name: "EdDSA accepted", alg: jose.EdDSA, key: edKey, accepted: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fixture, url := newJWKSFixture(t)
			fixture.publish(t, publicJWK(tc.key, "k", tc.alg))
			keySet := newKeySet(&http.Client{Timeout: 5 * time.Second}, url)
			err := verifyWithKeySet(keySet, tc.alg, signIDToken(t, tc.alg, tc.key, "k"))
			if (err == nil) != tc.accepted {
				t.Fatalf("accepted=%v, want %v (err=%v)", err == nil, tc.accepted, err)
			}
		})
	}
}

// TestKeyRotationCannotReintroduceUndersizedRSAKey verifies a compliant key first
// so it is cached, then publishes a weak key through each path go-oidc uses to
// refresh: a new kid, no kid, or the cached kid with weak material.
func TestKeyRotationCannotReintroduceUndersizedRSAKey(t *testing.T) {
	good := rsaKey(t, 2048)
	weak := rsaKey(t, 1024)
	cases := []struct {
		name      string
		rotated   []jose.JSONWebKey
		tokenKID  string
		goodKeeps bool // whether the cached compliant key still verifies after rotation
	}{
		{name: "new kid", rotated: []jose.JSONWebKey{publicJWK(good, "good", jose.RS256), publicJWK(weak, "weak", jose.RS256)}, tokenKID: "weak", goodKeeps: true},
		{name: "no kid", rotated: []jose.JSONWebKey{publicJWK(good, "good", jose.RS256), publicJWK(weak, "", jose.RS256)}, tokenKID: "", goodKeeps: true},
		{name: "cached kid with weak material", rotated: []jose.JSONWebKey{publicJWK(weak, "good", jose.RS256)}, tokenKID: "good"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fixture, url := newJWKSFixture(t)
			fixture.publish(t, publicJWK(good, "good", jose.RS256))
			keySet := newKeySet(&http.Client{Timeout: 5 * time.Second}, url)
			if err := verifyWithKeySet(keySet, jose.RS256, signIDToken(t, jose.RS256, good, "good")); err != nil {
				t.Fatalf("compliant key not accepted before rotation: %v", err)
			}
			fixture.publish(t, tc.rotated...)
			if err := verifyWithKeySet(keySet, jose.RS256, signIDToken(t, jose.RS256, weak, tc.tokenKID)); err == nil {
				t.Fatal("token signed with 1024-bit RSA key accepted after rotation")
			}
			if tc.goodKeeps {
				if err := verifyWithKeySet(keySet, jose.RS256, signIDToken(t, jose.RS256, good, "good")); err != nil {
					t.Fatalf("compliant key rejected after rotation: %v", err)
				}
			}
		})
	}
}
