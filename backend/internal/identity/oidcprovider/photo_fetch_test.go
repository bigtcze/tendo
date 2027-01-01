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

// pngBody is a PNG signature prefix. The fetcher does not sniff the body.
const pngBody = "\x89PNG\r\n\x1a\n"

// newTLSPictureServer starts a TLS server on loopback, the only address a test
// can reach locally. Whether the fetcher dials it depends on the issuer.
func newTLSPictureServer(t *testing.T, handler http.HandlerFunc) *httptest.Server {
	t.Helper()
	server := httptest.NewUnstartedServer(handler)
	server.TLS = &tls.Config{MinVersion: tls.VersionTLS12}
	server.StartTLS()
	t.Cleanup(server.Close)
	return server
}

// TestPhotoFetchDialAndRedirectRules drives the real fetcher client, including
// its dial-time address check, with no client swap. Every case is a refusal
// or an issuer-exempt success, so none waits on a timeout.
func TestPhotoFetchDialAndRedirectRules(t *testing.T) {
	picture := newTLSPictureServer(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(pngBody))
	})
	// A TLS origin that redirects to a loopback target the dial check must refuse.
	private := newTLSPictureServer(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(pngBody))
	})
	redirect := newTLSPictureServer(t, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, private.URL+"/b.png", http.StatusFound)
	})
	// A plain HTTP origin, used to show the downgrade target is refused.
	downgrade := newTLSPictureServer(t, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://127.0.0.1:1/b.png", http.StatusFound)
	})

	cases := []struct {
		name    string
		issuer  string
		allow   bool
		picture string
		wantErr string // substring of the refusal; "" means the picture is returned
	}{
		{
			name:    "loopback host that is not the issuer is refused at dial time",
			issuer:  "https://issuer.example.com",
			picture: picture.URL + "/a.png",
			wantErr: "destination refused",
		},
		{
			name:    "the configured issuer origin is dialed although loopback",
			issuer:  picture.URL,
			picture: picture.URL + "/a.png",
		},
		{
			name:    "a redirect to a non-public address is refused at dial time",
			issuer:  redirect.URL,
			picture: redirect.URL + "/a.png",
			wantErr: "destination refused",
		},
		{
			name:    "an https to http downgrade redirect is refused",
			issuer:  downgrade.URL,
			allow:   true,
			picture: downgrade.URL + "/a.png",
			wantErr: "downgrade",
		},
		{
			name:    "an http picture is refused unless HTTP is allowed",
			issuer:  "https://issuer.example.com",
			picture: "http://127.0.0.1:1/a.png",
			wantErr: "picture URL refused",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fetcher := NewPhotoFetcher(tc.issuer, tc.allow)
			// Trust only the test server certificate; verification stays on.
			roots := x509.NewCertPool()
			roots.AddCert(picture.Certificate())
			roots.AddCert(redirect.Certificate())
			roots.AddCert(private.Certificate())
			roots.AddCert(downgrade.Certificate())
			fetcher.client.Transport.(*http.Transport).TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: roots}
			body, err := fetcher.Fetch(context.Background(), tc.picture)
			if tc.wantErr == "" {
				if err != nil || string(body) != pngBody {
					t.Fatalf("body=%q err=%v, want the picture", body, err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("err=%v, want refusal containing %q", err, tc.wantErr)
			}
		})
	}
}

// TestPhotoFetchCheckRedirect covers the redirect policy function directly: the
// redirect limit, the HTTPS-to-HTTP downgrade, and a refused target scheme.
func TestPhotoFetchCheckRedirect(t *testing.T) {
	fetcher := NewPhotoFetcher("https://issuer.example.com", true)
	mustReq := func(raw string) *http.Request {
		t.Helper()
		req, err := http.NewRequest(http.MethodGet, raw, nil)
		if err != nil {
			t.Fatal(err)
		}
		return req
	}
	httpsVia := []*http.Request{mustReq("https://cdn.example.com/a.png")}
	threeVia := []*http.Request{httpsVia[0], httpsVia[0], httpsVia[0]}
	cases := []struct {
		name    string
		via     []*http.Request
		target  string
		wantErr string
	}{
		{name: "redirect limit reached", via: threeVia, target: "https://cdn.example.com/b.png", wantErr: "redirect limit"},
		{name: "https to http downgrade", via: httpsVia, target: "http://cdn.example.com/b.png", wantErr: "downgrade"},
		{name: "https redirect target is allowed", via: httpsVia, target: "https://cdn.example.com/b.png"},
		// An http hop is not a downgrade, so the scheme check is what refuses ftp.
		{name: "refused scheme target", via: []*http.Request{mustReq("http://cdn.example.com/a.png")}, target: "ftp://cdn.example.com/b.png", wantErr: "target refused"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := fetcher.checkRedirect(mustReq(tc.target), tc.via)
			if tc.wantErr == "" {
				if err != nil {
					t.Fatalf("err=%v, want nil", err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("err=%v, want %q", err, tc.wantErr)
			}
		})
	}
}

// TestPublicDestinationClassification checks the special-purpose ranges at
// their first and last addresses and just outside them, so a prefix off-by-one fails.
func TestPublicDestinationClassification(t *testing.T) {
	refused := []string{
		"100.64.0.0", "100.127.255.255", // CGNAT 100.64.0.0/10
		"198.18.0.0", "198.19.255.255", // benchmarking 198.18.0.0/15
		"240.0.0.0", "255.255.255.254", // reserved 240.0.0.0/4
		"192.0.2.1", "198.51.100.1", "203.0.113.1", // documentation /24 ranges
		"2001:db8::1",     // IPv6 documentation 2001:db8::/32
		"239.255.255.255", // IPv4 multicast 224.0.0.0/4
	}
	for _, s := range refused {
		if publicDestination(netip.MustParseAddr(s)) {
			t.Errorf("%s must be refused", s)
		}
	}
	allowed := []string{"100.63.255.255", "100.128.0.0", "198.17.255.255", "198.20.0.0", "93.184.216.34"}
	for _, s := range allowed {
		if !publicDestination(netip.MustParseAddr(s)) {
			t.Errorf("%s must be allowed", s)
		}
	}
}
