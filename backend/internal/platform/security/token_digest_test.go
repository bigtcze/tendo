package security

import (
	"encoding/hex"
	"testing"
)

// Known-answer vectors from FIPS 180-4 (SHA-256) and FIPS 202 (SHA3-256). The
// zero value row pins the default: an unset setting must hash as SHA-256.
func TestTokenDigestKnownAnswers(t *testing.T) {
	var zero TokenDigest
	for _, tc := range []struct {
		name   string
		digest TokenDigest
		input  string
		want   string
	}{
		{"zero value is sha256 abc", zero, "abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"},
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
