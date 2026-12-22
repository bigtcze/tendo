package main

import (
	"bytes"
	"context"
	"io"
	"mime"
	"mime/multipart"
	"net/mail"
	"strings"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/email"
	"github.com/bigtcze/tendo/backend/internal/reminder"
	"github.com/bigtcze/tendo/backend/internal/schedule"
)

const (
	deliveryHousehold = "7d3b2c10-2f0e-4b8a-9d6e-1a2b3c4d5e6f"
	deliveryItemA     = "11111111-1111-4111-8111-111111111111"
	deliveryItemB     = "22222222-2222-4222-8222-222222222222"
	deliverySubject   = "33333333-3333-4333-8333-333333333333"
	deliveryNotes     = "SECRET-NOTE-do-not-send"
	deliveryAddress   = "member.private@example.test"
	deliveryPublicURL = "https://tendo.example.test"
)

// fakeSubjectNames resolves subject names for one household only.
type fakeSubjectNames struct{ names map[string]string }

func (f fakeSubjectNames) SubjectNames(_ context.Context, householdID string, ids []string) (map[string]string, error) {
	if householdID != deliveryHousehold {
		return map[string]string{}, nil
	}
	out := map[string]string{}
	for _, id := range ids {
		if n, ok := f.names[id]; ok {
			out[id] = n
		}
	}
	return out, nil
}

// deliveryFixture builds the real renderer, the real Sender pointed at a local
// capture server, and the adapter over them.
func deliveryFixture(t *testing.T, capture *captureSMTP) reminderPorts {
	t.Helper()
	renderer, err := email.NewRenderer(deliveryPublicURL)
	if err != nil {
		t.Fatalf("renderer: %v", err)
	}
	sender := email.NewSender(email.SMTPSettings{
		Host: "127.0.0.1", Port: capture.port(), Security: email.SecurityNone,
		FromAddress: "noreply@tendo.example.test", FromName: "Tendo",
	})
	return reminderPorts{
		subjects: fakeSubjectNames{names: map[string]string{deliverySubject: "Boiler"}},
		renderer: renderer,
		sender:   sender,
	}
}

func deliveryDue(t *testing.T) []reminder.Due {
	t.Helper()
	attention, err := schedule.NewDate(2026, time.May, 9)
	if err != nil {
		t.Fatal(err)
	}
	upcoming, err := schedule.NewDate(2026, time.May, 13)
	if err != nil {
		t.Fatal(err)
	}
	return []reminder.Due{
		{Candidate: reminder.Candidate{ItemID: deliveryItemA, SubjectID: deliverySubject, Title: "Service the boiler", AttentionOn: &attention}, Kind: reminder.KindAttention, CycleOn: &attention},
		{Candidate: reminder.Candidate{ItemID: deliveryItemB, SubjectID: deliverySubject, Title: "Renew insurance", AttentionOn: &upcoming}, Kind: reminder.KindAdvance, CycleOn: &upcoming},
	}
}

// decodedMessage is the RFC 5322 message with its text and HTML parts decoded.
type decodedMessage struct {
	headers mail.Header
	text    string
	html    string
}

func decodeDelivered(t *testing.T, raw []byte) decodedMessage {
	t.Helper()
	msg, err := mail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("parse message: %v", err)
	}
	mediaType, params, err := mime.ParseMediaType(msg.Header.Get("Content-Type"))
	if err != nil || mediaType != "multipart/alternative" {
		t.Fatalf("content type %q err=%v, want multipart/alternative", msg.Header.Get("Content-Type"), err)
	}
	out := decodedMessage{headers: msg.Header}
	mr := multipart.NewReader(msg.Body, params["boundary"])
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("next part: %v", err)
		}
		// multipart.Part already undoes the quoted-printable transfer encoding.
		body, err := io.ReadAll(part)
		if err != nil {
			t.Fatalf("read part: %v", err)
		}
		switch ct := part.Header.Get("Content-Type"); {
		case strings.HasPrefix(ct, "text/plain"):
			out.text = string(body)
		case strings.HasPrefix(ct, "text/html"):
			out.html = string(body)
		default:
			t.Fatalf("unexpected part %q", ct)
		}
	}
	return out
}

func decodedHeader(t *testing.T, h mail.Header, key string) string {
	t.Helper()
	dec := new(mime.WordDecoder)
	s, err := dec.DecodeHeader(h.Get(key))
	if err != nil {
		t.Fatalf("decode %s: %v", key, err)
	}
	return s
}

