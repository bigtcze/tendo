package main

import (
	"bufio"
	"io"
	"os"
	"strings"
	"syscall"
	"testing"
	"time"
	"unsafe"
)

// ptyPair is a pseudo-terminal: the master is what the test types into and
// reads from, the slave is what the prompt sees as its stdin. Only the standard
// library is used, so no module requirement changes.
type ptyPair struct {
	master *os.File
	slave  *os.File
}

func openPTY(t *testing.T) ptyPair {
	t.Helper()
	master, err := os.OpenFile("/dev/ptmx", os.O_RDWR|syscall.O_NOCTTY, 0)
	if err != nil {
		t.Skipf("pseudo-terminals are unavailable: %v", err)
	}
	t.Cleanup(func() { _ = master.Close() })
	var n uint32
	if _, _, errno := syscall.Syscall(syscall.SYS_IOCTL, master.Fd(), syscall.TIOCGPTN, uintptr(unsafe.Pointer(&n))); errno != 0 { //nolint:gosec // G103: the ioctl writes a uint32 into a live local; x/sys is indirect only, so no go.mod change
		t.Fatalf("pty number: %v", errno)
	}
	var unlock int32
	if _, _, errno := syscall.Syscall(syscall.SYS_IOCTL, master.Fd(), syscall.TIOCSPTLCK, uintptr(unsafe.Pointer(&unlock))); errno != 0 { //nolint:gosec // G103: the ioctl reads an int32 from a live local; x/sys is indirect only, so no go.mod change
		t.Fatalf("pty unlock: %v", errno)
	}
	slave, err := os.OpenFile("/dev/pts/"+itoaUint(n), os.O_RDWR|syscall.O_NOCTTY, 0)
	if err != nil {
		t.Fatalf("open pty slave: %v", err)
	}
	t.Cleanup(func() { _ = slave.Close() })
	return ptyPair{master: master, slave: slave}
}

func itoaUint(n uint32) string {
	if n == 0 {
		return "0"
	}
	var b [10]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}

// termEchoOn reports whether the terminal currently echoes typed input, read
// straight from its termios so the check does not depend on the opaque state.
func termEchoOn(t *testing.T, f *os.File) bool {
	t.Helper()
	var tio syscall.Termios
	if _, _, errno := syscall.Syscall(syscall.SYS_IOCTL, f.Fd(), syscall.TCGETS, uintptr(unsafe.Pointer(&tio))); errno != 0 { //nolint:gosec // G103: the ioctl writes a Termios into a live local; x/sys is indirect only, so no go.mod change
		t.Fatalf("read terminal mode: %v", errno)
	}
	return tio.Lflag&syscall.ECHO != 0
}

// swapStdin makes the slave the process stdin and stderr for the duration of
// the test. The prompt reads os.Stdin and writes its labels to os.Stderr, which
// on an operator's terminal are the same device, so both point at the slave.
func swapStdin(t *testing.T, f *os.File) {
	t.Helper()
	previousIn, previousErr := os.Stdin, os.Stderr
	os.Stdin, os.Stderr = f, f
	t.Cleanup(func() { os.Stdin, os.Stderr = previousIn, previousErr })
}

// readUntil collects master output until the marker appears or the deadline
// passes. A short deadline keeps a hung prompt from hanging the test.
func readUntil(t *testing.T, master *os.File, marker string) string {
	t.Helper()
	type result struct {
		text string
		err  error
	}
	out := make(chan result, 1)
	go func() {
		var sb strings.Builder
		r := bufio.NewReader(master)
		buf := make([]byte, 256)
		for !strings.Contains(sb.String(), marker) {
			n, err := r.Read(buf)
			sb.Write(buf[:n])
			if err != nil {
				out <- result{sb.String(), err}
				return
			}
		}
		out <- result{sb.String(), nil}
	}()
	select {
	case res := <-out:
		if !strings.Contains(res.text, marker) {
			t.Fatalf("terminal output %q never showed %q (err=%v)", res.text, marker, res.err)
		}
		return res.text
	case <-time.After(10 * time.Second):
		t.Fatalf("timed out waiting for %q", marker)
		return ""
	}
}

// TestTerminalPasswordPromptReadsWithoutEcho: the prompt asks twice, the typed
// password is returned only when both entries match, and the terminal echo bit
// is off while the secret is read. Echo is restored afterwards.
func TestTerminalPasswordPromptReadsWithoutEcho(t *testing.T) {
	pty := openPTY(t)
	swapStdin(t, pty.slave)

	type outcome struct {
		password string
		err      error
	}
	done := make(chan outcome, 1)
	go func() {
		p, err := terminalPasswordPrompt()
		done <- outcome{p, err}
	}()
	readUntil(t, pty.master, "New password: ")
	if termEchoOn(t, pty.slave) {
		t.Fatal("terminal echoed while the secret is being read")
	}
	if _, err := pty.master.WriteString(operatorNewPassword + "\n"); err != nil {
		t.Fatal(err)
	}
	readUntil(t, pty.master, "Repeat new password: ")
	if _, err := pty.master.WriteString(operatorNewPassword + "\n"); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-done:
		if got.err != nil || got.password != operatorNewPassword {
			t.Fatalf("prompt returned %q err=%v, want the matching password", got.password, got.err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("prompt did not return after both entries")
	}
	if !termEchoOn(t, pty.slave) {
		t.Fatal("terminal echo stayed disabled after the prompt")
	}
}

// TestTerminalPasswordPromptRefusesMismatch: when the second entry differs, the
// prompt refuses with a fixed message and returns no password. Neither entry is
// echoed back on the operator's screen.
func TestTerminalPasswordPromptRefusesMismatch(t *testing.T) {
	pty := openPTY(t)
	swapStdin(t, pty.slave)

	type outcome struct {
		password string
		err      error
	}
	done := make(chan outcome, 1)
	go func() {
		p, err := terminalPasswordPrompt()
		done <- outcome{p, err}
	}()
	readUntil(t, pty.master, "New password: ")
	if _, err := pty.master.WriteString(operatorNewPassword + "\n"); err != nil {
		t.Fatal(err)
	}
	readUntil(t, pty.master, "Repeat new password: ")
	if _, err := pty.master.WriteString("a different password\n"); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-done:
		if got.err == nil || got.err.Error() != "passwords do not match" {
			t.Fatalf("mismatch err=%v, want passwords do not match", got.err)
		}
		if got.password != "" {
			t.Fatalf("mismatch returned a password: %q", got.password)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("prompt did not return after a mismatch")
	}
}

// TestTerminalPasswordPromptRefusesNonInteractiveStdin: a password piped into
// stdin is refused rather than read, so it can never be recorded by a shell
// pipeline. The refusal happens before any prompt is written.
func TestTerminalPasswordPromptRefusesNonInteractiveStdin(t *testing.T) {
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = r.Close(); _ = w.Close() })
	if _, err := io.WriteString(w, operatorNewPassword+"\n"); err != nil {
		t.Fatal(err)
	}
	swapStdin(t, r)

	password, err := terminalPasswordPrompt()
	if err == nil || err.Error() != "an interactive terminal is required" {
		t.Fatalf("pipe err=%v, want an interactive terminal refusal", err)
	}
	if password != "" {
		t.Fatalf("pipe supplied a password: %q", password)
	}
}
