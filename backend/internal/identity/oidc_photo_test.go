package identity

import (
	"strings"
	"testing"
)

func TestValidPictureURLAcceptsHTTPSAndHTTPWhenAllowed(t *testing.T) {
	cases := []struct {
		name      string
		raw       string
		allowHTTP bool
		want      bool
	}{
		{"https", "https://cdn.example.com/a.png", false, true},
		{"http refused by default", "http://cdn.example.com/a.png", false, false},
		{"http allowed when origin is http", "http://cdn.example.com/a.png", true, true},
		{"userinfo", "https://user:pw@cdn.example.com/a.png", false, false},
		{"fragment", "https://cdn.example.com/a.png#x", false, false},
		{"no host", "https:///a.png", false, false},
		{"relative", "/a.png", false, false},
		{"other scheme", "ftp://cdn.example.com/a.png", false, false},
		{"empty", "", false, false},
		{"over 2048 bytes", "https://cdn.example.com/" + longPath(2048), false, false},
		{"exactly 2048 bytes", "https://cdn.example.com/" + longPath(2048-len("https://cdn.example.com/")), false, true},
		{"over 2048 bytes but under 2048 runes", "https://cdn.example.com/" + strings.Repeat("é", 1100), false, false},
		{"NUL byte", "https://cdn.example.com/a\x00.png", false, false},
		{"invalid UTF-8", "https://cdn.example.com/\xff.png", false, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ValidPictureURL(tc.raw, tc.allowHTTP); got != tc.want {
				t.Fatalf("ValidPictureURL(%q, %v) = %v, want %v", tc.raw, tc.allowHTTP, got, tc.want)
			}
		})
	}
}

func longPath(n int) string {
	b := make([]byte, n)
	for i := range b {
		b[i] = 'a'
	}
	return string(b)
}
