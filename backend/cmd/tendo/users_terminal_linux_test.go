package main

import (
	"io"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// This file is Linux-only by name: it opens a pseudo-terminal through /dev/ptmx
// and reads termios with Linux ioctls from x/sys/unix.

// ptyTimeout bounds every wait on the terminal, so a hung prompt fails the test
// instead of hanging it.
const ptyTimeout = 10 * time.Second

// ptyPair is a pseudo-terminal: the master is what the test types into and
// reads from, the slave is what the prompt sees as its stdin. The transcript is
// everything the master has received, which is what the operator would see.
type ptyPair struct {
	master     *os.File
	slave      *os.File
	transcript *ptyTranscript
}

// openPTY allocates a pseudo-terminal pair and starts recording its output.
// Failing to open one is a failure here, not a skip: the Linux test environment
// must provide a pty.
//
// Cleanup closes the slave first. Closing the slave is what ends the master's
// blocking read with EIO, so the reader goroutine exits. The reader is waited
// for after both files are closed, bounded by ptyTimeout, so no goroutine
// outlives the test on the success path.
func openPTY(t *testing.T) ptyPair {
	t.Helper()
	master, err := os.OpenFile("/dev/ptmx", os.O_RDWR|unix.O_NOCTTY, 0)
	if err != nil {
		t.Fatalf("open /dev/ptmx: %v", err)
	}
	n, err := unix.IoctlGetUint32(int(master.Fd()), unix.TIOCGPTN)
	if err != nil {
		_ = master.Close()
		t.Fatalf("pty number: %v", err)
	}
	if err := unix.IoctlSetPointerInt(int(master.Fd()), unix.TIOCSPTLCK, 0); err != nil {
		_ = master.Close()
		t.Fatalf("pty unlock: %v", err)
	}
	slave, err := os.OpenFile("/dev/pts/"+strconv.FormatUint(uint64(n), 10), os.O_RDWR|unix.O_NOCTTY, 0)
	if err != nil {
		_ = master.Close()
		t.Fatalf("open pty slave: %v", err)
	}

	tr := &ptyTranscript{}
	done := make(chan struct{})
	go func() {
		defer close(done)
		buf := make([]byte, 256)
		for {
			n, err := master.Read(buf)
			if n > 0 {
				tr.mu.Lock()
				tr.text.Write(buf[:n])
				tr.mu.Unlock()
			}
			if err != nil {
				return
			}
		}
	}()
	t.Cleanup(func() {
		// startPrompt releases any blocked prompt before this cleanup runs.
		_ = slave.Close()
		_ = master.Close()
		select {
		case <-done:
		case <-time.After(ptyTimeout):
			t.Error("pty reader did not exit after the terminal closed")
		}
	})
	return ptyPair{master: master, slave: slave, transcript: tr}
}

// ptyTranscript is the operator-visible output received on the master.
type ptyTranscript struct {
	mu   sync.Mutex
	text strings.Builder
}

func (tr *ptyTranscript) String() string {
	tr.mu.Lock()
	defer tr.mu.Unlock()
	return tr.text.String()
}

// waitForCount returns once the transcript holds at least n occurrences of
// substr, failing after ptyTimeout. It polls until the transcript has at least
// n occurrences, so a later exact check sees that output already written.
func (tr *ptyTranscript) waitForCount(t *testing.T, substr string, n int) {
	t.Helper()
	deadline := time.Now().Add(ptyTimeout)
	for strings.Count(tr.String(), substr) < n {
		if time.Now().After(deadline) {
			t.Fatalf("transcript has %d of %d %q before the deadline: %q", strings.Count(tr.String(), substr), n, substr, tr.String())
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// termEchoOn reports whether the terminal currently echoes typed input.
func termEchoOn(t *testing.T, f *os.File) bool {
	t.Helper()
	tio, err := unix.IoctlGetTermios(int(f.Fd()), unix.TCGETS)
	if err != nil {
		t.Fatalf("read terminal mode: %v", err)
	}
	return tio.Lflag&unix.ECHO != 0
}

// waitForEchoOff polls until the terminal stops echoing, bounded by ptyTimeout.
// The prompt writes its label before the password reader clears echo, so the
// test waits for that transition instead of sampling once. Each secret is typed
// only after echo is off, so the typed bytes are the ones checked for echo.
func waitForEchoOff(t *testing.T, f *os.File) {
	t.Helper()
	deadline := time.Now().Add(ptyTimeout)
	for termEchoOn(t, f) {
		if time.Now().After(deadline) {
			t.Fatal("terminal still echoes after the prompt label")
		}
		time.Sleep(5 * time.Millisecond)
	}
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

// promptResult carries the prompt's return values across goroutines.
type promptResult struct {
	password string
	err      error
}

// startPrompt swaps the process stdin and stderr to the pty, starts the
// production prompt in the background, and returns its result channel. The
// cleanup it registers releases a prompt still blocked by a failed assertion and
// waits for it to return. Cleanups run last-in-first-out, so that wait finishes
// before swapStdin restores the globals, and before openPTY closes the pty.
func startPrompt(t *testing.T, pty ptyPair) <-chan promptResult {
	t.Helper()
	swapStdin(t, pty.slave)
	done := make(chan promptResult, 1)
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		p, err := terminalPasswordPrompt()
		done <- promptResult{p, err}
	}()
	t.Cleanup(func() {
		// Two newlines release any pending password read. On the success path the
		// prompt has already returned, so the write is harmless and the wait is
		// immediate.
		_, _ = pty.master.WriteString("\n\n")
		select {
		case <-finished:
		case <-time.After(ptyTimeout):
			t.Error("password prompt did not return after its input was released")
		}
	})
	return done
}

// awaitPrompt returns the prompt's result or fails after ptyTimeout.
func awaitPrompt(t *testing.T, done <-chan promptResult) promptResult {
	t.Helper()
	select {
	case got := <-done:
		return got
	case <-time.After(ptyTimeout):
		t.Fatal("prompt did not return")
		return promptResult{}
	}
}

// typeEntry waits for the prompt label, then types one entry once echo is off.
func typeEntry(t *testing.T, pty ptyPair, label, entry string) {
	t.Helper()
	pty.transcript.waitForCount(t, label, 1)
	waitForEchoOff(t, pty.slave)
	if _, err := pty.master.WriteString(entry + "\n"); err != nil {
		t.Fatal(err)
	}
}

// TestTerminalPasswordPromptReadsWithoutEcho: the prompt asks twice, the typed
// password is returned only when both entries match, the terminal has echo off
// while each secret is typed, the typed secret never appears on the operator's
// screen, and echo is restored afterwards.
func TestTerminalPasswordPromptReadsWithoutEcho(t *testing.T) {
	pty := openPTY(t)
	done := startPrompt(t, pty)

	typeEntry(t, pty, "New password: ", operatorNewPassword)
	typeEntry(t, pty, "Repeat new password: ", operatorNewPassword)

	if got := awaitPrompt(t, done); got.err != nil || got.password != operatorNewPassword {
		t.Fatalf("prompt returned %q err=%v, want the matching password", got.password, got.err)
	}
	if !termEchoOn(t, pty.slave) {
		t.Fatal("terminal echo stayed disabled after the prompt")
	}
	// The prompt writes one newline after each entry (ECHONL is off, so the typed
	// newline itself is not echoed). Wait until both are in the transcript, so
	// the check covers the whole exchange.
	pty.transcript.waitForCount(t, "\n", 2)
	if transcript := pty.transcript.String(); strings.Contains(transcript, operatorNewPassword) {
		t.Fatalf("typed password was echoed to the terminal: %q", transcript)
	}
}

// TestTerminalPasswordPromptRefusesMismatch: when the second entry differs, the
// prompt refuses with a fixed message and returns no password, and the operator
// screen never shows either typed entry.
func TestTerminalPasswordPromptRefusesMismatch(t *testing.T) {
	const second = "a different password"
	pty := openPTY(t)
	done := startPrompt(t, pty)

	typeEntry(t, pty, "New password: ", operatorNewPassword)
	typeEntry(t, pty, "Repeat new password: ", second)

	got := awaitPrompt(t, done)
	if got.err == nil || got.err.Error() != "passwords do not match" {
		t.Fatalf("mismatch err=%v, want passwords do not match", got.err)
	}
	if got.password != "" {
		t.Fatalf("mismatch returned a password: %q", got.password)
	}
	pty.transcript.waitForCount(t, "\n", 2)
	transcript := pty.transcript.String()
	for _, typed := range []string{operatorNewPassword, second} {
		if strings.Contains(transcript, typed) {
			t.Fatalf("typed entry %q was echoed to the terminal", typed)
		}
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
