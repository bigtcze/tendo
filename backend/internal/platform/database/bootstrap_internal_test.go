package database

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// TestRuntimeRolePassword pins the credential contract the bootstrap accepts:
// only the fixed serving role, only with a password, and never by returning
// the password in an error.
func TestRuntimeRolePassword(t *testing.T) {
	for _, tc := range []struct {
		name    string
		url     string
		want    string
		wantErr string
	}{
		{name: "valid", url: "postgres://tendo:secret@db.internal:5432/tendo?sslmode=disable", want: "secret"},
		{name: "escaped password", url: "postgres://tendo:p%40ss%2Fword@db.internal:5432/tendo?sslmode=disable", want: "p@ss/word"},
		{
			name:    "other role",
			url:     "postgres://tendo_r_1:secret@db.internal:5432/tendo?sslmode=disable",
			wantErr: "DATABASE_URL must connect as role tendo when TENDO_DATABASE_ADMIN_URL is set",
		},
		{
			name:    "missing password",
			url:     "postgres://tendo@db.internal:5432/tendo?sslmode=disable",
			wantErr: "DATABASE_URL must include the role tendo password when TENDO_DATABASE_ADMIN_URL is set",
		},
		{
			name:    "invalid URL",
			url:     "::not-a-url",
			wantErr: "DATABASE_URL must connect as role tendo when TENDO_DATABASE_ADMIN_URL is set",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			password, err := runtimeRolePassword(tc.url)
			if tc.wantErr != "" {
				if err == nil || err.Error() != tc.wantErr {
					t.Fatalf("err=%v want %q", err, tc.wantErr)
				}
				if password != "" {
					t.Fatalf("password returned with error: %q", password)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if password != tc.want {
				t.Fatalf("password=%q want %q", password, tc.want)
			}
		})
	}
}

// TestRuntimeRoleCreateStatementQuotesServerSide runs the real statement
// builder against PostgreSQL. The integration harness cannot create roles, so
// this pins the creation SQL itself: it must be accepted by the server (format
// parameters need explicit types) and must quote a hostile value literally. In
// production the value is a SCRAM verifier, never the password.
func TestRuntimeRoleCreateStatementQuotesServerSide(t *testing.T) {
	raw := os.Getenv("TEST_DATABASE_ADMIN_URL")
	if raw == "" {
		if os.Getenv("TEST_DATABASE_URL") == "" {
			t.Skip("real PostgreSQL integration environment is not configured")
		}
		t.Fatal("TEST_DATABASE_ADMIN_URL is required for real PostgreSQL bootstrap tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	pool, err := pgxpool.New(ctx, raw)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	value := `it's a "pass"; DROP ROLE x; -- \`
	statement, err := runtimeRoleCreateStatement(ctx, pool, value)
	if err != nil {
		t.Fatalf("build create statement: %v", err)
	}
	want := `CREATE ROLE tendo LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD E'it''s a "pass"; DROP ROLE x; -- \\'`
	if statement != want {
		t.Fatalf("create statement:\n got %s\nwant %s", statement, want)
	}
}

// TestScramSHA256VerifierMatchesPostgreSQL pins the verifier format against
// verifiers PostgreSQL 18 itself stored for the same passwords and salts
// (CREATE ROLE … PASSWORD with password_encryption scram-sha-256).
func TestScramSHA256VerifierMatchesPostgreSQL(t *testing.T) {
	for _, tc := range []struct{ password, want string }{
		{"pencil", "SCRAM-SHA-256$4096:3jEthcuZkSqFiFT8gj7UPQ==$8iLXpnA8yXzwbnZy4y0R13GVU7kQluCHMy9vfZZiUkM=:yGCfaRjNpEczfOoYtlg0+dukJS6gwa6M6iTknzqQaGY="},
		{
			"0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a69788796a5b4c3d2e1f0",
			"SCRAM-SHA-256$4096:QzRXa7rQ0J4ghWExktP+hQ==$vGO0YIA2SZB0OshwZgfIhWRiVfyUEX5hvGk7+kb3ePY=:I4lrG6R5mrXvnB6SjSVoEAX7KEEovtVB1rM+9RelQZY=",
		},
		{`it's "p"; -- \ ~`, "SCRAM-SHA-256$4096:xz61KxpFaHKyp2RF7xTYGw==$N8yvi35jsWsVNxhIa7J5Ew+ZrlGDs+I0xr3XhMXXvQI=:EdSUH7rkaMk2/w6PFCj9InwmgtckeY2d80oAi6IkWQo="},
	} {
		salt, err := base64.StdEncoding.DecodeString(strings.Split(strings.Split(tc.want, ":")[1], "$")[0])
		if err != nil {
			t.Fatal(err)
		}
		got, err := scramSHA256Verifier(tc.password, salt, 4096)
		if err != nil || got != tc.want {
			t.Fatalf("verifier for %q:\n got %s %v\nwant %s", tc.password, got, err, tc.want)
		}
	}
}

// TestRuntimeRoleVerifierRefusesNonASCIIAndSaltsFreshly: PostgreSQL and libpq
// normalize a non-ASCII password with SASLprep and pgx with PRECIS, so no one
// verifier serves both and the role is not created. Two verifiers for one
// password differ in salt.
func TestRuntimeRoleVerifierRefusesNonASCIIAndSaltsFreshly(t *testing.T) {
	for _, password := range []string{"pässword", "Ⅸ", "a\x00b", "\uFF21"} {
		if v, err := runtimeRoleVerifier(password); !errors.Is(err, errRuntimeRolePasswordNotASCII) || v != "" || strings.Contains(err.Error(), password) {
			t.Fatalf("runtimeRoleVerifier(%q) = %q, %v; want the ASCII refusal without the password", password, v, err)
		}
	}
	first, err := runtimeRoleVerifier("secret")
	if err != nil {
		t.Fatal(err)
	}
	second, err := runtimeRoleVerifier("secret")
	if err != nil {
		t.Fatal(err)
	}
	if first == second || !strings.HasPrefix(first, "SCRAM-SHA-256$4096:") {
		t.Fatalf("verifiers %q and %q; want distinct SCRAM-SHA-256 verifiers", first, second)
	}
	salt, err := base64.StdEncoding.DecodeString(strings.Split(strings.TrimPrefix(first, "SCRAM-SHA-256$4096:"), "$")[0])
	if err != nil || len(salt) != 16 {
		t.Fatalf("verifier %q: salt %x, %v; want 16 random bytes", first, salt, err)
	}
}

// recordingRoleCreator answers the format() query like PostgreSQL would for
// these arguments and records every statement and argument sent.
type recordingRoleCreator struct{ sent []string }

type formatRow struct{ statement string }

func (r formatRow) Scan(dest ...any) error {
	*dest[0].(*string) = r.statement
	return nil
}

func (c *recordingRoleCreator) QueryRow(_ context.Context, sql string, args ...any) pgx.Row {
	c.sent = append(c.sent, sql)
	for _, arg := range args {
		c.sent = append(c.sent, fmt.Sprint(arg))
	}
	return formatRow{statement: fmt.Sprintf("CREATE ROLE %s PASSWORD '%s'", args[0], args[1])}
}

func (c *recordingRoleCreator) Exec(_ context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	c.sent = append(c.sent, sql)
	for _, arg := range args {
		c.sent = append(c.sent, fmt.Sprint(arg))
	}
	return pgconn.CommandTag{}, nil
}

// TestCreateRuntimeRoleNeverSendsThePassword: nothing sent to PostgreSQL while
// creating the role contains the password, so a failed or logged statement
// cannot expose it (#458 A3). The role gets a SCRAM verifier instead.
func TestCreateRuntimeRoleNeverSendsThePassword(t *testing.T) {
	const password = "0f1e2d3c4b5a69788796a5b4c3d2e1f0"
	creator := &recordingRoleCreator{}
	if err := createRuntimeRole(context.Background(), creator, password); err != nil {
		t.Fatal(err)
	}
	executed := ""
	for _, sent := range creator.sent {
		if strings.Contains(sent, password) {
			t.Fatalf("sent to PostgreSQL: %q; contains the password", sent)
		}
		if strings.HasPrefix(sent, "CREATE ROLE") {
			executed = sent
		}
	}
	if !strings.Contains(executed, "PASSWORD 'SCRAM-SHA-256$4096:") {
		t.Fatalf("executed %q; want a SCRAM-SHA-256 verifier", executed)
	}
}
