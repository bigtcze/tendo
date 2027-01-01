package oidcprovider

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strconv"
	"strings"
	"testing"

	"github.com/bigtcze/tendo/backend/internal/identity"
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
	// A picture host that answers with a non-200 status.
	missing := newTLSPictureServer(t, func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "gone", http.StatusNotFound)
	})
	// A picture that declares a length over the cap; the fetch refuses it from
	// the header, before any body is read.
	declared := newTLSPictureServer(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(photoMaxBytes+1))
	})

	cases := []struct {
		name    string
		issuer  string
		allow   bool
		picture string
		wantErr string // substring of the refusal; "" means the picture is returned
		// transport marks a real network or lookup fault, which is not a refusal.
		transport bool
	}{
		{
			name:    "loopback host that is not the issuer is refused at dial time",
			issuer:  "https://issuer.example.com",
			picture: picture.URL + "/a.png",
			wantErr: "picture refused: destination",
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
			wantErr: "picture refused: destination",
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
			wantErr: "picture refused: URL",
		},
		{
			name:    "a non-200 picture status is refused",
			issuer:  missing.URL,
			picture: missing.URL + "/a.png",
			wantErr: "picture refused: status 404",
		},
		{
			name:    "a declared length over the cap is refused before the body",
			issuer:  declared.URL,
			picture: declared.URL + "/a.png",
			wantErr: "picture refused: too large",
		},
		{
			// .invalid is reserved and never resolves, so this is a real lookup failure.
			name:      "an unresolvable picture host is refused",
			issuer:    "https://issuer.example.com",
			picture:   "https://photo-host.invalid/a.png",
			wantErr:   "photo-host.invalid",
			transport: true,
		},
		{
			name:    "a malformed picture URL is refused before any dial",
			issuer:  "https://issuer.example.com",
			picture: "https://[::1/a.png",
			wantErr: "picture refused: URL",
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
			roots.AddCert(missing.Certificate())
			roots.AddCert(declared.Certificate())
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
			// A policy refusal is the sentinel; a transport fault must not be, or it is not recorded as one.
			if isRefusal := errors.Is(err, identity.ErrPictureRefused); isRefusal == tc.transport {
				t.Fatalf("errors.Is(err, ErrPictureRefused)=%v for transport=%v, err=%v", isRefusal, tc.transport, err)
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
	// via holds the requests already in the chain: the original plus each redirect.
	// The first redirect has one request in via, the second has two; the third has three.
	oneVia := httpsVia
	twoVia := []*http.Request{httpsVia[0], httpsVia[0]}
	threeVia := []*http.Request{httpsVia[0], httpsVia[0], httpsVia[0]}
	cases := []struct {
		name    string
		via     []*http.Request
		target  string
		wantErr string
	}{
		{name: "first redirect is allowed", via: oneVia, target: "https://cdn.example.com/b.png"},
		{name: "second redirect is allowed", via: twoVia, target: "https://cdn.example.com/b.png"},
		{name: "third redirect is refused", via: threeVia, target: "https://cdn.example.com/b.png", wantErr: "redirect limit"},
		{name: "https to http downgrade", via: httpsVia, target: "http://cdn.example.com/b.png", wantErr: "downgrade"},
		{name: "https redirect target is allowed", via: httpsVia, target: "https://cdn.example.com/b.png"},
		// An http hop is not a downgrade, so the scheme check is what refuses ftp.
		{name: "refused scheme target", via: []*http.Request{mustReq("http://cdn.example.com/a.png")}, target: "ftp://cdn.example.com/b.png", wantErr: "picture refused: redirect target"},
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
	cases := []struct {
		name string
		addr string
		want bool // true means the address may be dialed
	}{
		// IPv4 special-purpose ranges (IANA IPv4 registry).
		{"this network 0.0.0.0/8 first", "0.0.0.1", false},
		{"this network 0.0.0.0/8 last", "0.255.255.255", false},
		{"shared 100.64.0.0/10 first", "100.64.0.0", false},
		{"shared 100.64.0.0/10 last", "100.127.255.255", false},
		{"shared just below", "100.63.255.255", true},
		{"shared just above", "100.128.0.0", true},
		{"IETF assignments 192.0.0.0/24", "192.0.0.8", false},
		{"TEST-NET-1 192.0.2.0/24", "192.0.2.1", false},
		{"deprecated 6to4 relay 192.88.99.0/24", "192.88.99.2", false},
		{"benchmarking 198.18.0.0/15 first", "198.18.0.0", false},
		{"benchmarking 198.18.0.0/15 last", "198.19.255.255", false},
		{"benchmarking just below", "198.17.255.255", true},
		{"benchmarking just above", "198.20.0.0", true},
		{"TEST-NET-2 198.51.100.0/24", "198.51.100.1", false},
		{"TEST-NET-3 203.0.113.0/24", "203.0.113.1", false},
		{"reserved 240.0.0.0/4 first", "240.0.0.0", false},
		{"reserved 240.0.0.0/4 last", "255.255.255.254", false},
		{"limited broadcast", "255.255.255.255", false},
		{"multicast 224.0.0.0/4", "239.255.255.255", false},
		{"ordinary public IPv4", "93.184.216.34", true},

		// IPv6 special-purpose ranges (IANA IPv6 registry), including the
		// embedding forms: IPv4-compatible, NAT64, 6to4, Teredo.
		{"reserved ::/8 IPv4-compatible form", "::1.2.3.4", false},
		{"reserved ::/8 low address", "::2", false},
		{"IPv4-mapped public is checked as IPv4", "::ffff:93.184.216.34", true},
		{"IPv4-mapped private is checked as IPv4", "::ffff:10.0.0.1", false},
		{"NAT64 well-known 64:ff9b::/96", "64:ff9b::1.2.3.4", false},
		{"local-use NAT64 64:ff9b:1::/48", "64:ff9b:1::1", false},
		{"discard-only 100::/64", "100::1", false},
		{"dummy prefix 100:0:0:1::/64", "100:0:0:1::1", false},
		{"IETF assignments 2001::/23", "2001::1", false},
		{"Teredo 2001::/32", "2001:0:4136:e378:8000:63bf:3fff:fdd2", false},
		{"benchmarking 2001:2::/48", "2001:2::1", false},
		{"documentation 2001:db8::/32", "2001:db8::1", false},
		{"RFC 9637 documentation 3fff::/20 first", "3fff::1", false},
		{"RFC 9637 documentation 3fff::/20 last", "3fff:fff:ffff::1", false},
		{"just above 3fff::/20", "3fff:1000::1", true},
		{"6to4 2002::/16 embedding", "2002:5db8:d822::1", false},
		{"SRv6 SIDs 5f00::/16", "5f00::1", false},
		{"outside 2000::/3 reserved 400::/6", "400::1", false},
		{"outside 2000::/3 site-local fec0::/10", "fec0::1", false},
		{"outside 2000::/3 unallocated 4000::/3", "4000::1", false},
		{"outside 2000::/3 unallocated 8000::/1", "8000::1", false},
		{"outside 2000::/3 unallocated 1000::/4", "1000::1", false},
		{"outside 2000::/3 unallocated 200::/7", "200::1", false},
		{"outside 2000::/3 unallocated feff::/16", "feff::1", false},
		{"outside 2000::/3 discard-only 100::/64 inside its block", "100::1", false},
		{"outside 2000::/3 SRv6 5f00::/16", "5f00::1", false},
		{"just below 2000::/3", "1fff:ffff::1", false},
		{"global unicast control 2400:cb00::1", "2400:cb00::1", true},
		{"global unicast control 2620:4f:8000::1", "2620:4f:8000::1", true},
		{"global unicast control 2001:4860:4860::8888", "2001:4860:4860::8888", true},

		// Refusals kept from the original table.
		{"loopback", "127.0.0.1", false},
		{"RFC 1918 10/8", "10.1.2.3", false},
		{"RFC 1918 172.16/12", "172.16.0.1", false},
		{"RFC 1918 192.168/16", "192.168.1.1", false},
		{"IPv4 multicast 224.0.0.1", "224.0.0.1", false},
		{"IPv4 unspecified 0.0.0.0", "0.0.0.0", false},
		{"IPv6 unspecified ::", "::", false},
		{"IPv6 loopback ::1", "::1", false},
		{"IPv6 multicast ff02::1", "ff02::1", false},
		{"IPv4-mapped private is checked as IPv4 (172.16)", "::ffff:172.16.0.1", false},
		{"6to4 2002::/16 bare", "2002::1", false},
		{"public IPv4 93.184.216.34", "93.184.216.34", true},
		{"link local", "169.254.1.1", false},
		{"unique local fc00::/7", "fc00::1", false},
		{"link-local fe80::/10", "fe80::1", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := publicDestination(netip.MustParseAddr(tc.addr)); got != tc.want {
				t.Fatalf("publicDestination(%s)=%v, want %v", tc.addr, got, tc.want)
			}
		})
	}
}
