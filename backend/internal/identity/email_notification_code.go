package identity

import (
	"crypto/rand"
	"math/big"
	"strings"
)

// Verification codes for the notification address (#841). The alphabet leaves
// out the look-alikes 0/O and 1/I/L, so a code can be read from a mail and typed
// back without guessing. Each symbol is drawn with crypto/rand.Int over the
// alphabet length, so no symbol is favoured.
const (
	emailNotificationCodeLength = 8
	emailNotificationAlphabet   = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
)

// newEmailNotificationCode returns a fresh code from crypto/rand.
func newEmailNotificationCode() (string, error) {
	out := make([]byte, emailNotificationCodeLength)
	size := big.NewInt(int64(len(emailNotificationAlphabet)))
	for i := range out {
		n, err := rand.Int(rand.Reader, size)
		if err != nil {
			return "", err
		}
		out[i] = emailNotificationAlphabet[n.Int64()]
	}
	return string(out), nil
}

// normalizeEmailNotificationCode upper-cases the typed code and drops spaces and
// hyphens, so "7kq2-m9xd" and "7KQ2M9XD" are the same entry.
func normalizeEmailNotificationCode(raw string) string {
	return strings.NewReplacer(" ", "", "-", "").Replace(strings.ToUpper(raw))
}

// emailNotificationCodeDigest is the stored digest of one code. The input is
// domain-separated and binds the code to the account and the destination, so a
// digest cannot be replayed for another account or address.
func (s *EmailNotificationService) emailNotificationCodeDigest(userID, address, code string) []byte {
	return s.algorithm.Sum([]byte("tendo.email-notification.v1\x00" + userID + "\x00" + address + "\x00" + code))
}
