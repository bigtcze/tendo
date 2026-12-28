package email

import (
	"bytes"
	"mime"
	"net/mail"
	"strings"
	"testing"
	"time"
)

const testPublicURL = "https://tendo.example.test"

func mustRenderer(t *testing.T) *Renderer {
	t.Helper()
	r, err := NewRenderer(testPublicURL)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

// reminder is a sample reminder with the terminology of the app's "Needs attention"
// and "Coming up" groups, in the requested language.
func reminderSample(lang string) Content {
	if lang == "cs" {
		return Content{
			Lang: "cs", Subject: "Tendo: K vyřízení – pojištění auta",
			Heading: "Máte k vyřízení 1 položku", Body: []string{"Tyto položky vyžadují pozornost."},
			Sections: []Section{
				{Title: "K vyřízení", Entries: []Entry{{Title: "Pojištění auta", Detail: "Termín 15. 1. 2027", Path: "/items/123?tab=history#last"}}},
				{Title: "Naplánováno", Entries: []Entry{{Title: "Kontrola kotle", Detail: "Termín 2. 2. 2027", Path: "/items/456"}}},
			},
			Action: Action{Label: "Otevřít položku", Path: "/reminders/1"},
		}
	}
	return Content{
		Lang: "en", Subject: "Tendo: Needs attention – car insurance",
		Heading: "1 item needs attention", Body: []string{"These items need your attention."},
		Sections: []Section{
			{Title: "Needs attention", Entries: []Entry{{Title: "Car insurance", Detail: "Due 15 Jan 2027", Path: "/items/123?tab=history#last"}}},
			{Title: "Coming up", Entries: []Entry{{Title: "Boiler service", Detail: "Due 2 Feb 2027", Path: "/items/456"}}},
		},
		Action: Action{Path: "/reminders/1"},
	}
}

func verificationSample(lang string) Content {
	if lang == "cs" {
		return Content{Lang: "cs", Subject: "Tendo: Ověřte svou e-mailovou adresu", Heading: "Ověřte svou e-mailovou adresu", Body: []string{"Potvrďte, že tato adresa patří vám."}, Action: Action{Label: "Ověřit adresu", Path: "/verify?x=1"}}
	}
	return Content{Lang: "en", Subject: "Tendo: Verify your email address", Heading: "Verify your email address", Body: []string{"Confirm this address belongs to you."}, Action: Action{Label: "Verify address", Path: "/verify?x=1"}}
}

// visibleStrings lists what a reader must see in both alternatives.
func visibleStrings(c Content) []string {
	footer := map[string]string{"en": "Sent by Tendo for your household.", "cs": "Odesláno aplikací Tendo pro vaši domácnost."}
	action := c.Action.Label
	if action == "" {
		action = map[string]string{"en": "Open Tendo", "cs": "Otevřít Tendo"}[c.Lang]
	}
	out := append([]string{c.Heading, action, footer[c.Lang]}, c.Body...)
	for _, s := range c.Sections {
		out = append(out, s.Title)
		for _, e := range s.Entries {
			out = append(out, e.Title, e.Detail)
		}
	}
	return out
}

func TestRenderReminderAndVerificationInBothLanguages(t *testing.T) {
	r := mustRenderer(t)
	for _, c := range []Content{reminderSample("en"), reminderSample("cs"), verificationSample("en"), verificationSample("cs")} {
		out, err := r.Render(c)
		if err != nil {
			t.Fatalf("%s: %v", c.Subject, err)
		}
		if !strings.Contains(out.HTML, `<html lang="`+c.Lang+`">`) {
			t.Fatalf("%s: missing html lang %q", c.Subject, c.Lang)
		}
		if !strings.Contains(out.HTML, "#245BB5") || !strings.Contains(out.HTML, "Tendo") {
			t.Fatalf("%s: missing brand", c.Subject)
		}
		if strings.Contains(out.Text, "<") || strings.Contains(out.Text, "&amp;") {
			t.Fatalf("%s: text alternative contains markup: %q", c.Subject, out.Text)
		}
		for _, want := range visibleStrings(c) {
			if !strings.Contains(out.HTML, want) || !strings.Contains(out.Text, want) {
				t.Fatalf("%s: %q missing from HTML or text", c.Subject, want)
			}
		}
	}
}

func TestRenderLinksUsePublicOriginOnly(t *testing.T) {
	r := mustRenderer(t)
	out, err := r.Render(reminderSample("en"))
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		testPublicURL + "/items/123?tab=history#last",
		testPublicURL + "/items/456",
		testPublicURL + "/reminders/1",
	} {
		if !strings.Contains(out.HTML, `href="`+want+`"`) || !strings.Contains(out.Text, want+"\n") {
			t.Fatalf("link %s missing from HTML or text", want)
		}
	}
	if strings.Contains(out.HTML, "evil.test") || strings.Contains(out.Text, "evil.test") {
		t.Fatal("unexpected host in output")
	}
}

