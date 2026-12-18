package config

import (
	"testing"

	"github.com/bigtcze/tendo/backend/internal/platform/security"
)

// TENDO_TOKEN_DIGEST: unset and empty select SHA-256; the two accepted names
// select their algorithm; anything else fails with a value-free message.
func TestLoadFromTokenDigest(t *testing.T) {
	base := map[string]string{"DATABASE_URL": validDatabaseURL, "TENDO_PUBLIC_URL": "https://tendo.test"}
	for _, tc := range []struct {
		name    string
		set     map[string]string
		want    security.TokenDigest
		wantErr string
	}{
		{name: "unset defaults to sha256", want: security.DigestSHA256},
		{name: "empty defaults to sha256", set: map[string]string{"TENDO_TOKEN_DIGEST": ""}, want: security.DigestSHA256},
		{name: "sha256", set: map[string]string{"TENDO_TOKEN_DIGEST": "sha256"}, want: security.DigestSHA256},
		{name: "sha3-256", set: map[string]string{"TENDO_TOKEN_DIGEST": "sha3-256"}, want: security.DigestSHA3256},
		{name: "uppercase refused", set: map[string]string{"TENDO_TOKEN_DIGEST": "SHA3-256"}, wantErr: "TENDO_TOKEN_DIGEST must be sha256 or sha3-256"},
		{name: "whitespace refused", set: map[string]string{"TENDO_TOKEN_DIGEST": " sha256"}, wantErr: "TENDO_TOKEN_DIGEST must be sha256 or sha3-256"},
		{name: "unknown refused", set: map[string]string{"TENDO_TOKEN_DIGEST": "md5"}, wantErr: "TENDO_TOKEN_DIGEST must be sha256 or sha3-256"},
		{name: "uppercase sha256 refused", set: map[string]string{"TENDO_TOKEN_DIGEST": "SHA256"}, wantErr: "TENDO_TOKEN_DIGEST must be sha256 or sha3-256"},
		{name: "underscore sha3 refused", set: map[string]string{"TENDO_TOKEN_DIGEST": "sha3_256"}, wantErr: "TENDO_TOKEN_DIGEST must be sha256 or sha3-256"},
		{name: "hyphenated sha-256 refused", set: map[string]string{"TENDO_TOKEN_DIGEST": "sha-256"}, wantErr: "TENDO_TOKEN_DIGEST must be sha256 or sha3-256"},
		{name: "trailing space refused", set: map[string]string{"TENDO_TOKEN_DIGEST": "sha256 "}, wantErr: "TENDO_TOKEN_DIGEST must be sha256 or sha3-256"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg, err := LoadFrom(lookupFrom(merge(base, tc.set)))
			if tc.wantErr != "" {
				if err == nil || err.Error() != tc.wantErr {
					t.Fatalf("err=%v want %q", err, tc.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if cfg.TokenDigest != tc.want {
				t.Fatalf("TokenDigest=%v want %v", cfg.TokenDigest, tc.want)
			}
		})
	}
}
