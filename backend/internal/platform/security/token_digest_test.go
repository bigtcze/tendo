package security

import (
	"bytes"
	"encoding/hex"
	"errors"
	"testing"
)

// Known-answer vectors from FIPS 180-4 (SHA-256) and FIPS 202 (SHA3-256).
func TestTokenDigestKnownAnswers(t *testing.T) {
	for _, tc := range []struct {
		name   string
		digest TokenDigest
		input  string
		want   string
	}{
		{"sha256 abc", DigestSHA256, "abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"},
		{"sha256 empty", DigestSHA256, "", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"},
		{"sha3-256 abc", DigestSHA3256, "abc", "3a985da74fe225b2045c172d6bd390bd855f086e3e9d525b46bfe24511431532"},
		{"sha3-256 empty", DigestSHA3256, "", "a7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := hex.EncodeToString(tc.digest.Sum([]byte(tc.input))); got != tc.want {
				t.Fatalf("got %s want %s", got, tc.want)
			}
		})
	}
}

// The zero value is the default. A service that never receives a setting must
// keep producing the SHA-256 digest its stored rows already hold.
func TestTokenDigestZeroValueIsSHA256(t *testing.T) {
	var zero TokenDigest
	if zero != DigestSHA256 {
		t.Fatalf("zero value is %d, want DigestSHA256", zero)
	}
	if !bytes.Equal(zero.Sum([]byte("token")), DigestSHA256.Sum([]byte("token"))) {
		t.Fatal("zero value does not hash with SHA-256")
	}
}

func TestParseTokenDigestAcceptsOnlyExactNames(t *testing.T) {
	for name, want := range map[string]TokenDigest{"sha256": DigestSHA256, "sha3-256": DigestSHA3256} {
		got, err := ParseTokenDigest(name)
		if err != nil || got != want {
			t.Fatalf("ParseTokenDigest(%q) = %v, %v", name, got, err)
		}
	}
	for _, bad := range []string{"SHA256", "Sha3-256", " sha256", "sha256 ", "sha3_256", "sha3", "sha512", "md5", "blake2b", "sha-256"} {
		if _, err := ParseTokenDigest(bad); !errors.Is(err, ErrUnknownTokenDigest) {
			t.Fatalf("ParseTokenDigest(%q) err=%v, want ErrUnknownTokenDigest", bad, err)
		}
	}
}