func TestRenderDefaultActionIsLocalizedHome(t *testing.T) {
	r := mustRenderer(t)
	c := verificationSample("cs")
	c.Action = Action{}
	out, err := r.Render(c)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.HTML, ">Otevřít Tendo</a>") || !strings.Contains(out.HTML, `href="`+testPublicURL+`/"`) {
		t.Fatalf("default action not localized Home link: %s", out.HTML)
	}
}

// Off-origin or non-root-relative paths are refused for both the action and the
// entries, so no link can leave the canonical origin.
func TestRenderRefusesOffOriginPaths(t *testing.T) {
	r := mustRenderer(t)
	for _, path := range []string{
		"https://evil.test/x", "http://evil.test", "//evil.test/x", "items/1", "/\\evil.test",
		"/items/1\r\nBcc: x@evil.test", " /items/1", "/items/1 x", "/items/%zz",
	} {
		c := verificationSample("en")
		c.Action = Action{Path: path}
		if _, err := r.Render(c); err == nil || strings.Contains(err.Error(), path) {
			t.Fatalf("action path %q: err=%v, want a refusal without the path", path, err)
		}
		c = reminderSample("en")
		c.Sections[0].Entries[0].Path = path
		if _, err := r.Render(c); err == nil {
			t.Fatalf("entry path %q accepted", path)
		}
	}
}

func TestNewRendererRefusesNonOriginPublicURL(t *testing.T) {
	for _, origin := range []string{"", "ftp://tendo.test", "https://tendo.test/app", "https://user@tendo.test", "https://tendo.test?x=1"} {
		if _, err := NewRenderer(origin); err == nil {
			t.Fatalf("origin %q accepted", origin)
		}
	}
}

func TestRenderEscapesHostileContent(t *testing.T) {
	r := mustRenderer(t)
	c := reminderSample("en")
	c.Heading = `<script>alert(1)</script>`
	c.Subject = "Tendo: <img src=x onerror=alert(1)>"
	c.Body = []string{`"><a href="https://evil.test">x</a>`}
	c.Sections[0].Entries[0] = Entry{Title: `<img src="https://tracker.test/p.gif">`, Detail: `</div><script>`, Path: "/items/1"}
	out, err := r.Render(c)
	if err != nil {
		t.Fatal(err)
	}
	// Injected tags must not survive as markup. Hostile URLs remain only as
	// escaped text, so the live-element forms are what must be absent.
	for _, bad := range []string{"<script", "<img", `href="https://evil.test"`, `src="https://tracker.test`, `"><a`} {
		if strings.Contains(out.HTML, bad) {
			t.Fatalf("HTML contains unescaped %q", bad)
		}
	}
	if !strings.Contains(out.HTML, "&lt;script&gt;") {
		t.Fatal("heading was not escaped")
	}
}

func TestRenderHTMLHasNoScriptImageOrExternalResource(t *testing.T) {
	r := mustRenderer(t)
	out, err := r.Render(reminderSample("cs"))
	if err != nil {
		t.Fatal(err)
	}
	for _, forbidden := range []string{"<script", "<img", "<link", "@import", "url(", "src=", "<iframe", "<object", "<style src"} {
		if strings.Contains(strings.ToLower(out.HTML), forbidden) {
			t.Fatalf("HTML contains %q", forbidden)
		}
	}
}

