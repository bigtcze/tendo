package main

import (
	"bufio"
	"io"
	"net"
	"strings"
	"sync"
	"testing"
)

// captureSMTP is a minimal in-process SMTP server for the reminder delivery
// test. It speaks plaintext only, which the real Sender supports for a local
// relay (SecurityNone). It records every accepted message and can reject RCPT
// or DATA with a fixed reply code.
type captureSMTP struct {
	ln net.Listener

	mu         sync.Mutex
	messages   []capturedMessage
	rejectRcpt int
	rejectData int
	commands   []string
}

type capturedMessage struct {
	From string
	To   []string
	Data []byte
}

// rejectNext makes the next RCPT or DATA fail with a 5xx reply. It is set before
// the sender connects, but the lock keeps it race-free regardless.
func (s *captureSMTP) rejectNext(stage string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if stage == "rcpt" {
		s.rejectRcpt = 1
		return
	}
	s.rejectData = 1
}

// startCaptureSMTP listens on 127.0.0.1 and serves until the test ends.
func startCaptureSMTP(t *testing.T) *captureSMTP {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	s := &captureSMTP{ln: ln}
	t.Cleanup(func() { _ = ln.Close() })
	go s.serve()
	return s
}

func (s *captureSMTP) port() int { return s.ln.Addr().(*net.TCPAddr).Port }

// accepted returns a copy of the messages the server accepted.
func (s *captureSMTP) accepted() []capturedMessage {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]capturedMessage(nil), s.messages...)
}

func (s *captureSMTP) serve() {
	for {
		conn, err := s.ln.Accept()
		if err != nil {
			return
		}
		go s.handle(conn)
	}
}

func (s *captureSMTP) handle(conn net.Conn) {
	defer conn.Close()
	r := bufio.NewReader(conn)
	write := func(line string) { _, _ = io.WriteString(conn, line+"\r\n") }
	write("220 capture ready")
	var cur capturedMessage
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		line = strings.TrimRight(line, "\r\n")
		s.record(line)
		verb := strings.ToUpper(line)
		switch {
		case strings.HasPrefix(verb, "EHLO"), strings.HasPrefix(verb, "HELO"):
			write("250 capture")
		case strings.HasPrefix(verb, "MAIL FROM:"):
			cur = capturedMessage{From: strings.TrimSpace(line[len("MAIL FROM:"):])}
			write("250 ok")
		case strings.HasPrefix(verb, "RCPT TO:"):
			if s.rejectReply(&s.rejectRcpt) {
				write("550 no such user")
				continue
			}
			cur.To = append(cur.To, strings.Trim(strings.TrimSpace(line[len("RCPT TO:"):]), "<>"))
			write("250 ok")
		case verb == "DATA":
			if s.rejectReply(&s.rejectData) {
				write("554 transaction failed")
				continue
			}
			write("354 go ahead")
			data, err := readDotBody(r)
			if err != nil {
				return
			}
			cur.Data = data
			s.mu.Lock()
			s.messages = append(s.messages, cur)
			s.mu.Unlock()
			cur = capturedMessage{}
			write("250 queued")
		case verb == "QUIT":
			write("221 bye")
			return
		default:
			write("502 not implemented")
		}
	}
}

// rejectReply consumes one pending forced rejection and reports whether to reject.
func (s *captureSMTP) rejectReply(counter *int) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if *counter > 0 {
		*counter--
		return true
	}
	return false
}

func (s *captureSMTP) record(line string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.commands = append(s.commands, line)
}

// readDotBody reads the message body up to the lone "." line and undoes dot-stuffing.
func readDotBody(r *bufio.Reader) ([]byte, error) {
	var b strings.Builder
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return nil, err
		}
		trimmed := strings.TrimRight(line, "\r\n")
		if trimmed == "." {
			return []byte(b.String()), nil
		}
		if strings.HasPrefix(trimmed, "..") {
			trimmed = trimmed[1:]
		}
		b.WriteString(trimmed + "\r\n")
	}
}