// assertDigestDelivered checks one accepted message for one language.
func assertDigestDelivered(t *testing.T, msg decodedMessage, needs, upcoming string) {
	t.Helper()
	for _, want := range []string{needs, upcoming} {
		if !strings.Contains(msg.html, want) || !strings.Contains(msg.text, want) {
			t.Fatalf("section title %q missing from html or text part", want)
		}
	}
	link := "/items/" + deliveryItemA + "?household=" + deliveryHousehold
	for _, part := range []struct{ name, body string }{{"html", msg.html}, {"text", msg.text}} {
		if !strings.Contains(part.body, link) && !strings.Contains(part.body, deliveryPublicURL+link) {
			t.Fatalf("%s part lacks item link with household", part.name)
		}
		if !strings.Contains(part.body, "/?household="+deliveryHousehold) {
			t.Fatalf("%s part lacks Home link with household", part.name)
		}
		if !strings.Contains(part.body, "/account") {
			t.Fatalf("%s part lacks the settings link", part.name)
		}
		for _, forbidden := range []string{deliveryNotes, deliveryAddress} {
			if strings.Contains(part.body, forbidden) {
				t.Fatalf("%s part leaks %q", part.name, forbidden)
			}
		}
	}
}

func TestDigestDeliveryThroughRealSenderEnglish(t *testing.T) {
	capture := startCaptureSMTP(t)
	ports := deliveryFixture(t, capture)
	recipient := reminder.Recipient{Address: "owner@example.test", Language: "en", Eligible: true}
	digest := reminder.Digest{HouseholdID: deliveryHousehold, HouseholdName: "Home", UserID: "u1"}
	if err := ports.Send(context.Background(), digest, recipient, deliveryDue(t)); err != nil {
		t.Fatalf("Send: %v", err)
	}
	got := capture.accepted()
	if len(got) != 1 {
		t.Fatalf("accepted messages=%d, want 1", len(got))
	}
	if len(got[0].To) != 1 || got[0].To[0] != "owner@example.test" {
		t.Fatalf("envelope recipients=%v", got[0].To)
	}
	msg := decodeDelivered(t, got[0].Data)
	if !strings.Contains(decodedHeader(t, msg.headers, "Subject"), "Tendo: attention reminders for Home") {
		t.Fatalf("subject=%q", decodedHeader(t, msg.headers, "Subject"))
	}
	assertDigestDelivered(t, msg, "Needs attention", "Coming up")
	if !strings.Contains(msg.text, "Service the boiler") || !strings.Contains(msg.text, "Boiler") {
		t.Fatal("english body lacks item title or subject name")
	}
}

func TestDigestDeliveryThroughRealSenderCzech(t *testing.T) {
	capture := startCaptureSMTP(t)
	ports := deliveryFixture(t, capture)
	recipient := reminder.Recipient{Address: "owner@example.test", Language: "cs", Eligible: true}
	digest := reminder.Digest{HouseholdID: deliveryHousehold, HouseholdName: "Domácnost", UserID: "u1"}
	if err := ports.Send(context.Background(), digest, recipient, deliveryDue(t)); err != nil {
		t.Fatalf("Send: %v", err)
	}
	got := capture.accepted()
	if len(got) != 1 {
		t.Fatalf("accepted messages=%d, want 1", len(got))
	}
	msg := decodeDelivered(t, got[0].Data)
	assertDigestDelivered(t, msg, "K vyřízení", "Naplánováno")
}

// A rejected recipient at RCPT is a permanent failure, classified through the
// real adapter's classifier.
func TestDigestDeliveryPermanentRejectClassified(t *testing.T) {
	capture := startCaptureSMTP(t)
	capture.rejectNext("rcpt")
	ports := deliveryFixture(t, capture)
	recipient := reminder.Recipient{Address: "owner@example.test", Language: "en", Eligible: true}
	digest := reminder.Digest{HouseholdID: deliveryHousehold, HouseholdName: "Home", UserID: "u1"}
	err := ports.Send(context.Background(), digest, recipient, deliveryDue(t))
	if err == nil {
		t.Fatal("expected a rejection")
	}
	if classifySMTP(err) != reminder.Permanent {
		t.Fatalf("rcpt 550 classified as transient: %v", err)
	}
	if len(capture.accepted()) != 0 {
		t.Fatal("rejected message must not be recorded as accepted")
	}
}

// The accepted message must carry a parseable Date header from the transport.
func TestDigestDeliveryHasParseableDate(t *testing.T) {
	capture := startCaptureSMTP(t)
	ports := deliveryFixture(t, capture)
	recipient := reminder.Recipient{Address: "owner@example.test", Language: "en", Eligible: true}
	digest := reminder.Digest{HouseholdID: deliveryHousehold, HouseholdName: "Home", UserID: "u1"}
	if err := ports.Send(context.Background(), digest, recipient, deliveryDue(t)); err != nil {
		t.Fatalf("Send: %v", err)
	}
	msg := decodeDelivered(t, capture.accepted()[0].Data)
	if _, err := mail.ParseDate(msg.headers.Get("Date")); err != nil {
		t.Fatalf("Date header: %v", err)
	}
}