func TestRenderRejectsUnsupportedLanguageAndMissingHeading(t *testing.T) {
	r := mustRenderer(t)
	c := reminderSample("en")
	c.Lang = "de"
	if _, err := r.Render(c); err == nil {
		t.Fatal("unsupported language accepted")
	}
	c = reminderSample("en")
	c.Heading = ""
	if _, err := r.Render(c); err == nil {
		t.Fatal("empty heading accepted")
	}
}

func TestLocaleResourcesHaveSameKeys(t *testing.T) {
	locales, err := loadLocales()
	if err != nil {
		t.Fatal(err)
	}
	en, cs := locales["en"], locales["cs"]
	if len(en) == 0 {
		t.Fatal("english resources are empty")
	}
	for key := range en {
		if _, ok := cs[key]; !ok {
			t.Fatalf("cs lacks %q", key)
		}
		if strings.TrimSpace(cs[key]) == "" || strings.TrimSpace(en[key]) == "" {
			t.Fatalf("empty string for %q", key)
		}
	}
	for key := range cs {
		if _, ok := en[key]; !ok {
			t.Fatalf("en lacks %q", key)
		}
	}
}

// Header injection through the subject, names and recipient is refused or
// encoded: every header value is either validated or RFC 2047 encoded.
func TestBuildMessageRefusesOrEncodesHeaderInjection(t *testing.T) {
	s := SMTPSettings{FromAddress: "noreply@example.test", FromName: "Tendo"}
	for _, tc := range []struct {
		name string
		msg  Message
	}{
		{"CR LF in subject", Message{To: "m@example.test", Subject: "Hi\r\nBcc: x@evil.test", Text: "t", HTML: "h"}},
		{"bare LF in subject", Message{To: "m@example.test", Subject: "Hi\nBcc: x@evil.test", Text: "t", HTML: "h"}},
		{"CR LF in recipient", Message{To: "m@example.test\r\nBcc: x@evil.test", Subject: "Hi", Text: "t", HTML: "h"}},
		{"two recipients", Message{To: "a@example.test, b@example.test", Subject: "Hi", Text: "t", HTML: "h"}},
		{"display name recipient", Message{To: "Member <m@example.test>", Subject: "Hi", Text: "t", HTML: "h"}},
		{"recipient too long", Message{To: strings.Repeat("a", 242) + "@example.test", Subject: "Hi", Text: "t", HTML: "h"}},
		{"non-ASCII recipient", Message{To: "člen@example.test", Subject: "Hi", Text: "t", HTML: "h"}},
		{"empty subject", Message{To: "m@example.test", Subject: "", Text: "t", HTML: "h"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := buildMessage(s, tc.msg, testNow); err == nil {
				t.Fatal("unsafe message accepted")
			}
		})
	}
}

func TestBuildMessageEncodesLongUnicodeSubjectAndLinesStayShort(t *testing.T) {
	s := SMTPSettings{FromAddress: "noreply@example.test", FromName: "Dům Tendo"}
	msg := Message{
		To:      "member@example.test",
		Subject: strings.Repeat("Úklid domácnosti ", 8),
		Text:    "text",
		HTML:    "<p>html</p>",
	}
	raw, err := buildMessage(s, msg, testNow)
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range strings.Split(string(raw), "\r\n") {
		if len(line) > 998 {
			t.Fatalf("line over the RFC 5322 hard limit: %d bytes", len(line))
		}
	}
	head, _, _ := strings.Cut(string(raw), "\r\n\r\n")
	if !isASCII(head) {
		t.Fatal("headers contain raw non-ASCII bytes")
	}
	for _, line := range strings.Split(head, "\r\n") {
		if strings.Contains(line, "=?") && len(line) > 76 {
			t.Fatalf("encoded header line over the RFC 2047 limit: %d bytes", len(line))
		}
	}
	parsed, err := mail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	subject, err := new(mime.WordDecoder).DecodeHeader(parsed.Header.Get("Subject"))
	if err != nil || subject != msg.Subject {
		t.Fatalf("decoded subject=%q err=%v", subject, err)
	}
	from, err := parsed.Header.AddressList("From")
	if err != nil || len(from) != 1 || from[0].Name != s.FromName || from[0].Address != s.FromAddress {
		t.Fatalf("decoded From=%v err=%v", from, err)
	}
}

var testNow = time.Date(2027, 1, 2, 3, 4, 5, 0, time.UTC)
