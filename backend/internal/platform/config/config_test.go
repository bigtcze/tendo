package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestCanonicalPublicURL(t *testing.T) {
	for _, tc := range []struct {
		input, want string
		bad         bool
	}{
		{"http://LOCALHOST:80/", "http://localhost", false},
		{"https://EXAMPLE.test:443", "https://example.test", false},
		{"http://127.0.0.1:8080", "http://127.0.0.1:8080", false},
		{"https://[2001:DB8::1]:443", "https://[2001:db8::1]", false},
		{"https://[2001:0DB8:0:0:0:0:0:1]", "https://[2001:db8::1]", false},
		{"https://[::ffff:192.0.2.1]", "https://[::ffff:192.0.2.1]", false},
		{"http://[::1]:8080", "http://[::1]:8080", false},
		{"", "", true},
		{"ftp://example.test", "", true},
		{"https://user@example.test", "", true},
		{"https://example.test/path", "", true},
		{"https://example.test?", "", true},
		{"https://example.test?x", "", true},
		{"https://example.test#", "", true},
		{"https://example.test/#", "", true},
		{"https://example.test:0", "", true},
		{"https://example.test:65536", "", true},
		{"https://example.test:", "", true},
		{"https://example.test:\t80", "", true},
		{"https://[::1%25eth0]", "", true},
		{"https://[::1", "", true},
		{"https://::1", "", true},
		{"https://[]", "", true},
		{"https://[example.test]", "", true},
		{"https://exa mple.test", "", true},
		{"https://example.test\\t", "", true},
	} {
		t.Run(tc.input, func(t *testing.T) {
			got, err := canonicalOrigin(tc.input)
			if tc.bad && err == nil || !tc.bad && (err != nil || got != tc.want) {
				t.Fatalf("canonicalOrigin(%q)=(%q,%v)", tc.input, got, err)
			}
		})
	}
}

func TestLoadFromProxyCIDRs(t *testing.T) {
	base := map[string]string{"DATABASE_URL": "postgres://user:pass@localhost:5432/tendo?sslmode=verify-full", "TENDO_PUBLIC_URL": "http://localhost"}
	for _, tc := range []struct {
		input string
		want  int
		bad   bool
	}{
		{"", 0, false},
		{" \t ", 0, false},
		{"192.0.2.0/24,2001:db8::/32", 2, false},
		{",", 0, true},
		{"192.0.2.1", 0, true},
		{"invalid", 0, true},
	} {
		values := map[string]string{"DATABASE_URL": base["DATABASE_URL"], "TENDO_PUBLIC_URL": base["TENDO_PUBLIC_URL"], "TENDO_TRUSTED_PROXY_CIDRS": tc.input}
		cfg, err := LoadFrom(func(k string) (string, bool) { v, ok := values[k]; return v, ok })
		if tc.bad && err == nil || !tc.bad && (err != nil || len(cfg.TrustedProxyCIDRs) != tc.want) {
			t.Fatalf("CIDRs %q: config=%+v err=%v", tc.input, cfg, err)
		}
	}
}

