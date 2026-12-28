package config

import (
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/email"
	"github.com/bigtcze/tendo/backend/internal/platform/httporigin"
	"github.com/bigtcze/tendo/backend/internal/platform/security"
)

type Config struct {
	DatabaseURL       string
	DatabaseAdminURL  string
	ListenAddr        string
	PublicURL         string
	TrustedProxyCIDRs []string
	DBTimeout         time.Duration
	ShutdownTimeout   time.Duration
	SetupToken        string
	TestClockNow      *time.Time
	OIDCIssuer        string
	OIDCClientID      string
	OIDCClientSecret  string
	OIDCDisplayName   string
	// MCPEnabled is the TENDO_MCP_ENABLED kill switch for the MCP endpoint.
	MCPEnabled bool
	// RegistrationEnabled is TENDO_REGISTRATION_ENABLED. Only an explicit true
	// opens public self-registration; absent or empty means closed.
	RegistrationEnabled bool
	// TLSConfig is set only when TENDO_TLS_CERT_FILE and TENDO_TLS_KEY_FILE are
	// both configured; the listener then serves HTTPS only.
	TLSConfig *tls.Config
	// TokenDigest is the TENDO_TOKEN_DIGEST algorithm for stored application
	// tokens. Its zero value, SHA-256, is the default.
	TokenDigest security.TokenDigest
	// SMTP is set only when TENDO_SMTP_ENABLED is true. Nil means outbound mail
	// is off and no other SMTP setting was read.
	SMTP *email.SMTPSettings
}

type envLookup func(string) (string, bool)

func Load() (Config, error) { return LoadFrom(os.LookupEnv) }

// LoadFrom validates the process environment fail-fast. The stage order is
// part of the operator contract: the first invalid setting in this order is
// the one reported. Errors never include configured values, so database
// credentials and secrets cannot leak into startup logs. On any error the
// returned Config is the zero value.
func LoadFrom(lookup func(string) (string, bool)) (Config, error) {
	var c Config
	stages := []func(*Config, envLookup) error{
		loadDatabaseURL,
		loadDatabaseAdminURL,
		loadPublicURL,
		loadMCPEnabled,
		loadRegistrationEnabled,
		func(c *Config, lookup envLookup) error { return loadOIDC(c, lookup, c.PublicURL) },
		loadTrustedProxies,
		loadTestClock,
		loadListenAddr,
		loadTimeouts,
		loadSetupToken,
		loadTLS,
		loadTokenDigest,
		loadSMTP,
	}
	for _, stage := range stages {
		if err := stage(&c, lookup); err != nil {
			return Config{}, err
		}
	}
	return c, nil
}

func loadDatabaseURL(c *Config, lookup envLookup) error {
	raw, ok := lookup("DATABASE_URL")
	if !ok || strings.TrimSpace(raw) == "" {
		return errors.New("DATABASE_URL is required")
	}
	resolved, u, err := resolveDatabaseURL(raw, lookup, "DATABASE_URL", "TENDO_DATABASE_PASSWORD_FILE")
	if err != nil {
		return err
	}
	// With an administrator URL the app bootstraps the runtime role over this URL, so it needs
	// a password from one source. Without one, the failure would only show later as a generic
	// bootstrap error. Only the variable names are reported, never a value.
	if adminURL, _ := lookup("TENDO_DATABASE_ADMIN_URL"); strings.TrimSpace(adminURL) != "" {
		if _, hasPassword := u.User.Password(); !hasPassword {
			if path, _ := lookup("TENDO_DATABASE_PASSWORD_FILE"); path == "" {
				return errors.New("DATABASE_URL has no password: set TENDO_DATABASE_PASSWORD in .env or use secret-file mode (TENDO_SECRETS_DIR)")
			}
		}
	}
	c.DatabaseURL = resolved
	return nil
}

// ResolveRuntimeDatabaseURL returns DATABASE_URL with the password from
// TENDO_DATABASE_PASSWORD_FILE injected when that file is configured, so
// operator commands that connect as the runtime role use the same credential
// resolution as the server. It validates the URL the same way LoadFrom does.
func ResolveRuntimeDatabaseURL(lookup func(string) (string, bool)) (string, error) {
	raw, ok := lookup("DATABASE_URL")
	if !ok || strings.TrimSpace(raw) == "" {
		return "", errors.New("DATABASE_URL is required")
	}
	resolved, _, err := resolveDatabaseURL(raw, lookup, "DATABASE_URL", "TENDO_DATABASE_PASSWORD_FILE")
	return resolved, err
}

