package oidcprovider

import (
	"context"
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
	// photoMaxRedirects is the longest request chain a fetch may hold: the
	// original request plus two redirects. The redirect after that is refused,
	// the same as the OIDC client policy (len(via) >= 3).
	photoMaxRedirects = 3
)

// nonPublicPrefixes lists the special-purpose ranges that netip reports as
// global unicast but that a photo fetch must never reach. The source is the IANA
// IPv4 and IPv6 Special-Purpose Address Registries (globally reachable = False,
// or a deprecated range), plus the IPv4-compatible ::/96 form that netip does
// not unmap. Embedding forms (6to4, Teredo) are listed because an embedded IPv4
// address can name a private host. NAT64 needs no entry: 64:ff9b::/96 and
// 64:ff9b:1::/48 sit outside 2000::/3, so publicDestination already refuses them.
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
	// IPv6: only the global unicast block 2000::/3 is public. Everything outside
	// it (::/8, fc00::/7, fe80::/10, fec0::/10, 4000::/3, 8000::/1 and so on) is
	// refused by the gate in publicDestination; these are the exclusions inside it.
	netip.MustParsePrefix("2001::/23"),     // IETF protocol assignments (RFC 2928): includes Teredo 2001::/32 and benchmarking 2001:2::/48
	netip.MustParsePrefix("2001:db8::/32"), // documentation (RFC 3849)
	netip.MustParsePrefix("2002::/16"),     // 6to4 embedding (RFC 3056)
	netip.MustParsePrefix("3fff::/20"),     // documentation (RFC 9637)
}

// globalUnicastIPv6 is the only IPv6 block allocated for global unicast (IANA).
var globalUnicastIPv6 = netip.MustParsePrefix("2000::/3")

// publicDestination reports whether a photo fetch may dial ip: public unicast only.
func publicDestination(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsValid() || !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLoopback() ||
		ip.IsLinkLocalUnicast() || ip.IsMulticast() || ip.IsUnspecified() {
		return false
	}
	if ip.Is6() && !globalUnicastIPv6.Contains(ip) {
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
// 1 MiB and the whole fetch at five seconds, and follows at most two redirects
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
		return fmt.Errorf("%w: redirect limit", identity.ErrPictureRefused)
	}
	if len(via) > 0 && strings.EqualFold(via[len(via)-1].URL.Scheme, "https") && !strings.EqualFold(req.URL.Scheme, "https") {
		return fmt.Errorf("%w: https downgrade", identity.ErrPictureRefused)
	}
	if !identity.ValidPictureURL(req.URL.String(), f.allowHTTP) {
		return fmt.Errorf("%w: redirect target", identity.ErrPictureRefused)
	}
	return nil
}

// Fetch returns the picture bytes. Any failure is an error; the caller answers 404.
func (f *PhotoFetcher) Fetch(ctx context.Context, picture string) ([]byte, error) {
	if !identity.ValidPictureURL(picture, f.allowHTTP) {
		return nil, fmt.Errorf("%w: URL", identity.ErrPictureRefused)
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
	// A provider non-200 is an unrecorded refusal by decision: the provider
	// declined the picture, which is not a fault of this service (ADR 0031).
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%w: status %d", identity.ErrPictureRefused, resp.StatusCode)
	}
	if resp.ContentLength > photoMaxBytes {
		return nil, fmt.Errorf("%w: too large", identity.ErrPictureRefused)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, photoMaxBytes+1))
	if err != nil {
		return nil, err
	}
	if len(body) > photoMaxBytes {
		return nil, fmt.Errorf("%w: too large", identity.ErrPictureRefused)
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
	lastErr := fmt.Errorf("%w: destination", identity.ErrPictureRefused)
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
