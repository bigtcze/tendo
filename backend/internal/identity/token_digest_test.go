package identity

import (
	"crypto/sha256"
	"crypto/sha3"
)

// sha256Digest is the expected stored form of a token under the default
// TENDO_TOKEN_DIGEST. The byte-slice form covers raw token bytes; the string
// form covers the plaintext token. Tests on the default path assert against
// it, so a regression to any other algorithm fails loudly.
func sha256Digest[T string | []byte](data T) []byte {
	sum := sha256.Sum256([]byte(data))
	return sum[:]
}

// sha3Digest is the expected stored form under TENDO_TOKEN_DIGEST=sha3-256.
func sha3Digest[T string | []byte](data T) []byte {
	sum := sha3.Sum256([]byte(data))
	return sum[:]
}
