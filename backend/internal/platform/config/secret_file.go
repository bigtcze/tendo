package config

import (
	"io"
	"os"
	"strings"
)

// maxSecretFileBytes bounds a *_FILE credential read so a wrong path cannot
// load an arbitrarily large file into memory.
const maxSecretFileBytes = 4096

// readSecretFile returns the content of an operator-managed secret file with
// trailing newline characters removed, exactly like the PostgreSQL image's
// $(< file) substitution, so one file can serve both the database container
// and the application. Other whitespace is preserved. It reports only success:
// callers name their own variable in the error, so neither the file content nor
// the error text can carry a secret.
func readSecretFile(path string) (string, bool) {
	f, err := os.Open(path) //nolint:gosec // G304: the path is the operator-configured *_FILE secret location, not request input
	if err != nil {
		return "", false
	}
	defer func() { _ = f.Close() }()
	b, err := io.ReadAll(io.LimitReader(f, maxSecretFileBytes+1))
	if err != nil || len(b) > maxSecretFileBytes {
		return "", false
	}
	return strings.TrimRight(string(b), "\n"), true
}