func TestTestClockConfiguration(t *testing.T) {
	const instant = "2026-01-15T22:59:59Z"
	base := map[string]string{"DATABASE_URL": "postgres://user:db-password@localhost:5432/tendo?sslmode=verify-full", "TENDO_PUBLIC_URL": "http://localhost:8080", "TENDO_SETUP_TOKEN": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}
	tests := []struct {
		name, public, now, ack, proxies string
		clockSet, ackSet, proxiesSet    bool
		want, wantErr                   string
	}{
		{name: "default nil"},
		{name: "localhost accepted", public: "http://localhost:8080", now: instant, ack: "isolated-e2e-only", clockSet: true, ackSet: true, want: instant},
		{name: "ipv4 accepted", public: "http://127.0.0.1:8080", now: instant, ack: "isolated-e2e-only", clockSet: true, ackSet: true, want: instant},
		{name: "ipv6 accepted", public: "http://[::1]:8080", now: instant, ack: "isolated-e2e-only", clockSet: true, ackSet: true, want: instant},
		{name: "missing ack", now: instant, clockSet: true, wantErr: "TENDO_TEST_CLOCK_ACK"},
		{name: "missing instant", ack: "isolated-e2e-only", ackSet: true, wantErr: "TENDO_TEST_CLOCK_NOW"},
		{name: "empty instant", now: "", ack: "isolated-e2e-only", clockSet: true, ackSet: true, wantErr: "TENDO_TEST_CLOCK_NOW"},
		{name: "empty ack", now: instant, ack: "", clockSet: true, ackSet: true, wantErr: "TENDO_TEST_CLOCK_ACK"},
		{name: "wrong ack", now: instant, ack: "wrong", clockSet: true, ackSet: true, wantErr: "TENDO_TEST_CLOCK_ACK"},
		{name: "invalid timestamp", now: "not-a-time", ack: "isolated-e2e-only", clockSet: true, ackSet: true, wantErr: "TENDO_TEST_CLOCK_NOW"},
		{name: "fractional", now: "2026-01-15T22:59:59.1Z", ack: "isolated-e2e-only", clockSet: true, ackSet: true, wantErr: "TENDO_TEST_CLOCK_NOW"},
		{name: "offset", now: "2026-01-15T23:59:59+01:00", ack: "isolated-e2e-only", clockSet: true, ackSet: true, wantErr: "TENDO_TEST_CLOCK_NOW"},
		{name: "year zero", now: "0000-01-15T22:59:59Z", ack: "isolated-e2e-only", clockSet: true, ackSet: true, wantErr: "TENDO_TEST_CLOCK_NOW"},
		{name: "https localhost", public: "https://localhost", now: instant, ack: "isolated-e2e-only", clockSet: true, ackSet: true, wantErr: "TENDO_PUBLIC_URL"},
		{name: "https remote", public: "https://tendo.example", now: instant, ack: "isolated-e2e-only", clockSet: true, ackSet: true, wantErr: "TENDO_PUBLIC_URL"},
		{name: "remote http", public: "http://tendo.example", now: instant, ack: "isolated-e2e-only", clockSet: true, ackSet: true, wantErr: "TENDO_PUBLIC_URL"},
		{name: "trusted proxies", public: "http://localhost:8080", now: instant, ack: "isolated-e2e-only", proxies: "127.0.0.1/32", clockSet: true, ackSet: true, proxiesSet: true, wantErr: "TENDO_TRUSTED_PROXY_CIDRS"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			values := map[string]string{}
			for key, value := range base {
				values[key] = value
			}
			if tc.public != "" {
				values["TENDO_PUBLIC_URL"] = tc.public
			}
			if tc.clockSet {
				values["TENDO_TEST_CLOCK_NOW"] = tc.now
			}
			if tc.ackSet {
				values["TENDO_TEST_CLOCK_ACK"] = tc.ack
			}
			if tc.proxiesSet {
				values["TENDO_TRUSTED_PROXY_CIDRS"] = tc.proxies
			}
			cfg, err := LoadFrom(func(k string) (string, bool) { v, ok := values[k]; return v, ok })
			if tc.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
					t.Fatalf("err=%v want error naming %s", err, tc.wantErr)
				}
				if strings.Contains(err.Error(), "db-password") || strings.Contains(err.Error(), "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=") {
					t.Fatalf("secret leaked: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if tc.want == "" {
				if cfg.TestClockNow != nil {
					t.Fatalf("default clock=%v", cfg.TestClockNow)
				}
				return
			}
			want, _ := time.Parse(time.RFC3339, tc.want)
			if cfg.TestClockNow == nil || !cfg.TestClockNow.Equal(want) {
				t.Fatalf("clock=%v want %v", cfg.TestClockNow, want)
			}
		})
	}
}

