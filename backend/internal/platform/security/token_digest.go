package security

import (
	"crypto/sha256"
	"crypto/sha3"
	"errors"
)

// TokenDigest selects the one-way function that turns an application token
// (session, invitation, password reset, OIDC flow and MCP secrets) into the
// value stored at rest. The zero value is SHA-256, the default. Protocol
// algorithms such as PKCE S256 and SCRAM, and non-secret fingerprints, keep
// their fixed algorithms and do not use this type.
type TokenDigest int

const (
	// DigestSHA256 is FIPS 180-4 SHA-256, the default.
	DigestSHA256 TokenDigest = iota
	// DigestSHA3256 is FIPS 202 SHA3-256.
	DigestSHA3256
)

// The operator names are the only accepted values of TENDO_TOKEN_DIGEST.
const (
	tokenDigestSHA256Name  = "sha256"
	tokenDigestSHA3256Name = "sha3-256"
)

// ErrUnknownTokenDigest reports a name outside the accepted set. Its text never
// includes the name, so a configured value cannot leak into startup logs.
var ErrUnknownTokenDigest = errors.New("unknown token digest")

// ParseTokenDigest maps an operator name to its digest. Only the exact names
// are accepted: no case folding, no trimming and no aliases.
func ParseTokenDigest(name string) (TokenDigest, error) {
	switch name {
	case tokenDigestSHA256Name:
		return DigestSHA256, nil
	case tokenDigestSHA3256Name:
		return DigestSHA3256, nil
	}
	return DigestSHA256, ErrUnknownTokenDigest
}

// Sum returns the digest of data. Only ParseTokenDigest produces configured
// values, so an unknown value is a programming fault; it hashes with SHA-256,
// the zero value, rather than with an unvetted algorithm.
func (d TokenDigest) Sum(data []byte) []byte {
	if d == DigestSHA3256 {
		sum := sha3.Sum256(data)
		return sum[:]
	}
	sum := sha256.Sum256(data)
	return sum[:]
}
