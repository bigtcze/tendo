package oidcprovider

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPhotoFetcherRefusesOversizeBody(t *testing.T) {
	big := strings.Repeat("a", photoMaxBytes+1)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(big))
	}))
	defer server.Close()
	// The server is the issuer origin, so the real dial check admits it. Only
	// only the test certificate is added to the trusted roots; the client itself is the real one.
	fetcher := NewPhotoFetcher(server.URL, false)
	roots := x509.NewCertPool()
	roots.AddCert(server.Certificate())
	fetcher.client.Transport.(*http.Transport).TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: roots}
	_, err := fetcher.Fetch(context.Background(), server.URL+"/a.png")
	if err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("an oversize picture must fail with the size cap, got %v", err)
	}
}