func TestLoadFromDatabaseAdminURL(t *testing.T) {
	const runtimeURL = "postgres://tendo:runtime-secret@db.internal:5432/tendo?sslmode=verify-full"
	sameTarget := "TENDO_DATABASE_ADMIN_URL must target the same host, port and database as DATABASE_URL"
	for _, tc := range []struct {
		name  string
		admin string
		want  string
	}{
		{name: "absent"},
		{name: "blank", admin: " \t "},
		{name: "valid", admin: "postgres://tendo_admin:admin-secret@db.internal:5432/tendo?sslmode=verify-full"},
		{name: "postgresql scheme", admin: "postgresql://tendo_admin:admin-secret@db.internal:5432/tendo?sslmode=disable"},
		{name: "default port", admin: "postgres://tendo_admin:admin-secret@db.internal/tendo?sslmode=disable"},
		{name: "host case", admin: "postgres://tendo_admin:admin-secret@DB.Internal:5432/tendo?sslmode=disable"},
		{name: "different database", admin: "postgres://tendo_admin:admin-secret@db.internal:5432/other?sslmode=disable", want: sameTarget},
		{name: "different host", admin: "postgres://tendo_admin:admin-secret@other.internal:5432/tendo?sslmode=disable", want: sameTarget},
		{name: "different port", admin: "postgres://tendo_admin:admin-secret@db.internal:6432/tendo?sslmode=disable", want: sameTarget},
		{name: "same user", admin: "postgres://tendo:admin-secret@db.internal:5432/tendo?sslmode=verify-full", want: "TENDO_DATABASE_ADMIN_URL must use a different user than DATABASE_URL"},
		{name: "missing credentials", admin: "postgres://db.internal:5432/tendo?sslmode=disable", want: "TENDO_DATABASE_ADMIN_URL must be a valid PostgreSQL URI with credentials and database"},
		{name: "missing database", admin: "postgres://tendo_admin:admin-secret@db.internal:5432?sslmode=disable", want: "TENDO_DATABASE_ADMIN_URL must be a valid PostgreSQL URI with credentials and database"},
		{name: "invalid scheme", admin: "mysql://tendo_admin:admin-secret@db.internal/tendo?sslmode=disable", want: "TENDO_DATABASE_ADMIN_URL must be a valid PostgreSQL URI with credentials and database"},
		{name: "missing sslmode", admin: "postgres://tendo_admin:admin-secret@db.internal:5432/tendo", want: "TENDO_DATABASE_ADMIN_URL must set exactly one sslmode and must not use ssl"},
		{name: "duplicate sslmode", admin: "postgres://tendo_admin:admin-secret@db.internal:5432/tendo?sslmode=disable&sslmode=verify-full", want: "TENDO_DATABASE_ADMIN_URL must set exactly one sslmode and must not use ssl"},
		{name: "ssl alias", admin: "postgres://tendo_admin:admin-secret@db.internal:5432/tendo?sslmode=disable&ssl=true", want: "TENDO_DATABASE_ADMIN_URL must set exactly one sslmode and must not use ssl"},
		{name: "invalid query", admin: "postgres://tendo_admin:admin-secret@db.internal:5432/tendo?sslmode=%zz", want: "TENDO_DATABASE_ADMIN_URL must contain a valid query"},
		{name: "invalid sslmode", admin: "postgres://tendo_admin:admin-secret@db.internal:5432/tendo?sslmode=strict", want: "TENDO_DATABASE_ADMIN_URL must set a valid sslmode"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			values := map[string]string{"DATABASE_URL": runtimeURL, "TENDO_PUBLIC_URL": "https://tendo.test"}
			if tc.admin != "" {
				values["TENDO_DATABASE_ADMIN_URL"] = tc.admin
			}
			cfg, err := LoadFrom(lookupFrom(values))
			if tc.want != "" {
				if err == nil || err.Error() != tc.want {
					t.Fatalf("err=%v want %q", err, tc.want)
				}
				if strings.Contains(err.Error(), "admin-secret") || strings.Contains(err.Error(), "runtime-secret") {
					t.Fatalf("secret leaked: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			wantAdmin := tc.admin
			if strings.TrimSpace(wantAdmin) == "" {
				wantAdmin = ""
			}
			if cfg.DatabaseAdminURL != wantAdmin {
				t.Fatalf("admin URL=%q want %q", cfg.DatabaseAdminURL, wantAdmin)
			}
		})
	}
}

func TestLoadFrom(t *testing.T) {
	base := map[string]string{"DATABASE_URL": "postgres://user:pass@localhost:5432/tendo?sslmode=verify-full", "TENDO_PUBLIC_URL": "https://tendo.test"}
	for _, tc := range []struct {
		name           string
		set            map[string]string
		unsetPublicURL bool
		bad            bool
	}{
		{name: "defaults"},
		{name: "canonical setup token", set: map[string]string{"TENDO_SETUP_TOKEN": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}},
		{name: "empty setup token allowed", set: map[string]string{"TENDO_SETUP_TOKEN": ""}},
		{name: "short setup token", set: map[string]string{"TENDO_SETUP_TOKEN": "AAAA"}, bad: true},
		{name: "malformed setup token", set: map[string]string{"TENDO_SETUP_TOKEN": "not-base64"}, bad: true},
		{name: "noncanonical setup token", set: map[string]string{"TENDO_SETUP_TOKEN": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}, bad: true},
		{name: "nonzero padding bits setup token", set: map[string]string{"TENDO_SETUP_TOKEN": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB="}, bad: true},
		{name: "33 byte setup token", set: map[string]string{"TENDO_SETUP_TOKEN": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}, bad: true},
		{name: "listen ipv4", set: map[string]string{"TENDO_LISTEN_ADDR": "127.0.0.1:8081"}},
		{name: "listen ipv6", set: map[string]string{"TENDO_LISTEN_ADDR": "[::1]:8081"}},
		{name: "postgresql scheme", set: map[string]string{"DATABASE_URL": "postgresql://user:pass@localhost/db?sslmode=disable"}},
		{name: "allowed ssl", set: map[string]string{"DATABASE_URL": "postgres://user:pass@localhost/db?sslmode=disable"}},
		{name: "duplicate sslmode", set: map[string]string{"DATABASE_URL": "postgres://u:p@localhost/db?sslmode=verify-full&sslmode=disable"}, bad: true},
		{name: "ssl alias", set: map[string]string{"DATABASE_URL": "postgres://u:p@localhost/db?sslmode=verify-full&ssl=true"}, bad: true},
		{name: "missing sslmode", set: map[string]string{"DATABASE_URL": "postgres://u:p@localhost/db"}, bad: true},
		{name: "invalid query escape", set: map[string]string{"DATABASE_URL": "postgres://u:p@localhost/db?sslmode=%zz"}, bad: true},
		{name: "malformed additional query", set: map[string]string{"DATABASE_URL": "postgres://u:p@localhost/db?sslmode=disable&extra=%zz"}, bad: true},
		{name: "duplicate sslmode after malformed query", set: map[string]string{"DATABASE_URL": "postgres://u:p@localhost/db?sslmode=disable&extra=%zz&sslmode=require"}, bad: true},
		{name: "invalid scheme", set: map[string]string{"DATABASE_URL": "mysql://u:p@localhost/db?sslmode=disable"}, bad: true},
		{name: "missing credentials", set: map[string]string{"DATABASE_URL": "postgres://localhost/db?sslmode=disable"}, bad: true},
		{name: "invalid port", set: map[string]string{"TENDO_LISTEN_ADDR": ":65536"}, bad: true},
		{name: "invalid listen", set: map[string]string{"TENDO_LISTEN_ADDR": "localhost"}, bad: true},
		{name: "timeout plain seconds", set: map[string]string{"TENDO_DB_TIMEOUT": "5"}},
		{name: "timeout overflow", set: map[string]string{"TENDO_DB_TIMEOUT": "9223372036854775807h"}, bad: true},
		{name: "timeout over max", set: map[string]string{"TENDO_SHUTDOWN_TIMEOUT": "61s"}, bad: true},
		{name: "empty public URL", set: map[string]string{"TENDO_PUBLIC_URL": ""}, bad: true},
		{name: "missing public URL variable", unsetPublicURL: true, bad: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			values := make(map[string]string, len(base)+len(tc.set))
			for k, v := range base {
				values[k] = v
			}
			for k, v := range tc.set {
				values[k] = v
			}
			if tc.unsetPublicURL {
				delete(values, "TENDO_PUBLIC_URL")
			}
			cfg, err := LoadFrom(func(k string) (string, bool) { v, ok := values[k]; return v, ok })
			if tc.bad {
				if err == nil {
					t.Fatal("expected invalid configuration")
				}
				if strings.Contains(err.Error(), "pass") {
					t.Fatal("error leaked database credentials")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if cfg.ListenAddr == "" || cfg.DatabaseURL == "" || cfg.PublicURL == "" {
				t.Fatalf("missing configuration: %+v", cfg)
			}
			if tc.name == "defaults" && (cfg.ListenAddr != ":8080" || cfg.DBTimeout != 2*time.Second || cfg.ShutdownTimeout != 10*time.Second) {
				t.Fatalf("unexpected defaults: %+v", cfg)
			}
			if tc.name == "timeout plain seconds" && cfg.DBTimeout != 5*time.Second {
				t.Fatalf("timeout=%s", cfg.DBTimeout)
			}
		})
	}
}

// TestResolveRuntimeDatabaseURL pins the operator CLI path: the runtime URL gets
// the file password injected, and a missing or empty DATABASE_URL is refused.
func TestResolveRuntimeDatabaseURL(t *testing.T) {
	path := filepath.Join(t.TempDir(), "db-password")
	if err := os.WriteFile(path, []byte("cli-file-secret\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := ResolveRuntimeDatabaseURL(lookupFrom(map[string]string{
		"DATABASE_URL":                 "postgres://tendo@db.internal:5432/tendo?sslmode=verify-full",
		"TENDO_DATABASE_PASSWORD_FILE": path,
	}))
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := pgxpool.ParseConfig(got)
	if err != nil || cfg.ConnConfig.Password != "cli-file-secret" {
		t.Fatalf("resolved URL password not injected: err=%v", err)
	}
	if _, err := ResolveRuntimeDatabaseURL(lookupFrom(map[string]string{"DATABASE_URL": ""})); err == nil || err.Error() != "DATABASE_URL is required" {
		t.Fatalf("empty DATABASE_URL err=%v", err)
	}
}

// TestLoadFromCredentialFiles covers the *_FILE sources for the runtime and
// admin database passwords and the setup token. Each file content is written to
// a temporary file whose path is the variable value. Error cases must never
// echo the sentinel secrets, and every resolved database URL must be accepted by
// pgx with its password and sslmode intact.
func TestLoadFromCredentialFiles(t *testing.T) {
	const (
		runtimeBase = "postgres://tendo@db.internal:5432/tendo?sslmode=verify-full"
		adminBase   = "postgres://tendo_admin@db.internal:5432/tendo?sslmode=verify-full"
		setupToken  = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
		dbPwErr     = "TENDO_DATABASE_PASSWORD_FILE must be readable, nonempty and at most 4096 bytes"
		adminPwErr  = "TENDO_DATABASE_ADMIN_PASSWORD_FILE must be readable, nonempty and at most 4096 bytes"
		setupErr    = "TENDO_SETUP_TOKEN_FILE must be readable and at most 4096 bytes"
		canonical   = "TENDO_SETUP_TOKEN must be canonical standard base64 encoding of 32 bytes"
		sameTarget  = "TENDO_DATABASE_ADMIN_URL must target the same host, port and database as DATABASE_URL"
		sameUser    = "TENDO_DATABASE_ADMIN_URL must use a different user than DATABASE_URL"
		adminFile   = "TENDO_DATABASE_ADMIN_PASSWORD_FILE"
		dbFile      = "TENDO_DATABASE_PASSWORD_FILE"
		setupFile   = "TENDO_SETUP_TOKEN_FILE"
	)
	for _, tc := range []struct {
		name                                                   string
		set                                                    map[string]string
		files                                                  map[string]string
		wantErr                                                string
		wantRuntimePassword, wantAdminPassword, wantSetupToken string
	}{
		{name: "database password file", files: map[string]string{dbFile: "p@ss:w/rd%41\n"}, wantRuntimePassword: "p@ss:w/rd%41"},
		{name: "passwordless runtime URL beside admin URL without password source", set: map[string]string{"DATABASE_URL": "postgres://tendo@db.internal:5432/tendo?sslmode=verify-full", "TENDO_DATABASE_ADMIN_URL": "postgres://tendo_admin:admin-secret@db.internal:5432/tendo?sslmode=verify-full"}, wantErr: "DATABASE_URL has no password: set TENDO_DATABASE_PASSWORD in .env or use secret-file mode (TENDO_SECRETS_DIR)"},
		{name: "passwordless admin URL without password file", set: map[string]string{"TENDO_DATABASE_ADMIN_URL": adminBase}, wantErr: "TENDO_DATABASE_ADMIN_URL has no password: set POSTGRES_PASSWORD in .env or use secret-file mode (TENDO_SECRETS_DIR)"},
		{name: "passwordless runtime URL with file and passwordless admin file", set: map[string]string{"DATABASE_URL": runtimeBase, "TENDO_DATABASE_ADMIN_URL": adminBase}, files: map[string]string{dbFile: "runtime-file-pw\n", adminFile: "admin-file-pw\n"}, wantRuntimePassword: "runtime-file-pw", wantAdminPassword: "admin-file-pw"},
		{name: "database password file keeps carriage return", files: map[string]string{dbFile: "pass\r\n"}, wantRuntimePassword: "pass\r"},
		{name: "database password file at size bound", files: map[string]string{dbFile: strings.Repeat("a", 4096)}, wantRuntimePassword: strings.Repeat("a", 4096)},
		{name: "database password file over size bound", files: map[string]string{dbFile: strings.Repeat("file-secret", 410)}, wantErr: dbPwErr},
		{name: "database password file empty after stripping", files: map[string]string{dbFile: "\n\n"}, wantErr: dbPwErr},
		{name: "database password file unreadable", set: map[string]string{dbFile: "/nonexistent/db-password"}, wantErr: dbPwErr},
		{name: "database password file conflicts with inline password", set: map[string]string{"DATABASE_URL": "postgres://tendo:inline-secret@db.internal:5432/tendo?sslmode=verify-full"}, files: map[string]string{dbFile: "file-secret\n"}, wantErr: "DATABASE_URL must not contain a password when TENDO_DATABASE_PASSWORD_FILE is set"},
		{name: "empty database password file path keeps inline password", set: map[string]string{"DATABASE_URL": "postgres://tendo:inline-secret@db.internal:5432/tendo?sslmode=verify-full", dbFile: ""}, wantRuntimePassword: "inline-secret"},
		{name: "admin password file", set: map[string]string{"TENDO_DATABASE_ADMIN_URL": adminBase}, files: map[string]string{adminFile: "admin@p:w/d\n"}, wantAdminPassword: "admin@p:w/d"},
		{name: "admin password file without admin URL", files: map[string]string{adminFile: "file-secret\n"}, wantErr: "TENDO_DATABASE_ADMIN_PASSWORD_FILE requires TENDO_DATABASE_ADMIN_URL"},
		{name: "admin password file conflicts with inline password", set: map[string]string{"TENDO_DATABASE_ADMIN_URL": "postgres://tendo_admin:inline-secret@db.internal:5432/tendo?sslmode=verify-full"}, files: map[string]string{adminFile: "file-secret\n"}, wantErr: "TENDO_DATABASE_ADMIN_URL must not contain a password when TENDO_DATABASE_ADMIN_PASSWORD_FILE is set"},
		{name: "admin password file same user", set: map[string]string{"TENDO_DATABASE_ADMIN_URL": runtimeBase}, files: map[string]string{adminFile: "file-secret\n"}, wantErr: sameUser},
		{name: "admin password file different database", set: map[string]string{"TENDO_DATABASE_ADMIN_URL": "postgres://tendo_admin@db.internal:5432/other?sslmode=verify-full"}, files: map[string]string{adminFile: "file-secret\n"}, wantErr: sameTarget},
		{name: "admin password file empty after stripping", set: map[string]string{"TENDO_DATABASE_ADMIN_URL": adminBase}, files: map[string]string{adminFile: "\n"}, wantErr: adminPwErr},
		{name: "admin password file unreadable", set: map[string]string{"TENDO_DATABASE_ADMIN_URL": adminBase, adminFile: "/nonexistent/admin-password"}, wantErr: adminPwErr},
		{name: "setup token file", files: map[string]string{setupFile: setupToken + "\n"}, wantSetupToken: setupToken},
		{name: "setup token file empty after stripping disables setup", files: map[string]string{setupFile: "\n"}},
		{name: "empty setup token file path keeps inline token", set: map[string]string{"TENDO_SETUP_TOKEN": setupToken, setupFile: ""}, wantSetupToken: setupToken},
		{name: "setup token file conflicts with inline token", set: map[string]string{"TENDO_SETUP_TOKEN": setupToken}, files: map[string]string{setupFile: setupToken + "\n"}, wantErr: "set only one of TENDO_SETUP_TOKEN and TENDO_SETUP_TOKEN_FILE"},
		{name: "setup token file invalid content", files: map[string]string{setupFile: "not-base64-file-secret\n"}, wantErr: canonical},
		{name: "setup token file keeps carriage return", files: map[string]string{setupFile: setupToken + "\r\n"}, wantErr: canonical},
		{name: "setup token file over size bound", files: map[string]string{setupFile: strings.Repeat("file-secret", 410)}, wantErr: setupErr},
		{name: "setup token file unreadable", set: map[string]string{setupFile: "/nonexistent/setup-token"}, wantErr: setupErr},
	} {
		t.Run(tc.name, func(t *testing.T) {
			values := map[string]string{"DATABASE_URL": runtimeBase, "TENDO_PUBLIC_URL": "https://tendo.test"}
			for k, v := range tc.set {
				values[k] = v
			}
			files, wantRuntimePassword := tc.files, tc.wantRuntimePassword
			// An admin URL requires a runtime password source. Rows that exercise only the admin
			// side get a runtime password file injected here; rows that set DATABASE_URL or a
			// runtime password source themselves keep exactly their own inputs.
			_, adminFromSet := tc.set["TENDO_DATABASE_ADMIN_URL"]
			_, adminFromFile := tc.files[adminFile]
			_, setsDatabaseURL := tc.set["DATABASE_URL"]
			_, setsDatabaseFile := tc.set[dbFile]
			_, fileDatabaseFile := tc.files[dbFile]
			if (adminFromSet || adminFromFile) && !setsDatabaseURL && !setsDatabaseFile && !fileDatabaseFile {
				files = map[string]string{dbFile: "injected-runtime-pw\n"}
				for k, v := range tc.files {
					files[k] = v
				}
				if wantRuntimePassword == "" {
					wantRuntimePassword = "injected-runtime-pw"
				}
			}
			dir := t.TempDir()
			for k, content := range files {
				path := filepath.Join(dir, strings.ToLower(k))
				if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
					t.Fatal(err)
				}
				values[k] = path
			}
			cfg, err := LoadFrom(lookupFrom(values))
			if tc.wantErr != "" {
				if err == nil || err.Error() != tc.wantErr {
					t.Fatalf("err=%v want %q", err, tc.wantErr)
				}
				for _, secret := range []string{"file-secret", "inline-secret"} {
					if strings.Contains(err.Error(), secret) {
						t.Fatalf("error leaked a secret value: %v", err)
					}
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			runtime, err := pgxpool.ParseConfig(cfg.DatabaseURL)
			if err != nil {
				t.Fatalf("pgx rejected the resolved DATABASE_URL: %v", err)
			}
			if runtime.ConnConfig.Password != wantRuntimePassword || runtime.ConnConfig.TLSConfig == nil {
				t.Fatalf("runtime password=%q tls=%v want password %q with sslmode preserved", runtime.ConnConfig.Password, runtime.ConnConfig.TLSConfig != nil, wantRuntimePassword)
			}
			if cfg.DatabaseAdminURL != "" {
				admin, err := pgxpool.ParseConfig(cfg.DatabaseAdminURL)
				if err != nil {
					t.Fatalf("pgx rejected the resolved TENDO_DATABASE_ADMIN_URL: %v", err)
				}
				if admin.ConnConfig.Password != tc.wantAdminPassword || admin.ConnConfig.TLSConfig == nil {
					t.Fatalf("admin password=%q want %q with sslmode preserved", admin.ConnConfig.Password, tc.wantAdminPassword)
				}
			}
			if cfg.SetupToken != tc.wantSetupToken {
				t.Fatalf("setup token=%q want %q", cfg.SetupToken, tc.wantSetupToken)
			}
		})
	}
}

func TestLoadRegistrationEnabled(t *testing.T) {
	base := map[string]string{"DATABASE_URL": "postgres://user:pass@localhost:5432/tendo?sslmode=verify-full", "TENDO_PUBLIC_URL": "https://tendo.test"}
	for _, tc := range []struct {
		name string
		set  map[string]string
		want bool
		bad  bool
	}{
		{name: "absent is closed"},
		{name: "empty is closed", set: map[string]string{"TENDO_REGISTRATION_ENABLED": ""}},
		{name: "explicit false is closed", set: map[string]string{"TENDO_REGISTRATION_ENABLED": "false"}},
		{name: "explicit true opens", set: map[string]string{"TENDO_REGISTRATION_ENABLED": "true"}, want: true},
		{name: "uppercase true rejected", set: map[string]string{"TENDO_REGISTRATION_ENABLED": "TRUE"}, bad: true},
		{name: "one rejected", set: map[string]string{"TENDO_REGISTRATION_ENABLED": "1"}, bad: true},
		{name: "yes rejected", set: map[string]string{"TENDO_REGISTRATION_ENABLED": "yes"}, bad: true},
		{name: "padded true rejected", set: map[string]string{"TENDO_REGISTRATION_ENABLED": " true"}, bad: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			values := map[string]string{}
			for k, v := range base {
				values[k] = v
			}
			for k, v := range tc.set {
				values[k] = v
			}
			cfg, err := LoadFrom(func(k string) (string, bool) { v, ok := values[k]; return v, ok })
			if tc.bad {
				if err == nil {
					t.Fatal("expected invalid TENDO_REGISTRATION_ENABLED")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if cfg.RegistrationEnabled != tc.want {
				t.Fatalf("RegistrationEnabled=%v want %v", cfg.RegistrationEnabled, tc.want)
			}
		})
	}
}
