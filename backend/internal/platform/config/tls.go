package config

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"os"
	"time"
)

// LoadTLSCertificate reads the optional HTTPS listener credential. Both
// TENDO_TLS_CERT_FILE (PEM chain, leaf first) and TENDO_TLS_KEY_FILE must be set,
// or neither: a single one fails closed instead of falling back to HTTP. It
// returns nil when neither is set. The leaf must be inside its validity period
// and carry a DNS or IP subject alternative name, because no Go client can verify
// a certificate without one. Errors name variables only, never paths, PEM content
// or key material, so they are safe for startup logs.
//
// It is exported so the healthcheck probe validates the same credential the
// server serves.
func LoadTLSCertificate(lookup func(string) (string, bool)) (*tls.Certificate, error) {
	certPath, _ := lookup("TENDO_TLS_CERT_FILE")
	keyPath, _ := lookup("TENDO_TLS_KEY_FILE")
	if certPath == "" && keyPath == "" {
		return nil, nil
	}
	if certPath == "" || keyPath == "" {
		return nil, errors.New("set both TENDO_TLS_CERT_FILE and TENDO_TLS_KEY_FILE or neither")
	}
	certPEM, err := os.ReadFile(certPath) //nolint:gosec // G304: the path is the operator-configured TLS certificate location, not request input
	if err != nil {
		return nil, errors.New("TENDO_TLS_CERT_FILE must be readable")
	}
	keyPEM, err := os.ReadFile(keyPath) //nolint:gosec // G304: the path is the operator-configured TLS private key location, not request input
	if err != nil {
		return nil, errors.New("TENDO_TLS_KEY_FILE must be readable")
	}
	pair, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		return nil, errors.New("TENDO_TLS_CERT_FILE and TENDO_TLS_KEY_FILE must hold a PEM certificate chain and its matching private key")
	}
	if err := checkLeaf(pair.Leaf, time.Now()); err != nil {
		return nil, err
	}
	return &pair, nil
}

// checkLeaf applies the leaf certificate policy shared by startup and the
// healthcheck probe.
func checkLeaf(leaf *x509.Certificate, now time.Time) error {
	if now.Before(leaf.NotBefore) || now.After(leaf.NotAfter) {
		return errors.New("TENDO_TLS_CERT_FILE certificate is outside its validity period")
	}
	if len(leaf.DNSNames) == 0 && len(leaf.IPAddresses) == 0 {
		return errors.New("TENDO_TLS_CERT_FILE certificate must have a DNS or IP subject alternative name")
	}
	if !allowsServerAuth(leaf.ExtKeyUsage) {
		return errors.New("TENDO_TLS_CERT_FILE certificate must allow server authentication")
	}
	return nil
}

// allowsServerAuth reports whether a leaf may serve TLS. An empty usage list is
// unrestricted by RFC 5280; otherwise it must name serverAuth or anyExtendedKeyUsage.
func allowsServerAuth(usages []x509.ExtKeyUsage) bool {
	if len(usages) == 0 {
		return true
	}
	for _, usage := range usages {
		if usage == x509.ExtKeyUsageServerAuth || usage == x509.ExtKeyUsageAny {
			return true
		}
	}
	return false
}

// TLSServerName returns the name a client verifies the leaf against: its first
// DNS subject alternative name, else its first IP address. It expects a leaf
// accepted by LoadTLSCertificate.
func TLSServerName(leaf *x509.Certificate) string {
	if len(leaf.DNSNames) > 0 {
		return leaf.DNSNames[0]
	}
	if len(leaf.IPAddresses) > 0 {
		return leaf.IPAddresses[0].String()
	}
	return ""
}

// loadTLS is the last LoadFrom stage. It stores the validated pair as a server
// TLS configuration, so the listener serves exactly the certificate that was
// checked here.
func loadTLS(c *Config, lookup envLookup) error {
	pair, err := LoadTLSCertificate(lookup)
	if err != nil || pair == nil {
		return err
	}
	c.TLSConfig = &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{*pair}}
	return nil
}
