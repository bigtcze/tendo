package identity

import "testing"

func TestValidPictureURLAcceptsOnlyStorableHTTPS(t *testing.T) {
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
