package email

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net/mail"
	"net/textproto"
	"strings"
	"time"
	"unicode/utf8"
)

// Header length limits. An encoded word is at most maxEncodedWord bytes, so a
// header line with its field name stays within the 78-character recommendation
// of RFC 5322. maxPlainPhrase bounds a display name left unencoded.
const (
	maxEncodedWord = 60
	maxPlainPhrase = 40
)

// MaxAddressBytes is the longest address an SMTP path can carry (RFC 5321).
const MaxAddressBytes = 254

// Message is one outgoing message. Text and HTML are the two alternatives of
// the body. Subject is plain text; it is encoded for the header by buildMessage.
type Message struct {
	To      string
	Subject string
	Text    string
	HTML    string
}

// buildMessage renders the complete RFC 5322 message: the headers, then a
// multipart/alternative body with the plain-text part first. Every header value
// is validated or encoded here, so no caller string can add a header line.
func buildMessage(s SMTPSettings, msg Message, now time.Time) ([]byte, error) {
	to, err := singleAddress(msg.To)
	if err != nil {
		return nil, err
	}
	subject, err := encodeSubject(msg.Subject)
	if err != nil {
		return nil, err
	}
	from := fromHeader(s.FromName, s.FromAddress)
	messageID, err := newMessageID(s.FromAddress)
	if err != nil {
		return nil, err
	}

	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	if err := writeAlternativePart(mw, "text/plain", msg.Text); err != nil {
		return nil, err
	}
	if err := writeAlternativePart(mw, "text/html", msg.HTML); err != nil {
		return nil, err
	}
	if err := mw.Close(); err != nil {
		return nil, err
	}
	contentType := mime.FormatMediaType("multipart/alternative", map[string]string{"boundary": mw.Boundary()})

	var out bytes.Buffer
	writeHeader(&out, "From", from)
	writeHeader(&out, "To", to)
	writeHeader(&out, "Subject", subject)
	writeHeader(&out, "Date", now.Format(time.RFC1123Z))
	writeHeader(&out, "Message-ID", messageID)
	writeHeader(&out, "MIME-Version", "1.0")
	writeHeader(&out, "Auto-Submitted", "auto-generated")
	writeHeader(&out, "Content-Type", contentType)
	out.WriteString("\r\n")
	out.Write(body.Bytes())
	return out.Bytes(), nil
}

// singleAddress accepts one bare ASCII address, the form a single-recipient
// envelope needs. Display names, lists and comments are refused.
func singleAddress(raw string) (string, error) {
	if !isASCII(raw) || len(raw) > MaxAddressBytes {
		return "", errors.New("recipient must be a plain ASCII address of at most 254 bytes")
	}
	addr, err := mail.ParseAddress(raw)
	if err != nil || addr.Name != "" || addr.Address != raw {
		return "", errors.New("recipient must be one plain email address")
	}
	return raw, nil
}

// maxSubjectBytes bounds the subject before encoding, so the header stays small.
const maxSubjectBytes = 200

// encodeSubject returns the Subject header value. Control characters are refused
// because a line break there would start a new header.
func encodeSubject(subject string) (string, error) {
	if subject == "" || len(subject) > maxSubjectBytes || !utf8.ValidString(subject) || strings.IndexFunc(subject, isControl) >= 0 {
		return "", errors.New("subject must be nonempty printable text of at most 200 bytes")
	}
	return encodeHeaderText(subject), nil
}

// fromHeader returns the From value. A short plain ASCII name is quoted by the
// mail package. Any other name is an RFC 2047 phrase on its own line, so no raw
// name byte reaches the header and the line stays short. The address was
// validated by config.
func fromHeader(name, address string) string {
	if isASCII(name) && len(name) <= maxPlainPhrase {
		return (&mail.Address{Name: name, Address: address}).String()
	}
	return encodedWords(name) + "\r\n <" + address + ">"
}

// encodeHeaderText returns text for an unstructured header such as Subject. Short
// ASCII text is returned unchanged. Anything else becomes encoded words. Folding
// is only ever done between encoded words, where decoders drop the whitespace, so
// folding never inserts a space into plain text.
func encodeHeaderText(text string) string {
	if isASCII(text) && len(text) <= maxEncodedWord {
		return text
	}
	return encodedWords(text)
}

// encodedWords returns text as UTF-8 quoted-printable encoded words, each at most
// maxEncodedWord bytes, joined by folds. Every byte is encoded, so the output is
// pure ASCII and contains no raw CR, LF or space. Each word holds whole runes.
func encodedWords(text string) string {
	var words []string
	var chunk strings.Builder
	for _, r := range text {
		if chunk.Len() > 0 && len(encodedWord(chunk.String()+string(r))) > maxEncodedWord {
			words = append(words, encodedWord(chunk.String()))
			chunk.Reset()
		}
		chunk.WriteRune(r)
	}
	words = append(words, encodedWord(chunk.String()))
	return strings.Join(words, "\r\n ")
}

// encodedWord encodes one word per RFC 2047 "Q" encoding. Unlike
// mime.QEncoding, it never returns plain text, so ASCII input is encoded too.
func encodedWord(s string) string {
	const hexDigits = "0123456789ABCDEF"
	var b strings.Builder
	b.WriteString("=?UTF-8?q?")
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c == ' ':
			b.WriteByte('_')
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', strings.IndexByte("!*+-/", c) >= 0:
			b.WriteByte(c)
		default:
			b.WriteByte('=')
			b.WriteByte(hexDigits[c>>4])
			b.WriteByte(hexDigits[c&0x0f])
		}
	}
	b.WriteString("?=")
	return b.String()
}

// writeHeader writes one header field. Callers pass only validated or encoded
// values, and the CRLF terminator is added here, never by the caller.
func writeHeader(out *bytes.Buffer, name, value string) {
	out.WriteString(name)
	out.WriteString(": ")
	out.WriteString(value)
	out.WriteString("\r\n")
}

// writeAlternativePart adds one body part, quoted-printable so any UTF-8 text
// stays 7-bit and no line exceeds the transport limit.
func writeAlternativePart(mw *multipart.Writer, mediaType, content string) error {
	part, err := mw.CreatePart(textproto.MIMEHeader{
		"Content-Type":              {mediaType + "; charset=UTF-8"},
		"Content-Transfer-Encoding": {"quoted-printable"},
	})
	if err != nil {
		return err
	}
	qp := quotedprintable.NewWriter(part)
	if _, err := qp.Write([]byte(content)); err != nil {
		return err
	}
	return qp.Close()
}

// newMessageID returns a unique identifier in the sender's domain, so the
// Message-ID is not guessable from the message content.
func newMessageID(from string) (string, error) {
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return "", fmt.Errorf("message id: %w", err)
	}
	domain := from[strings.LastIndexByte(from, '@')+1:]
	return "<" + hex.EncodeToString(random[:]) + "@" + domain + ">", nil
}

func isASCII(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= utf8.RuneSelf {
			return false
		}
	}
	return true
}

func isControl(r rune) bool { return r < ' ' || r == 0x7f }
