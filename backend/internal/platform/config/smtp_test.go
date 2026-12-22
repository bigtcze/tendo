package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bigtcze/tendo/backend/internal/platform/email"
)

const smtpSecret = "smtp-sentinel-secret"

func smtpBase() map[string]string {
	return map[string]string{
		"DATABASE_URL":            validDatabaseURL,
		"TENDO_PUBLIC_URL":        "https://tendo.test",
		"TENDO_SMTP_ENABLED":      "true",
		"TENDO_SMTP_HOST":         "smtp.example.test",
		"TENDO_SMTP_FROM_ADDRESS": "noreply@example.test",
	}
}

func TestLoadSMTPDisabledIgnoresAllOtherSettings(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "absent")
	for _, set := range []map[string]string{
		nil,
		{"TENDO_SMTP_ENABLED": ""},
		{"TENDO_SMTP_ENABLED": "false"},
		// Every other SMTP setting is invalid here; none may be read or reported.
		{"TENDO_SMTP_ENABLED": "false", "TENDO_SMTP_HOST": "https://bad", "TENDO_SMTP_PORT": "0",
			"TENDO_SMTP_SECURITY": "smtp", "TENDO_SMTP_PASSWORD_FILE": missing, "TENDO_SMTP_FROM_ADDRESS": "bad"},
	} {
		values := merge(smtpBase(), set)
		if set == nil {
			delete(values, "TENDO_SMTP_ENABLED")
		}
		cfg, err := LoadFrom(lookupFrom(values))
		if err != nil {
			t.Fatalf("set=%v: %v", set, err)
		}
		if cfg.SMTP != nil {
			t.Fatalf("set=%v: SMTP=%+v, want nil", set, cfg.SMTP)
		}
	}
}

