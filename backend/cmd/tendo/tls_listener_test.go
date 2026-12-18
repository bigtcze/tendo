package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"io"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/config"
)

// TestTLSListenerServesOnlyVerifiedHTTPS drives a real TLS listener built from
// the configured pair. A client verifying against the test CA gets TLS 1.2+,
// a TLS 1.1-capped client is refused, and plain HTTP never reaches the handler.
func TestTLSListenerServesOnlyVerifiedHTTPS(t *testing.T) {
	certPEM, keyPEM := newListenerTestCert(t)
	dir := t.TempDir()
	certFile := filepath.Join(dir, "cert.pem")
	keyFile := filepath.Join(dir, "key.pem")
	if err := os.WriteFile(certFile, certPEM, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyFile, keyPEM, 0o600); err != nil {
		t.Fatal(err)
	}
	tlsCfg, err := config.LoadFrom(func(k string) (string, bool) {
		switch k {
		case "DATABASE_URL":
			return "postgres://u:p@localhost:5432/tendo?sslmode=verify-full", true
		case "TENDO_PUBLIC_URL":
			return "https://tendo.test", true
		case "TENDO_TLS_CERT_FILE":
			return certFile, true
		case "TENDO_TLS_KEY_FILE":
			return keyFile, true
		}
		return "", false
	})
	if err != nil {
		t.Fatal(err)
	}
	handled := make(chan struct{}, 4)
	server := newRuntimeServer("127.0.0.1:0", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handled <- struct{}{}
		_, _ = io.WriteString(w, "ok")
	}), time.Second)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = server.Serve(serveListener(listener, tlsCfg.TLSConfig)) }()
	t.Cleanup(func() { _ = server.Close() })
	base := "https://" + listener.Addr().String() + "/"

	roots := x509.NewCertPool()
	leaf := tlsCfg.TLSConfig.Certificates[0].Leaf
	roots.AddCert(leaf)
	verified := &http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{
		MinVersion: tls.VersionTLS12, RootCAs: roots, ServerName: "tendo.test",
	}}}
	response, err := verified.Get(base)
	if err != nil {
		t.Fatalf("verifying client: %v", err)
	}
	_ = response.Body.Close()
	if response.TLS == nil || response.TLS.Version < tls.VersionTLS12 {
		t.Fatalf("negotiated TLS=%+v want >= 1.2", response.TLS)
	}
	select {
	case <-handled:
	case <-time.After(time.Second):
		t.Fatal("handler not reached over verified HTTPS")
	}

	// MinVersion must be set explicitly: a client left at the TLS 1.2 default
	// with MaxVersion 1.1 fails locally and never sends a ClientHello.
	legacy := &http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{ //nolint:gosec // G402: deliberately capped below TLS 1.2 to prove the server refuses it
		MinVersion: tls.VersionTLS10, MaxVersion: tls.VersionTLS11, RootCAs: roots, ServerName: "tendo.test",
	}}}
	legacyResponse, err := legacy.Get(base)
	if err == nil {
		_ = legacyResponse.Body.Close()
		t.Fatal("TLS 1.1 client was served")
	}
	// Only a server protocol-version alert proves the refusal; a client-local
	// failure is also an error and must not pass.
	if !strings.Contains(err.Error(), "remote error") || !strings.Contains(err.Error(), "protocol version") {
		t.Fatalf("TLS 1.1 client not refused by the server's protocol version: %v", err)
	}

	plain := &http.Client{Timeout: 2 * time.Second}
	if response, err := plain.Get("http://" + listener.Addr().String() + "/"); err == nil {
		defer response.Body.Close()
		if response.StatusCode == http.StatusOK {
			t.Fatal("plain HTTP was served")
		}
	}
	select {
	case <-handled:
		t.Fatal("plain HTTP or TLS 1.1 request reached the handler")
	default:
	}
}

// newListenerTestCert issues an in-process self-signed leaf for 127.0.0.1 and
// tendo.test, valid around now.
func newListenerTestCert(t *testing.T) (certPEM, keyPEM []byte) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "tendo.test"},
		NotBefore:    now.Add(-time.Hour),
		NotAfter:     now.Add(time.Hour),
		DNSNames:     []string{"tendo.test"},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}),
		pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER})
}
