package oidcprovider

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"

	"github.com/bigtcze/tendo/backend/internal/identity"
)

const (
	photoFetchTimeout = 5 * time.Second
	photoMaxBytes     = 1 << 20
	photoMaxRedirects = 3
)

// nonPublicPrefixes lists the special-purpose ranges that netip reports as
// global unicast but that a photo fetch must never reach. The source is the IANA
// IPv4 and IPv6 Special-Purpose Address Registries (globally reachable = False,
// or a deprecated range), plus the IPv4-compatible ::/96 form that netip does
// not unmap. Embedding forms (NAT64, 6to4, Teredo) are listed because an
// embedded IPv4 address can name a private host.
var nonPublicPrefixes = []netip.Prefix{
	// IPv4
	netip.MustParsePrefix("0.0.0.0/8"),       // "this network" (RFC 791, 1122)
	netip.MustParsePrefix("100.64.0.0/10"),   // shared address space (RFC 6598)
	netip.MustParsePrefix("192.0.0.0/24"),    // IETF protocol assignments (RFC 6890)
	netip.MustParsePrefix("192.0.2.0/24"),    // documentation TEST-NET-1 (RFC 5737)
	netip.MustParsePrefix("192.88.99.0/24"),  // deprecated 6to4 relay anycast (RFC 7526)
	netip.MustParsePrefix("198.18.0.0/15"),   // benchmarking (RFC 2544)
	netip.MustParsePrefix("198.51.100.0/24"), // documentation TEST-NET-2 (RFC 5737)
	netip.MustParsePrefix("203.0.113.0/24"),  // documentation TEST-NET-3 (RFC 5737)
	netip.MustParsePrefix("240.0.0.0/4"),     // reserved (RFC 1112)
	// IPv6
	netip.MustParsePrefix("::/8"),           // reserved, includes IPv4-compatible ::/96
	netip.MustParsePrefix("64:ff9b::/96"),   // NAT64 well-known prefix (RFC 6052)
	netip.MustParsePrefix("64:ff9b:1::/48"), // local-use NAT64 (RFC 8215)
	netip.MustParsePrefix("100::/64"),       // discard-only (RFC 6666)
	netip.MustParsePrefix("100:0:0:1::/64"), // dummy prefix (RFC 9780)
	netip.MustParsePrefix("2001::/23"),      // IETF protocol assignments (RFC 2928): includes Teredo 2001::/32 and benchmarking 2001:2::/48
	netip.MustParsePrefix("2001:db8::/32"),  // documentation (RFC 3849)
	netip.MustParsePrefix("2002::/16"),      // 6to4 embedding (RFC 3056)
	netip.MustParsePrefix("3fff::/20"),      // documentation (RFC 9637)
	netip.MustParsePrefix("5f00::/16"),      // SRv6 SIDs (RFC 9602)
	netip.MustParsePrefix("400::/6"),        // reserved by IETF (RFC 3513), unallocated
}

// publicDestination reports whether a photo fetch may dial ip: public unicast only.
func publicDestination(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsValid() || !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLoopback() ||
		ip.IsLinkLocalUnicast() || ip.IsMulticast() || ip.IsUnspecified() {
		return false
	}
	for _, prefix := range nonPublicPrefixes {
		if prefix.Contains(ip) {
			return false
		}
	}
	return true
}

// PhotoFetcher fetches an SSO profile picture on demand (ADR 0031). It sends no
// cookies or credentials, never uses an environment proxy, caps the response at
// 1 MiB and the whole fetch at five seconds, and follows at most three redirects
// without an HTTPS-to-HTTP downgrade. It dials only public unicast addresses,
// checked on the resolved IP at dial time, except the configured issuer origin,
// which may be any address.
type PhotoFetcher struct {
	client     *http.Client
	allowHTTP  bool
	issuerAddr string
}

// NewPhotoFetcher builds a fetcher for one installation. The issuer origin is
// the only destination exempt from the public-address rule.
func NewPhotoFetcher(issuer string, allowHTTP bool) *PhotoFetcher {
	f := &PhotoFetcher{allowHTTP: allowHTTP}
	if u, err := url.Parse(issuer); err == nil && u.Hostname() != "" {
		port := u.Port()
		if port == "" {
			port = "443"
			if u.Scheme == "http" {
				port = "80"
			}
		}
		f.issuerAddr = net.JoinHostPort(strings.ToLower(u.Hostname()), port)
	}
	f.client = &http.Client{
		Timeout:       photoFetchTimeout,
		CheckRedirect: f.checkRedirect,
		Transport: &http.Transport{
			Proxy:                 nil,
			DialContext:           f.dial,
			ForceAttemptHTTP2:     true,
			TLSHandshakeTimeout:   photoFetchTimeout,
			ResponseHeaderTimeout: photoFetchTimeout,
			DisableKeepAlives:     true,
		},
	}
	return f
}

func (f *PhotoFetcher) checkRedirect(req *http.Request, via []*http.Request) error {
	if len(via) >= photoMaxRedirects {
		return errors.New("picture redirect limit exceeded")
	}
	if len(via) > 0 && strings.EqualFold(via[len(via)-1].URL.Scheme, "https") && !strings.EqualFold(req.URL.Scheme, "https") {
		return errors.New("picture HTTPS downgrade refused")
	}
	if !identity.ValidPictureURL(req.URL.String(), f.allowHTTP) {
		return errors.New("picture redirect target refused")
	}
	return nil
}

// Fetch returns the picture bytes. Any failure is an error; the caller answers 404.
func (f *PhotoFetcher) Fetch(ctx context.Context, picture string) ([]byte, error) {
	if !identity.ValidPictureURL(picture, f.allowHTTP) {
		return nil, errors.New("picture URL refused")
	}
	ctx, cancel := context.WithTimeout(ctx, photoFetchTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, picture, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "image/png,image/jpeg,image/gif,image/webp;q=0.9")
	resp, err := f.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("picture status %d", resp.StatusCode)
	}
	if resp.ContentLength > photoMaxBytes {
		return nil, errors.New("picture too large")
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, photoMaxBytes+1))
	if err != nil {
		return nil, err
	}
	if len(body) > photoMaxBytes {
		return nil, errors.New("picture too large")
	}
	return body, nil
}

// dial resolves the host, keeps only allowed addresses and dials them in turn.
// The check runs on the IP that is actually dialed, so a DNS answer cannot
// smuggle in a private address.
func (f *PhotoFetcher) dial(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	issuer := strings.EqualFold(addr, f.issuerAddr)
	candidates, err := resolveCandidates(ctx, host)
	if err != nil {
		return nil, err
	}
	dialer := &net.Dialer{Timeout: photoFetchTimeout}
	lastErr := errors.New("picture destination refused")
	for _, ip := range candidates {
		if !issuer && !publicDestination(ip) {
			continue
		}
		conn, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(ip.Unmap().String(), port))
		if dialErr == nil {
			return conn, nil
		}
		lastErr = dialErr
	}
	return nil, lastErr
}

func resolveCandidates(ctx context.Context, host string) ([]netip.Addr, error) {
	if ip, err := netip.ParseAddr(host); err == nil {
		return []netip.Addr{ip}, nil
	}
	return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
}
