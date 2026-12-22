package config

import (
	"errors"
	"net"
	"net/mail"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/bigtcze/tendo/backend/internal/platform/email"
)

const (
	defaultSMTPPort     = 587
	defaultSMTPFromName = "Tendo"
)

// loadSMTP validates the optional outbound mail transport. It is disabled
// unless TENDO_SMTP_ENABLED is exactly true; when disabled, no other SMTP
// setting is read, validated or used, and the password file is not opened.
// Nothing connects to the mail server here. Errors name variables only.
func loadSMTP(c *Config, lookup envLookup) error {
	raw, _ := lookup("TENDO_SMTP_ENABLED")
	switch raw {
	case "", "false":
		return nil
	case "true":
	default:
		return errors.New("TENDO_SMTP_ENABLED must be true or false")
	}
	settings, err := readSMTPSettings(lookup)
	if err != nil {
		return err
	}
	c.SMTP = settings
	return nil
}

func readSMTPSettings(lookup envLookup) (*email.SMTPSettings, error) {
	host, _ := lookup("TENDO_SMTP_HOST")
	if !validSMTPHost(host) {
		return nil, errors.New("TENDO_SMTP_HOST is required and must be a host name or IP address")
	}
	port, err := smtpPort(lookup)
	if err != nil {
		return nil, err
	}
	security, err := smtpSecurity(lookup)
	if err != nil {
		return nil, err
	}
	username, _ := lookup("TENDO_SMTP_USERNAME")
	password, err := smtpPassword(lookup)
	if err != nil {
		return nil, err
	}
	if (username == "") != (password == "") {
		return nil, errors.New("TENDO_SMTP_USERNAME and TENDO_SMTP_PASSWORD or TENDO_SMTP_PASSWORD_FILE must be set together")
	}
	if username != "" && security == email.SecurityNone {
		return nil, errors.New("TENDO_SMTP_USERNAME and TENDO_SMTP_PASSWORD require TENDO_SMTP_SECURITY=starttls or tls")
	}
	if !validCredential(username) || !validCredential(password) {
		return nil, errors.New("TENDO_SMTP_USERNAME and TENDO_SMTP_PASSWORD or TENDO_SMTP_PASSWORD_FILE must be printable text without control characters")
	}
	from, _ := lookup("TENDO_SMTP_FROM_ADDRESS")
	if !validSMTPFromAddress(from) {
		return nil, errors.New("TENDO_SMTP_FROM_ADDRESS is required and must be a plain ASCII email address of at most 254 bytes")
	}
	name, err := smtpFromName(lookup)
	if err != nil {
		return nil, err
	}
	return &email.SMTPSettings{
		Host: host, Port: port, Security: security,
		Username: username, Password: password,
		FromAddress: from, FromName: name,
	}, nil
}

// validSMTPHost accepts a bare host name or IP literal. Anything that could
// carry a scheme, port, path, userinfo or whitespace is rejected.
func validSMTPHost(host string) bool {
	if net.ParseIP(host) != nil {
		return true
	}
	if host == "" || strings.ContainsAny(host, " \t\r\n/@:?#[]") {
		return false
	}
	for _, label := range strings.Split(host, ".") {
		if !validHostLabel(label) {
			return false
		}
	}
	return len(host) <= 253
}

// validHostLabel accepts 1 to 63 ASCII letters, digits, hyphens or underscores
// (used by container names) that neither start nor end with a hyphen.
func validHostLabel(label string) bool {
	if label == "" || len(label) > 63 || strings.HasPrefix(label, "-") || strings.HasSuffix(label, "-") {
		return false
	}
	for _, r := range label {
		if !isHostRune(r) {
			return false
		}
	}
	return true
}

func isHostRune(r rune) bool {
	return (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_'
}

func smtpPort(lookup envLookup) (int, error) {
	raw, _ := lookup("TENDO_SMTP_PORT")
	if raw == "" {
		return defaultSMTPPort, nil
	}
	port, err := strconv.Atoi(raw)
	if err != nil || port < 1 || port > 65535 {
		return 0, errors.New("TENDO_SMTP_PORT must be a port from 1 to 65535")
	}
	return port, nil
}

func smtpSecurity(lookup envLookup) (email.Security, error) {
	raw, _ := lookup("TENDO_SMTP_SECURITY")
	switch email.Security(raw) {
	case "", email.SecurityStartTLS:
		return email.SecurityStartTLS, nil
	case email.SecurityTLS:
		return email.SecurityTLS, nil
	case email.SecurityNone:
		return email.SecurityNone, nil
	default:
		return "", errors.New("TENDO_SMTP_SECURITY must be starttls, tls or none")
	}
}

// smtpPassword resolves the password from exactly one source. The file is read
// only here, so a disabled installation never touches it.
func smtpPassword(lookup envLookup) (string, error) {
	inline, _ := lookup("TENDO_SMTP_PASSWORD")
	path, _ := lookup("TENDO_SMTP_PASSWORD_FILE")
	if inline != "" && path != "" {
		return "", errors.New("set only one of TENDO_SMTP_PASSWORD and TENDO_SMTP_PASSWORD_FILE")
	}
	if path == "" {
		return inline, nil
	}
	content, ok := readSecretFile(path)
	if !ok || content == "" {
		return "", errors.New("TENDO_SMTP_PASSWORD_FILE must be readable, nonempty and at most 4096 bytes")
	}
	return content, nil
}

// validCredential accepts an empty value (no credential) or printable text
// without control characters, so it can be sent in an AUTH PLAIN response.
func validCredential(value string) bool {
	return utf8.ValidString(value) && strings.IndexFunc(value, notPrintable) < 0
}

// validSMTPFromAddress accepts one bare ASCII address without a display name.
func validSMTPFromAddress(address string) bool {
	parsed, err := mail.ParseAddress(address)
	if err != nil || len(address) > email.MaxAddressBytes || parsed.Name != "" || parsed.Address != address {
		return false
	}
	if strings.IndexFunc(address, func(r rune) bool { return r <= ' ' || r >= 0x7f }) >= 0 {
		return false
	}
	return validSMTPHost(address[strings.LastIndexByte(address, '@')+1:])
}

func smtpFromName(lookup envLookup) (string, error) {
	name, set := lookup("TENDO_SMTP_FROM_NAME")
	if !set || name == "" {
		return defaultSMTPFromName, nil
	}
	if len(name) > 80 || !utf8.ValidString(name) || strings.TrimSpace(name) == "" || strings.IndexFunc(name, notPrintable) >= 0 {
		return "", errors.New("TENDO_SMTP_FROM_NAME must be printable and at most 80 bytes")
	}
	return name, nil
}