func TestLoadSMTPAcceptedSettings(t *testing.T) {
	passwordFile := filepath.Join(t.TempDir(), "smtp-password")
	if err := os.WriteFile(passwordFile, []byte(smtpSecret+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name string
		set  map[string]string
		want email.SMTPSettings
	}{
		{"defaults", nil, email.SMTPSettings{Host: "smtp.example.test", Port: 587, Security: email.SecurityStartTLS, FromAddress: "noreply@example.test", FromName: "Tendo"}},
		{"implicit TLS", map[string]string{"TENDO_SMTP_PORT": "465", "TENDO_SMTP_SECURITY": "tls"}, email.SMTPSettings{Host: "smtp.example.test", Port: 465, Security: email.SecurityTLS, FromAddress: "noreply@example.test", FromName: "Tendo"}},
		{"trusted plaintext relay", map[string]string{"TENDO_SMTP_HOST": "mail_relay", "TENDO_SMTP_PORT": "25", "TENDO_SMTP_SECURITY": "none"}, email.SMTPSettings{Host: "mail_relay", Port: 25, Security: email.SecurityNone, FromAddress: "noreply@example.test", FromName: "Tendo"}},
		{"ipv6 host", map[string]string{"TENDO_SMTP_HOST": "2001:db8::25", "TENDO_SMTP_SECURITY": "none"}, email.SMTPSettings{Host: "2001:db8::25", Port: 587, Security: email.SecurityNone, FromAddress: "noreply@example.test", FromName: "Tendo"}},
		{"inline password", map[string]string{"TENDO_SMTP_USERNAME": "mailer", "TENDO_SMTP_PASSWORD": smtpSecret}, email.SMTPSettings{Host: "smtp.example.test", Port: 587, Security: email.SecurityStartTLS, Username: "mailer", Password: smtpSecret, FromAddress: "noreply@example.test", FromName: "Tendo"}},
		{"password file", map[string]string{"TENDO_SMTP_USERNAME": "mailer", "TENDO_SMTP_PASSWORD_FILE": passwordFile, "TENDO_SMTP_FROM_NAME": "Dům Tendo"}, email.SMTPSettings{Host: "smtp.example.test", Port: 587, Security: email.SecurityStartTLS, Username: "mailer", Password: smtpSecret, FromAddress: "noreply@example.test", FromName: "Dům Tendo"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg, err := LoadFrom(lookupFrom(merge(smtpBase(), tc.set)))
			if err != nil {
				t.Fatal(err)
			}
			if cfg.SMTP == nil || *cfg.SMTP != tc.want {
				t.Fatalf("SMTP=%+v want %+v", cfg.SMTP, tc.want)
			}
		})
	}
}

func TestLoadSMTPRefusals(t *testing.T) {
	passwordFile := filepath.Join(t.TempDir(), "smtp-password")
	if err := os.WriteFile(passwordFile, []byte(smtpSecret), 0o600); err != nil {
		t.Fatal(err)
	}
	emptyFile := filepath.Join(t.TempDir(), "empty")
	if err := os.WriteFile(emptyFile, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name string
		set  map[string]string
		want string
	}{
		{"enabled not exact", map[string]string{"TENDO_SMTP_ENABLED": "TRUE"}, "TENDO_SMTP_ENABLED must be true or false"},
		{"missing host", map[string]string{"TENDO_SMTP_HOST": ""}, "TENDO_SMTP_HOST is required and must be a host name or IP address"},
		{"host with scheme", map[string]string{"TENDO_SMTP_HOST": "smtps://smtp.example.test"}, "TENDO_SMTP_HOST is required and must be a host name or IP address"},
		{"host with port", map[string]string{"TENDO_SMTP_HOST": "smtp.example.test:587"}, "TENDO_SMTP_HOST is required and must be a host name or IP address"},
		{"host with userinfo", map[string]string{"TENDO_SMTP_HOST": "user@smtp.example.test"}, "TENDO_SMTP_HOST is required and must be a host name or IP address"},
		{"host with space", map[string]string{"TENDO_SMTP_HOST": "smtp example.test"}, "TENDO_SMTP_HOST is required and must be a host name or IP address"},
		{"port zero", map[string]string{"TENDO_SMTP_PORT": "0"}, "TENDO_SMTP_PORT must be a port from 1 to 65535"},
		{"port too large", map[string]string{"TENDO_SMTP_PORT": "65536"}, "TENDO_SMTP_PORT must be a port from 1 to 65535"},
		{"port not number", map[string]string{"TENDO_SMTP_PORT": "smtp"}, "TENDO_SMTP_PORT must be a port from 1 to 65535"},
		{"unknown security", map[string]string{"TENDO_SMTP_SECURITY": "smtp"}, "TENDO_SMTP_SECURITY must be starttls, tls or none"},
		{"both password sources", map[string]string{"TENDO_SMTP_USERNAME": "mailer", "TENDO_SMTP_PASSWORD": smtpSecret, "TENDO_SMTP_PASSWORD_FILE": passwordFile}, "set only one of TENDO_SMTP_PASSWORD and TENDO_SMTP_PASSWORD_FILE"},
		{"username without password", map[string]string{"TENDO_SMTP_USERNAME": "mailer"}, "TENDO_SMTP_USERNAME and TENDO_SMTP_PASSWORD or TENDO_SMTP_PASSWORD_FILE must be set together"},
		{"password without username", map[string]string{"TENDO_SMTP_PASSWORD": smtpSecret}, "TENDO_SMTP_USERNAME and TENDO_SMTP_PASSWORD or TENDO_SMTP_PASSWORD_FILE must be set together"},
		{"credentials over none", map[string]string{"TENDO_SMTP_SECURITY": "none", "TENDO_SMTP_USERNAME": "mailer", "TENDO_SMTP_PASSWORD": smtpSecret}, "TENDO_SMTP_USERNAME and TENDO_SMTP_PASSWORD require TENDO_SMTP_SECURITY=starttls or tls"},
		{"credential control character", map[string]string{"TENDO_SMTP_USERNAME": "mailer", "TENDO_SMTP_PASSWORD": "pass\nword"}, "TENDO_SMTP_USERNAME and TENDO_SMTP_PASSWORD or TENDO_SMTP_PASSWORD_FILE must be printable text without control characters"},
		{"password file unreadable", map[string]string{"TENDO_SMTP_USERNAME": "mailer", "TENDO_SMTP_PASSWORD_FILE": filepath.Join(t.TempDir(), "absent")}, "TENDO_SMTP_PASSWORD_FILE must be readable, nonempty and at most 4096 bytes"},
		{"password file empty", map[string]string{"TENDO_SMTP_USERNAME": "mailer", "TENDO_SMTP_PASSWORD_FILE": emptyFile}, "TENDO_SMTP_PASSWORD_FILE must be readable, nonempty and at most 4096 bytes"},
		{"missing from address", map[string]string{"TENDO_SMTP_FROM_ADDRESS": ""}, "TENDO_SMTP_FROM_ADDRESS is required and must be a plain ASCII email address of at most 254 bytes"},
		{"display name in from address", map[string]string{"TENDO_SMTP_FROM_ADDRESS": "Tendo <noreply@example.test>"}, "TENDO_SMTP_FROM_ADDRESS is required and must be a plain ASCII email address of at most 254 bytes"},
		{"invalid from address syntax", map[string]string{"TENDO_SMTP_FROM_ADDRESS": "a..b@example.test"}, "TENDO_SMTP_FROM_ADDRESS is required and must be a plain ASCII email address of at most 254 bytes"},
		{"from address too long", map[string]string{"TENDO_SMTP_FROM_ADDRESS": strings.Repeat("a", 242) + "@example.test"}, "TENDO_SMTP_FROM_ADDRESS is required and must be a plain ASCII email address of at most 254 bytes"},
		{"non-ASCII from address", map[string]string{"TENDO_SMTP_FROM_ADDRESS": "pošta@example.test"}, "TENDO_SMTP_FROM_ADDRESS is required and must be a plain ASCII email address of at most 254 bytes"},
		{"from name too long", map[string]string{"TENDO_SMTP_FROM_NAME": strings.Repeat("a", 81)}, "TENDO_SMTP_FROM_NAME must be printable and at most 80 bytes"},
		{"from name control", map[string]string{"TENDO_SMTP_FROM_NAME": "Tendo\r\nBcc: x"}, "TENDO_SMTP_FROM_NAME must be printable and at most 80 bytes"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := LoadFrom(lookupFrom(merge(smtpBase(), tc.set)))
			if err == nil || err.Error() != tc.want {
				t.Fatalf("err=%v want %q", err, tc.want)
			}
			if strings.Contains(err.Error(), smtpSecret) || strings.Contains(err.Error(), passwordFile) {
				t.Fatalf("error leaked secret or path: %v", err)
			}
		})
	}
}
