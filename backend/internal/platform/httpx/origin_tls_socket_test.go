package httpx

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"testing"
)

// When the app listener itself serves TLS for the reverse-proxy hop, that socket
// protects only the proxy hop. It must not make a request match an https public
// origin: the public scheme comes only from a trusted proxy's forwarded headers,
// as in plain-HTTP mode.
func TestListenerTLSDoesNotBypassCanonicalOrigin(t *testing.T) {
	const public = "https://tendo.test"
	const trustedProxy = "172.29.247.10/32"
	for _, tc := range []struct {
		name       string
		remote     string
		headers    http.Header
		wantStatus int
	}{
		{
			name:       "untrusted peer on TLS socket with canonical host and origin",
			remote:     "172.17.0.1:5000",
			wantStatus: http.StatusMisdirectedRequest,
		},
		{
			name:       "untrusted peer on TLS socket with forged forwarded https",
			remote:     "172.17.0.1:5000",
			headers:    http.Header{"Forwarded": {"proto=https;host=tendo.test"}, "X-Forwarded-Proto": {"https"}, "X-Forwarded-Host": {"tendo.test"}},
			wantStatus: http.StatusMisdirectedRequest,
		},
		{
			name:       "trusted proxy on TLS socket with forwarded https",
			remote:     "172.29.247.10:5000",
			headers:    http.Header{"Forwarded": {"proto=https;host=tendo.test"}},
			wantStatus: http.StatusNotFound,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			app := NewApp(&testPinger{}, 0, make(chan struct{}), OriginPolicy{PublicURL: public, TrustedProxyCIDRs: []string{trustedProxy}, ListenerTLS: true})
			r := httptest.NewRequest(http.MethodPost, "/api/not-a-route", nil)
			r.Host = "tendo.test"
			r.TLS = &tls.ConnectionState{}
			r.RemoteAddr = tc.remote
			r.Header.Set("Origin", public)
			for key, values := range tc.headers {
				for _, value := range values {
					r.Header.Add(key, value)
				}
			}
			w := httptest.NewRecorder()
			app.ServeHTTP(w, r)
			if w.Code != tc.wantStatus {
				t.Fatalf("status=%d want %d body=%s", w.Code, tc.wantStatus, w.Body.String())
			}
		})
	}
}
