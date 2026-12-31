package config

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// newTestCert issues a self-signed leaf in-process and returns its PEM
// certificate and PKCS#8 private key. Tests never use checked-in key material.
func newTestCert(t *testing.T, notBefore, notAfter time.Time, dns []string, ips []net.IP) (certPEM, keyPEM []byte) {
	t.Helper()
	return newTestCertWithUsage(t, notBefore, notAfter, dns, ips, []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth})
}

// newTestCertWithUsage is newTestCert with an explicit extended key usage list.
func newTestCertWithUsage(t *testing.T, notBefore, notAfter time.Time, dns []string, ips []net.IP, usages []x509.ExtKeyUsage) (certPEM, keyPEM []byte) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "tendo.test"},
		NotBefore:    notBefore,
		NotAfter:     notAfter,
		DNSNames:     dns,
		IPAddresses:  ips,
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  usages,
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

func TestLoadTLSConfigurationRefusals(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	write := func(name string, content []byte) string {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, content, 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	certPEM, keyPEM := newTestCert(t, now.Add(-time.Hour), now.Add(time.Hour), []string{"tendo.test"}, nil)
	_, otherKeyPEM := newTestCert(t, now.Add(-time.Hour), now.Add(time.Hour), []string{"tendo.test"}, nil)
	expiredCert, expiredKey := newTestCert(t, now.Add(-2*time.Hour), now.Add(-time.Hour), []string{"tendo.test"}, nil)
	futureCert, futureKey := newTestCert(t, now.Add(time.Hour), now.Add(2*time.Hour), []string{"tendo.test"}, nil)
	noSANCert, noSANKey := newTestCert(t, now.Add(-time.Hour), now.Add(time.Hour), nil, nil)
	clientOnlyCert, clientOnlyKey := newTestCertWithUsage(t, now.Add(-time.Hour), now.Add(time.Hour), []string{"tendo.test"}, nil, []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth})
	certFile := write("cert.pem", certPEM)
	keyFile := write("key.pem", keyPEM)
	for _, tc := range []struct {
		name string
		set  map[string]string
		want string
	}{
		{"only cert", map[string]string{"TENDO_TLS_CERT_FILE": certFile}, "set both TENDO_TLS_CERT_FILE and TENDO_TLS_KEY_FILE or neither"},
		{"only key", map[string]string{"TENDO_TLS_KEY_FILE": keyFile}, "set both TENDO_TLS_CERT_FILE and TENDO_TLS_KEY_FILE or neither"},
		{"empty key beside cert", map[string]string{"TENDO_TLS_CERT_FILE": certFile, "TENDO_TLS_KEY_FILE": ""}, "set both TENDO_TLS_CERT_FILE and TENDO_TLS_KEY_FILE or neither"},
		{"missing cert", map[string]string{"TENDO_TLS_CERT_FILE": filepath.Join(dir, "absent.pem"), "TENDO_TLS_KEY_FILE": keyFile}, "TENDO_TLS_CERT_FILE must be readable"},
		{"missing key", map[string]string{"TENDO_TLS_CERT_FILE": certFile, "TENDO_TLS_KEY_FILE": filepath.Join(dir, "absent.pem")}, "TENDO_TLS_KEY_FILE must be readable"},
		{"garbage", map[string]string{"TENDO_TLS_CERT_FILE": write("garbage.pem", []byte("not pem")), "TENDO_TLS_KEY_FILE": keyFile}, "TENDO_TLS_CERT_FILE and TENDO_TLS_KEY_FILE must hold a PEM certificate chain and its matching private key"},
		{"mismatched key", map[string]string{"TENDO_TLS_CERT_FILE": certFile, "TENDO_TLS_KEY_FILE": write("other.pem", otherKeyPEM)}, "TENDO_TLS_CERT_FILE and TENDO_TLS_KEY_FILE must hold a PEM certificate chain and its matching private key"},
		{"expired", map[string]string{"TENDO_TLS_CERT_FILE": write("expired-cert.pem", expiredCert), "TENDO_TLS_KEY_FILE": write("expired-key.pem", expiredKey)}, "TENDO_TLS_CERT_FILE certificate is outside its validity period"},
		{"not yet valid", map[string]string{"TENDO_TLS_CERT_FILE": write("future-cert.pem", futureCert), "TENDO_TLS_KEY_FILE": write("future-key.pem", futureKey)}, "TENDO_TLS_CERT_FILE certificate is outside its validity period"},
		{"no subject alternative name", map[string]string{"TENDO_TLS_CERT_FILE": write("nosan-cert.pem", noSANCert), "TENDO_TLS_KEY_FILE": write("nosan-key.pem", noSANKey)}, "TENDO_TLS_CERT_FILE certificate must have a DNS or IP subject alternative name"},
		{"client auth only", map[string]string{"TENDO_TLS_CERT_FILE": write("client-cert.pem", clientOnlyCert), "TENDO_TLS_KEY_FILE": write("client-key.pem", clientOnlyKey)}, "TENDO_TLS_CERT_FILE certificate must allow server authentication"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := LoadFrom(lookupFrom(merge(baseTLSValues(), tc.set)))
			if err == nil || err.Error() != tc.want {
				t.Fatalf("err=%v want %q", err, tc.want)
			}
			if strings.Contains(err.Error(), dir) || strings.Contains(err.Error(), "BEGIN") {
				t.Fatalf("error leaked a path or key material: %v", err)
			}
		})
	}
}

