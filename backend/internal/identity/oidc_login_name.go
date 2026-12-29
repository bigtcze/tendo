package identity

import (
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// maxLoginLength is the upper bound of loginPattern (setup.go).
const maxLoginLength = 64

// letterFolds maps lowercase letters that NFKD does not decompose to ASCII.
var letterFolds = map[rune]string{
	'ł': "l", 'ø': "o", 'đ': "d", 'ð': "d", 'ħ': "h", 'ı': "i",
	'ß': "ss", 'æ': "ae", 'œ': "oe", 'þ': "th",
}

// foldLoginPart folds one profile value to lowercase ASCII words separated by
// single dots. It reports false when the value contains "@" (after NFKD, so
// fullwidth forms are caught) or a letter or digit that cannot be folded to
// ASCII, so no partial login is ever produced from it.
func foldLoginPart(value string) (string, bool) {
	decomposed := norm.NFKD.String(value)
	if strings.Contains(decomposed, "@") {
		return "", false
	}
	var out strings.Builder
	for _, r := range strings.ToLower(decomposed) {
		switch {
		case unicode.Is(unicode.Mn, r), r == '\'', r == '’':
			// Combining marks are removed; apostrophes are dropped, not split.
		case (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9'):
			out.WriteRune(r)
		case letterFolds[r] != "":
			out.WriteString(letterFolds[r])
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			return "", false
		default:
			// Any other run of characters separates words: one dot.
			if s := out.String(); s != "" && s[len(s)-1] != '.' {
				out.WriteByte('.')
			}
		}
	}
	return strings.Trim(out.String(), "."), true
}

// LoginCandidate derives the base login for a new account from verified
// profile claims. Given and family name are used together; otherwise the name,
// then the preferred username. The first source that yields a usable login
// wins. It reports false when no source is usable, and the caller then uses a
// generated login. An email address is never a source.
func LoginCandidate(profile OIDCProfile) (string, bool) {
	if given, ok := foldLoginPart(profile.GivenName); ok && given != "" {
		if family, ok := foldLoginPart(profile.FamilyName); ok && family != "" {
			if login, ok := fitLogin(given + "." + family); ok {
				return login, true
			}
		}
	}
	for _, source := range []string{profile.Name, profile.PreferredUsername} {
		if folded, ok := foldLoginPart(source); ok {
			if login, ok := fitLogin(folded); ok {
				return login, true
			}
		}
	}
	return "", false
}

// fitLogin truncates a folded candidate to the login length and rejects any
// result that the login pattern would refuse.
func fitLogin(folded string) (string, bool) {
	if len(folded) > maxLoginLength {
		folded = strings.TrimRight(folded[:maxLoginLength], ".")
	}
	if !loginPattern.MatchString(folded) {
		return "", false
	}
	return folded, true
}

// LoginWithSuffix returns the collision candidate for suffix n (n >= 2), such
// as "sarka.novakova2". The base is truncated so the result stays within the
// login length.
func LoginWithSuffix(base string, n int) string {
	suffix := strconv.Itoa(n)
	head := base
	if limit := maxLoginLength - len(suffix); len(head) > limit {
		head = strings.TrimRight(head[:limit], ".")
	}
	return head + suffix
}

// IsLoginCandidate reports whether value satisfies loginPattern, the same rule
// the login_candidate CHECK in migration 038 enforces.
func IsLoginCandidate(value string) bool {
	return loginPattern.MatchString(value)
}