// resolveDatabaseURL validates a PostgreSQL URL and, when a password file is
// configured, injects its content as the URL password. A URL that already
// carries a password conflicts with the file, so the password has one source.
// It returns the URL to serve with and its parsed form for endpoint checks.
func resolveDatabaseURL(raw string, lookup envLookup, name, fileVar string) (string, *url.URL, error) {
	u, err := postgresURL(raw, name)
	if err != nil {
		return "", nil, err
	}
	path, _ := lookup(fileVar)
	if path == "" {
		return raw, u, nil
	}
	if _, hasPassword := u.User.Password(); hasPassword {
		return "", nil, fmt.Errorf("%s must not contain a password when %s is set", name, fileVar)
	}
	password, ok := readSecretFile(path)
	if !ok || password == "" {
		return "", nil, fmt.Errorf("%s must be readable, nonempty and at most 4096 bytes", fileVar)
	}
	u.User = url.UserPassword(u.User.Username(), password)
	return u.String(), u, nil
}

// loadDatabaseAdminURL loads the optional privileged connection used once at
// startup to bootstrap the runtime role and apply migrations. It must target
// the same server and database as DATABASE_URL through a different role, so a
// mistyped value cannot point startup at another deployment or silently reuse
// the restricted runtime credential as administrator.
func loadDatabaseAdminURL(c *Config, lookup envLookup) error {
	raw, ok := lookup("TENDO_DATABASE_ADMIN_URL")
	if !ok || strings.TrimSpace(raw) == "" {
		if passwordFile, _ := lookup("TENDO_DATABASE_ADMIN_PASSWORD_FILE"); passwordFile != "" {
			return errors.New("TENDO_DATABASE_ADMIN_PASSWORD_FILE requires TENDO_DATABASE_ADMIN_URL")
		}
		return nil
	}
	resolved, admin, err := resolveDatabaseURL(raw, lookup, "TENDO_DATABASE_ADMIN_URL", "TENDO_DATABASE_ADMIN_PASSWORD_FILE")
	if err != nil {
		return err
	}
	if _, hasPassword := admin.User.Password(); !hasPassword {
		if path, _ := lookup("TENDO_DATABASE_ADMIN_PASSWORD_FILE"); path == "" {
			return errors.New("TENDO_DATABASE_ADMIN_URL has no password: set POSTGRES_PASSWORD in .env or use secret-file mode (TENDO_SECRETS_DIR)")
		}
	}
	runtime, err := url.Parse(c.DatabaseURL)
	if err != nil || runtime.User == nil {
		return errors.New("TENDO_DATABASE_ADMIN_URL must target the same host, port and database as DATABASE_URL")
	}
	if !sameEndpoint(runtime, admin) {
		return errors.New("TENDO_DATABASE_ADMIN_URL must target the same host, port and database as DATABASE_URL")
	}
	if runtime.User.Username() == admin.User.Username() {
		return errors.New("TENDO_DATABASE_ADMIN_URL must use a different user than DATABASE_URL")
	}
	c.DatabaseAdminURL = resolved
	return nil
}

// postgresURL validates one PostgreSQL connection URL without ever including
// its value or credentials in the returned error.
func postgresURL(raw, name string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || !isPostgresURI(u) {
		return nil, fmt.Errorf("%s must be a valid PostgreSQL URI with credentials and database", name)
	}
	query, err := url.ParseQuery(u.RawQuery)
	if err != nil {
		return nil, fmt.Errorf("%s must contain a valid query", name)
	}
	if len(query["sslmode"]) != 1 || len(query["ssl"]) != 0 {
		return nil, fmt.Errorf("%s must set exactly one sslmode and must not use ssl", name)
	}
	switch query["sslmode"][0] {
	case "disable", "allow", "prefer", "require", "verify-ca", "verify-full":
	default:
		return nil, fmt.Errorf("%s must set a valid sslmode", name)
	}
	return u, nil
}

func sameEndpoint(a, b *url.URL) bool {
	return strings.EqualFold(a.Hostname(), b.Hostname()) &&
		portOrPGDefault(a) == portOrPGDefault(b) &&
		strings.TrimPrefix(a.Path, "/") == strings.TrimPrefix(b.Path, "/")
}

