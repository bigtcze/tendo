package oidcprovider

import (
	"bytes"
	"context"
	"crypto/rsa"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"

	"github.com/coreos/go-oidc/v3/oidc"
	jose "github.com/go-jose/go-jose/v4"
)

// minimumRSAModulusBits is the smallest RSA modulus accepted for ID-token
// signatures. NIST SP 800-131A Rev. 2 requires at least 2048 bits for RSA
// signatures; 1024 bits is only tolerated as legacy verification.
const minimumRSAModulusBits = 2048

// newKeySet returns the key set that verifies ID-token signatures from jwksURL.
//
// go-oidc's RemoteKeySet caches the keys it fetches and refetches them when a
// token names an unknown key or fails verification. Every fetch uses the HTTP
// client the set was built with, so filtering JWKS responses in that client
// covers the initial fetch, rotation and refresh alike. An undersized RSA key
// is therefore never cached, and no token signed with one can verify.
//
// The context carries only the client. Request-scoped values must not reach
// the long-lived key set.
func newKeySet(client *http.Client, jwksURL string) *observedKeySet {
	keyClient := *client
	keyClient.Transport = minimumRSAKeySizeTransport{base: baseTransport(client)}
	ctx := oidc.ClientContext(context.Background(), &keyClient)
	return &observedKeySet{remote: oidc.NewRemoteKeySet(ctx, jwksURL)}
}

func baseTransport(client *http.Client) http.RoundTripper {
	if client.Transport != nil {
		return client.Transport
	}
	return http.DefaultTransport
}

// minimumRSAKeySizeTransport drops RSA keys below minimumRSAModulusBits from
// successful JWKS responses. Other responses pass through unchanged, so
// go-oidc keeps its own handling of errors and unknown key types.
type minimumRSAKeySizeTransport struct {
	base http.RoundTripper
}

func (t minimumRSAKeySizeTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	resp, err := t.base.RoundTrip(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		return resp, err
	}
	body, err := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if err != nil {
		return nil, fmt.Errorf("reading JWKS: %w", err)
	}
	body, err = withoutUndersizedRSAKeys(body)
	if err != nil {
		return nil, err
	}
	resp.Body = io.NopCloser(bytes.NewReader(body))
	resp.ContentLength = int64(len(body))
	resp.Header.Set("Content-Length", strconv.Itoa(len(body)))
	return resp, nil
}

// withoutUndersizedRSAKeys removes undersized RSA keys from a JWKS document.
// It parses the document as go-oidc does (encoding/json for the key array, then
// go-jose for each key), so the keys it keeps are the ones go-oidc would use.
// Entries that do not parse are kept unchanged for go-oidc to skip or reject.
// A body that is not a JWKS document is returned unchanged, so go-oidc reports
// its own decode error.
func withoutUndersizedRSAKeys(body []byte) ([]byte, error) {
	var doc struct {
		Keys []json.RawMessage `json:"keys"`
	}
	if json.Unmarshal(body, &doc) != nil {
		return body, nil
	}
	kept := make([]json.RawMessage, 0, len(doc.Keys))
	for _, entry := range doc.Keys {
		var jwk jose.JSONWebKey
		if json.Unmarshal(entry, &jwk) == nil && undersizedRSA(jwk.Key) {
			continue
		}
		kept = append(kept, entry)
	}
	if len(kept) == len(doc.Keys) {
		return body, nil
	}
	filtered, err := json.Marshal(struct {
		Keys []json.RawMessage `json:"keys"`
	}{Keys: kept})
	if err != nil {
		return nil, fmt.Errorf("encoding filtered JWKS: %w", err)
	}
	return filtered, nil
}

func undersizedRSA(key any) bool {
	switch k := key.(type) {
	case *rsa.PublicKey:
		return k.N.BitLen() < minimumRSAModulusBits
	case *rsa.PrivateKey:
		return k.N.BitLen() < minimumRSAModulusBits
	}
	return false
}
