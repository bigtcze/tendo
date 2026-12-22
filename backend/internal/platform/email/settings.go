// Package email is the shared Tendo email transport and HTML/plain-text
// template. It depends only on the standard library and must not import
// configuration, HTTP or business packages.
package email

// Security selects how the SMTP connection is protected.
type Security string

const (
	// SecurityStartTLS upgrades a plain connection with STARTTLS and refuses to
	// continue when the server does not offer it. It is the default.
	SecurityStartTLS Security = "starttls"
	// SecurityTLS connects with implicit TLS, typically on port 465.
	SecurityTLS Security = "tls"
	// SecurityNone sends unencrypted and unauthenticated. It exists only for a
	// trusted internal relay; credentials are never allowed with it.
	SecurityNone Security = "none"
)

// SMTPSettings is the validated outbound mail configuration. Password is the
// resolved secret; it must never be logged or included in an error.
type SMTPSettings struct {
	Host        string
	Port        int
	Security    Security
	Username    string
	Password    string
	FromAddress string
	FromName    string
}