func portOrPGDefault(u *url.URL) string {
	if port := u.Port(); port != "" {
		return port
	}
	return "5432"
}

func isPostgresURI(u *url.URL) bool {
	return (u.Scheme == "postgres" || u.Scheme == "postgresql") &&
		u.Host != "" && u.User != nil && u.User.Username() != "" &&
		u.Path != "" && u.Path != "/"
}

func loadPublicURL(c *Config, lookup envLookup) error {
	raw, ok := lookup("TENDO_PUBLIC_URL")
	if !ok || strings.TrimSpace(raw) == "" {
		return errors.New("TENDO_PUBLIC_URL is required")
	}
	canonical, err := canonicalOrigin(raw)
	if err != nil {
		return errors.New("TENDO_PUBLIC_URL must be an absolute HTTP(S) root origin")
	}
	c.PublicURL = canonical
	return nil
}

// loadMCPEnabled reads the MCP kill switch. Absent or empty means off; only the
// exact spellings true and false are accepted. When MCP is on, the public origin
// must be HTTPS or a loopback HTTP origin, because OAuth bearer tokens must not
// travel over a plain-HTTP reachable origin.
func loadMCPEnabled(c *Config, lookup envLookup) error {
	raw, ok := lookup("TENDO_MCP_ENABLED")
	if !ok || raw == "" {
		return nil
	}
	switch raw {
	case "true":
	case "false":
		return nil
	default:
		return errors.New("TENDO_MCP_ENABLED must be true or false")
	}
	if !strings.HasPrefix(c.PublicURL, "https://") && !isLoopbackHTTP(c.PublicURL) {
		return errors.New("TENDO_MCP_ENABLED requires an HTTPS TENDO_PUBLIC_URL or a loopback HTTP origin")
	}
	c.MCPEnabled = true
	return nil
}

// loadRegistrationEnabled reads the public self-registration switch. Absent or
// empty means closed; only the exact spellings true and false are accepted.
func loadRegistrationEnabled(c *Config, lookup envLookup) error {
	raw, ok := lookup("TENDO_REGISTRATION_ENABLED")
	if !ok || raw == "" {
		return nil
	}
	switch raw {
	case "true":
		c.RegistrationEnabled = true
		return nil
	case "false":
		return nil
	default:
		return errors.New("TENDO_REGISTRATION_ENABLED must be true or false")
	}
}

// loadTokenDigest reads TENDO_TOKEN_DIGEST. Unset or empty selects SHA-256.
// The error names only the setting, never the value.
func loadTokenDigest(c *Config, lookup envLookup) error {
	raw, _ := lookup("TENDO_TOKEN_DIGEST")
	if raw == "" {
		c.TokenDigest = security.DigestSHA256
		return nil
	}
	digest, err := security.ParseTokenDigest(raw)
	if err != nil {
		return errors.New("TENDO_TOKEN_DIGEST must be sha256 or sha3-256")
	}
	c.TokenDigest = digest
	return nil
}

func loadTrustedProxies(c *Config, lookup envLookup) error {
	proxies, ok := lookup("TENDO_TRUSTED_PROXY_CIDRS")
	if !ok || strings.TrimSpace(proxies) == "" {
		return nil
	}
	for _, entry := range strings.Split(proxies, ",") {
		_, network, err := net.ParseCIDR(strings.TrimSpace(entry))
		if err != nil {
			return errors.New("invalid TENDO_TRUSTED_PROXY_CIDRS")
		}
		c.TrustedProxyCIDRs = append(c.TrustedProxyCIDRs, network.String())
	}
	return nil
}

