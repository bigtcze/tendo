package identity

import (
	"strings"
	"testing"
)

func TestLoginCandidate(t *testing.T) {
	cases := []struct {
		name    string
		profile OIDCProfile
		want    string
		ok      bool
	}{
		{"given and family", OIDCProfile{GivenName: "Anna", FamilyName: "Novakova"}, "anna.novakova", true},
		{"czech diacritics fold", OIDCProfile{GivenName: "Šárka", FamilyName: "Nováková"}, "sarka.novakova", true},
		{"czech letters without decomposition", OIDCProfile{GivenName: "Łukasz", FamilyName: "Øvrebø"}, "lukasz.ovrebo", true},
		{"apostrophe is dropped", OIDCProfile{GivenName: "Jean", FamilyName: "O'Brien"}, "jean.obrien", true},
		{"space and hyphen separate", OIDCProfile{GivenName: "Anna Marie", FamilyName: "Smith-Jones"}, "anna.marie.smith.jones", true},
		{"given and family win over name", OIDCProfile{GivenName: "Anna", FamilyName: "Novak", Name: "Other Person"}, "anna.novak", true},
		{"given without family falls back to name", OIDCProfile{GivenName: "Anna", Name: "Anna Novak"}, "anna.novak", true},
		{"family without given falls back to name", OIDCProfile{FamilyName: "Novak", Name: "Anna Novak"}, "anna.novak", true},
		{"name when no parts", OIDCProfile{Name: "Šárka Nováková"}, "sarka.novakova", true},
		{"preferred username when no name", OIDCProfile{PreferredUsername: "anna_n"}, "anna.n", true},
		{"name unusable falls back to username", OIDCProfile{Name: "Анна Новак", PreferredUsername: "anna_n"}, "anna.n", true},
		{"cyrillic given name is unusable, name used", OIDCProfile{GivenName: "Анна", FamilyName: "Novak", Name: "Anna Novak"}, "anna.novak", true},
		{"email in given name is unusable", OIDCProfile{GivenName: "anna@example.test", FamilyName: "Novak"}, "", false},
		{"email-like name never derives", OIDCProfile{Name: "anna@example.test"}, "", false},
		{"email-like preferred username never derives", OIDCProfile{PreferredUsername: "anna@example.test"}, "", false},
		{"fullwidth at sign is caught after NFKD", OIDCProfile{Name: "anna＠example.test"}, "", false},
		{"email local part is not used", OIDCProfile{PreferredUsername: "anna.novak@example.test", Name: "Anna Novak"}, "anna.novak", true},
		{"cyrillic only is unusable", OIDCProfile{GivenName: "Анна", FamilyName: "Новак"}, "", false},
		{"cjk is unusable", OIDCProfile{Name: "山田太郎"}, "", false},
		{"too short is unusable", OIDCProfile{Name: "Al"}, "", false},
		{"missing claims", OIDCProfile{}, "", false},
		{"only separators", OIDCProfile{Name: " - . "}, "", false},
		{"digits are kept", OIDCProfile{GivenName: "Jan", FamilyName: "2nd"}, "jan.2nd", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, ok := LoginCandidate(tc.profile)
			if ok != tc.ok || got != tc.want {
				t.Fatalf("LoginCandidate(%+v) = %q, %v; want %q, %v", tc.profile, got, ok, tc.want, tc.ok)
			}
			if ok && !loginPattern.MatchString(got) {
				t.Fatalf("candidate %q violates loginPattern", got)
			}
		})
	}
}

func TestLoginCandidateTruncatesLongValues(t *testing.T) {
	long := strings.Repeat("a", 40) + " " + strings.Repeat("b", 40)
	got, ok := LoginCandidate(OIDCProfile{Name: long})
	if !ok || len(got) > maxLoginLength || strings.HasSuffix(got, ".") || !loginPattern.MatchString(got) {
		t.Fatalf("candidate=%q ok=%v", got, ok)
	}
}

func TestLoginWithSuffix(t *testing.T) {
	if got := LoginWithSuffix("sarka.novakova", 2); got != "sarka.novakova2" {
		t.Fatalf("got %q", got)
	}
	base := strings.Repeat("x", 63)
	got := LoginWithSuffix(base, 12)
	if len(got) > maxLoginLength || !strings.HasSuffix(got, "12") || !loginPattern.MatchString(got) {
		t.Fatalf("got %q (%d bytes)", got, len(got))
	}
}