func TestLoadTLSConfigurationAcceptsValidPair(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	certPEM, keyPEM := newTestCert(t, now.Add(-time.Hour), now.Add(time.Hour), []string{"tendo.test"}, []net.IP{net.ParseIP("127.0.0.1")})
	certFile := filepath.Join(dir, "cert.pem")
	keyFile := filepath.Join(dir, "key.pem")
	if err := os.WriteFile(certFile, certPEM, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyFile, keyPEM, 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := LoadFrom(lookupFrom(merge(baseTLSValues(), map[string]string{"TENDO_TLS_CERT_FILE": certFile, "TENDO_TLS_KEY_FILE": keyFile})))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.TLSConfig == nil || cfg.TLSConfig.MinVersion != tls.VersionTLS12 || len(cfg.TLSConfig.Certificates) != 1 {
		t.Fatalf("TLSConfig=%+v", cfg.TLSConfig)
	}
	if leaf := cfg.TLSConfig.Certificates[0].Leaf; leaf == nil || leaf.DNSNames[0] != "tendo.test" {
		t.Fatalf("validated leaf not stored: %+v", leaf)
	}
}

// TestTLSServerNameIsTheVerifiedLeafName: a client verifies the leaf against its
// first DNS name, else its first IP address, else no name at all. The DNS name
// wins even when an IP SAN is also present.
func TestTLSServerNameIsTheVerifiedLeafName(t *testing.T) {
	now := time.Now()
	leafFor := func(dns []string, ips []net.IP) *x509.Certificate {
		t.Helper()
		certPEM, _ := newTestCert(t, now.Add(-time.Hour), now.Add(time.Hour), dns, ips)
		block, _ := pem.Decode(certPEM)
		if block == nil {
			t.Fatal("test certificate is not PEM")
		}
		leaf, err := x509.ParseCertificate(block.Bytes)
		if err != nil {
			t.Fatal(err)
		}
		return leaf
	}
	for _, tc := range []struct {
		name string
		dns  []string
		ips  []net.IP
		want string
	}{
		{"dns name first", []string{"tendo.test", "other.test"}, []net.IP{net.ParseIP("127.0.0.1")}, "tendo.test"},
		{"ip when no dns name", nil, []net.IP{net.ParseIP("192.0.2.7")}, "192.0.2.7"},
		{"no name", nil, nil, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := TLSServerName(leafFor(tc.dns, tc.ips)); got != tc.want {
				t.Fatalf("TLSServerName=%q want %q", got, tc.want)
			}
		})
	}
}

// TestLoadTLSConfigurationDisabledByDefault pins that absent or empty settings
// keep the plain HTTP configuration with no TLS.
func TestLoadTLSConfigurationDisabledByDefault(t *testing.T) {
	for _, set := range []map[string]string{nil, {"TENDO_TLS_CERT_FILE": "", "TENDO_TLS_KEY_FILE": ""}} {
		cfg, err := LoadFrom(lookupFrom(merge(baseTLSValues(), set)))
		if err != nil || cfg.TLSConfig != nil {
			t.Fatalf("set=%v cfg TLSConfig=%v err=%v", set, cfg.TLSConfig, err)
		}
	}
}

func baseTLSValues() map[string]string {
	return map[string]string{"DATABASE_URL": validDatabaseURL, "TENDO_PUBLIC_URL": "http://localhost"}
}
