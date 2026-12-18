package main

import (
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/bigtcze/tendo/backend/internal/platform/config"
	"github.com/jackc/pgx/v5/pgxpool"
)

// TestTLSListenerRejectsDirectHTTPSClientOnCanonicalHost drives the production
// handler built with a TLS listener configured. A direct TLS client from
// loopback is not a trusted proxy, so its canonical https Host and Origin must
// not pass the origin check: the non-health route answers 421. The same request
// without TLS configuration reaches the canonical check as plain HTTP.
func TestTLSListenerRejectsDirectHTTPSClientOnCanonicalHost(t *testing.T) {
	pool, err := pgxpool.New(t.Context(), "postgres://tendo@127.0.0.1:1/tendo?connect_timeout=1")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	base := config.Config{
		PublicURL:        "https://tendo.test",
		SetupToken:       strings.Repeat("A", 43) + "=",
		OIDCIssuer:       "http://127.0.0.1:1",
		OIDCClientID:     "client",
		OIDCClientSecret: "secret",
		OIDCDisplayName:  "Contract IdP",
	}
	request := func() *http.Request {
		r := httptest.NewRequest(http.MethodPost, "/api/not-a-route", nil)
		r.Host = "tendo.test"
		r.RemoteAddr = "127.0.0.1:5000"
		r.Header.Set("Origin", "https://tendo.test")
		return r
	}

	tlsCfg := base
	tlsCfg.TLSConfig = &tls.Config{MinVersion: tls.VersionTLS12}
	app, err := productionApp(tlsCfg, pool, fakeSPA, make(chan struct{}))
	if err != nil {
		t.Fatal(err)
	}
	r := request()
	r.TLS = &tls.ConnectionState{}
	w := httptest.NewRecorder()
	app.ServeHTTP(w, r)
	if w.Code != http.StatusMisdirectedRequest {
		t.Fatalf("TLS listener: status=%d want 421 body=%s", w.Code, w.Body.String())
	}

	// Without a TLS listener the socket is plain HTTP, which cannot match the
	// https public origin, so the same request is 421 as before this change.
	plain, err := productionApp(base, pool, fakeSPA, make(chan struct{}))
	if err != nil {
		t.Fatal(err)
	}
	w = httptest.NewRecorder()
	plain.ServeHTTP(w, request())
	if w.Code != http.StatusMisdirectedRequest {
		t.Fatalf("plain HTTP: status=%d want 421 body=%s", w.Code, w.Body.String())
	}

	// Positive control: with a matching plain-HTTP public origin the same
	// canonical request passes the origin check and reaches the router's 404.
	httpCfg := base
	httpCfg.PublicURL = "http://tendo.test"
	control, err := productionApp(httpCfg, pool, fakeSPA, make(chan struct{}))
	if err != nil {
		t.Fatal(err)
	}
	r = request()
	r.Header.Set("Origin", "http://tendo.test")
	w = httptest.NewRecorder()
	control.ServeHTTP(w, r)
	if w.Code != http.StatusNotFound {
		t.Fatalf("http control: status=%d want 404 body=%s", w.Code, w.Body.String())
	}
}
