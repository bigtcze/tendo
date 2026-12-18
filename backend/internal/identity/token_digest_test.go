package identity

import "crypto/sha256"

// sha256Digest is the expected stored form of a token under the default
// TENDO_TOKEN_DIGEST. The byte-slice form covers raw token bytes; the string
// form covers the plaintext token. Tests on the default path assert against
// it, so a regression to any other algorithm fails loudly.
func sha256Digest[T string | []byte](data T) []byte {
	sum := sha256.Sum256([]byte(data))
	return sum[:]
}
