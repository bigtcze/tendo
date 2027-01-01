package oidcprovider

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
)

func TestPublicDestinationRefusesNonPublicAddresses(t *testing.T) {
	refused := []string{
		"127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.1.1",
		"100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "fe80::1", "fc00::1",
		"::ffff:10.0.0.1", "64:ff9b::1.2.3.4", "2002::1",
	}
	for _, s := range refused {
		if publicDestination(netip.MustParseAddr(s)) {
			t.Errorf("%s must be refused", s)
		}
	}
	if !publicDestination(netip.MustParseAddr("93.184.216.34")) {
		t.Error("a public IPv4 address must be allowed")
	}
}

// TestPhotoFetcherRefusesPrivateDestination covers the dial-time check: the
// loopback test server is not the issuer origin, so the fetch must fail.
func TestPhotoFetcherRefusesPrivateDestination(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("\x89PNG\r\n\x1a\n"))
	}))
	defer server.Close()
	fetcher := NewPhotoFetcher("https://issuer.example.com", false)
	_, err := fetcher.Fetch(context.Background(), server.URL+"/a.png")
	if err == nil || !strings.Contains(err.Error(), "destination refused") {
		t.Fatalf("a loopback picture host must fail the dial check, got %v", err)
	}
}

func TestPhotoFetcherRefusesOversizeBody(t *testing.T) {
	big := strings.Repeat("a", photoMaxBytes+1)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(big))
	}))
	defer server.Close()
	// The server is the issuer origin, so the real dial check admits it. Only
	// the test certificate is trusted; the client and its transport are the real ones.
	fetcher := NewPhotoFetcher(server.URL, false)
	roots := x509.NewCertPool()
	roots.AddCert(server.Certificate())
	fetcher.client.Transport.(*http.Transport).TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: roots}
	_, err := fetcher.Fetch(context.Background(), server.URL+"/a.png")
	if err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("an oversize picture must fail with the size cap, got %v", err)
	}
}