// loadTestClock accepts the reserved isolated-E2E business clock only as an
// explicit, acknowledged pair, and only for a loopback HTTP origin without
// trusted proxies, so it cannot be enabled on a reachable deployment.
func loadTestClock(c *Config, lookup envLookup) error {
	clockNow, clockSet := lookup("TENDO_TEST_CLOCK_NOW")
	clockAck, ackSet := lookup("TENDO_TEST_CLOCK_ACK")
	if !clockSet && !ackSet {
		return nil
	}
	if !clockSet || strings.TrimSpace(clockNow) == "" || !ackSet || strings.TrimSpace(clockAck) == "" {
		return errors.New("TENDO_TEST_CLOCK_NOW and TENDO_TEST_CLOCK_ACK must both be set and nonempty")
	}
	if clockAck != "isolated-e2e-only" {
		return errors.New("TENDO_TEST_CLOCK_ACK must equal isolated-e2e-only")
	}
	fixed, err := time.Parse(time.RFC3339, clockNow)
	if err != nil || fixed.Year() < 1 || fixed.Year() > 9999 || !strings.HasSuffix(clockNow, "Z") || fixed.UTC().Format(time.RFC3339) != clockNow {
		return errors.New("TENDO_TEST_CLOCK_NOW must be canonical whole-second UTC RFC3339 ending in Z")
	}
	if !isLoopbackHTTP(c.PublicURL) {
		return errors.New("TENDO_PUBLIC_URL must use HTTP and localhost or a literal loopback IP when the test clock is enabled")
	}
	if len(c.TrustedProxyCIDRs) != 0 {
		return errors.New("TENDO_TRUSTED_PROXY_CIDRS must be empty when the test clock is enabled")
	}
	c.TestClockNow = &fixed
	return nil
}

// isLoopbackHTTP reports whether a canonical public origin is plain HTTP on
// localhost or a literal loopback IP.
func isLoopbackHTTP(origin string) bool {
	public, _ := url.Parse(origin)
	if public.Scheme != "http" {
		return false
	}
	if public.Hostname() == "localhost" {
		return true
	}
	ip := net.ParseIP(public.Hostname())
	return ip != nil && ip.IsLoopback()
}

func loadListenAddr(c *Config, lookup envLookup) error {
	addr, _ := lookup("TENDO_LISTEN_ADDR")
	if addr == "" {
		addr = ":8080"
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil || strings.TrimSpace(host) != host || port == "" {
		return errors.New("invalid TENDO_LISTEN_ADDR")
	}
	portNumber, err := strconv.Atoi(port)
	if err != nil || portNumber < 1 || portNumber > 65535 {
		return errors.New("invalid TENDO_LISTEN_ADDR")
	}
	c.ListenAddr = addr
	return nil
}

func loadTimeouts(c *Config, lookup envLookup) error {
	var err error
	if c.DBTimeout, err = duration(lookup, "TENDO_DB_TIMEOUT", 2*time.Second, 10*time.Second); err != nil {
		return err
	}
	c.ShutdownTimeout, err = duration(lookup, "TENDO_SHUTDOWN_TIMEOUT", 10*time.Second, 60*time.Second)
	return err
}

func loadSetupToken(c *Config, lookup envLookup) error {
	token, _ := lookup("TENDO_SETUP_TOKEN")
	if tokenFile, _ := lookup("TENDO_SETUP_TOKEN_FILE"); tokenFile != "" {
		if token != "" {
			return errors.New("set only one of TENDO_SETUP_TOKEN and TENDO_SETUP_TOKEN_FILE")
		}
		content, ok := readSecretFile(tokenFile)
		if !ok {
			return errors.New("TENDO_SETUP_TOKEN_FILE must be readable and at most 4096 bytes")
		}
		// An empty file disables setup, the same as an empty TENDO_SETUP_TOKEN.
		token = content
	}
	if token != "" {
		decoded, err := base64.StdEncoding.DecodeString(token)
		if err != nil || len(decoded) != 32 || base64.StdEncoding.EncodeToString(decoded) != token {
			return errors.New("TENDO_SETUP_TOKEN must be canonical standard base64 encoding of 32 bytes")
		}
	}
	c.SetupToken = token
	return nil
}

func canonicalOrigin(raw string) (string, error) {
	origin, ok := httporigin.Parse(raw, true)
	if !ok {
		return "", errors.New("invalid origin")
	}
	return httporigin.Format(origin), nil
}

func duration(lookup envLookup, key string, fallback, max time.Duration) (time.Duration, error) {
	s, ok := lookup(key)
	if !ok || s == "" {
		return fallback, nil
	}
	d, err := time.ParseDuration(s)
	if err != nil { // permit plain integer seconds
		if n, nerr := strconv.ParseInt(s, 10, 64); nerr == nil && n > 0 && n <= int64(max/time.Second) {
			d = time.Duration(n) * time.Second
		} else {
			return 0, fmt.Errorf("invalid %s", key)
		}
	}
	if d <= 0 || d > max {
		return 0, fmt.Errorf("%s must be positive and no greater than %s", key, max)
	}
	return d, nil
}
