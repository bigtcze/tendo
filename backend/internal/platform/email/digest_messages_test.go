package email

import (
	"bytes"
	"fmt"
	"net/mail"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const (
	digestHouseholdID = "0196a1d2-7c3e-7f00-9a1b-2c3d4e5f6a7b"
	digestMember      = "member@example.test"
)

func day(y int, m time.Month, d int) *time.Time {
	t := time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
	return &t
}

func digestSample(lang string) Digest {
	return Digest{
		HouseholdID:   digestHouseholdID,
		HouseholdName: "Domácnost Nováků",
		NeedsAttention: []DigestEntry{
			{ItemID: "item-1", Title: "Pojištění auta", Subject: "Škoda Octavia", AttentionOn: day(2026, 12, 22)},
		},
		Upcoming: []DigestEntry{
			{ItemID: "item-2", Title: "Kontrola kotle", Subject: "", AttentionOn: day(2027, 1, 2)},
		},
	}
}

// existingMessages renders the messages that predate the digest with the same
// inputs that produced testdata/existing before the layout change.
func existingMessages(t *testing.T, r *Renderer) map[string]Message {
	t.Helper()
	out := map[string]Message{}
	for _, lang := range []string{"en", "cs"} {
		v, err := r.VerificationMessage(digestMember, lang, "123456")
		if err != nil {
			t.Fatal(err)
		}
		out["verification-"+lang] = v
		tm, err := r.TestMessage(digestMember, lang)
		if err != nil {
			t.Fatal(err)
		}
		out["test-"+lang] = tm
		rem, err := r.Render(reminderSample(lang))
		if err != nil {
			t.Fatal(err)
		}
		out["reminder-sample-"+lang] = Message{Subject: rem.Subject, Text: rem.Text, HTML: rem.HTML}
		c := verificationSample(lang)
		c.Action = Action{}
		def, err := r.Render(c)
		if err != nil {
			t.Fatal(err)
		}
		out["default-action-"+lang] = Message{Subject: def.Subject, Text: def.Text, HTML: def.HTML}
	}
	return out
}

// TestExistingMessagesAreByteIdentical pins the output of the messages that
// predate the digest. The layout now has an optional footer link and footnote;
// both must add nothing when unused.
func TestExistingMessagesAreByteIdentical(t *testing.T) {
	r := mustRenderer(t)
	for name, m := range existingMessages(t, r) {
		for ext, got := range map[string]string{"subject": m.Subject, "txt": m.Text, "html": m.HTML} {
			want, err := os.ReadFile(filepath.Join("testdata", "existing", name+"."+ext))
			if err != nil {
				t.Fatal(err)
			}
			if got != string(want) {
				t.Fatalf("%s.%s changed; the existing message output must stay byte-identical", name, ext)
			}
		}
	}
}

func TestDigestMessageRendersBothLanguages(t *testing.T) {
	r := mustRenderer(t)
	for _, tc := range []struct {
		lang          string
		subject       string
		needsTitle    string
		upcomingTitle string
		detail        string
		date          string
		home          string
	}{
		{"en", "Tendo: attention reminders for Domácnost Nováků", "Needs attention", "Coming up", "Škoda Octavia · 22 December 2026", "2 January 2027", "Open Home"},
		{"cs", "Tendo: připomínky – Domácnost Nováků", "K vyřízení", "Naplánováno", "Škoda Octavia · 22. prosince 2026", "2. ledna 2027", "Otevřít přehled"},
	} {
		t.Run(tc.lang, func(t *testing.T) {
			d := digestSample(tc.lang)
			m, err := r.DigestMessage(digestMember, tc.lang, d)
			if err != nil {
				t.Fatal(err)
			}
			if m.To != digestMember || m.Subject != tc.subject {
				t.Fatalf("To=%q Subject=%q", m.To, m.Subject)
			}
			for _, want := range []string{
				`<html lang="` + tc.lang + `">`,
				">" + tc.needsTitle + "</h2>",
				">" + tc.upcomingTitle + "</h2>",
				tc.detail, tc.date, "Pojištění auta", "Kontrola kotle", tc.home,
				"Domácnost Nováků",
			} {
				if !strings.Contains(m.HTML, want) {
					t.Fatalf("HTML misses %q", want)
				}
			}
			for _, want := range []string{tc.needsTitle, tc.upcomingTitle, tc.detail, tc.date, "Pojištění auta", "Kontrola kotle", "Domácnost Nováků"} {
				if !strings.Contains(m.Text, want) {
					t.Fatalf("text misses %q", want)
				}
			}
			if strings.Contains(m.Text, "<") {
				t.Fatalf("text alternative contains markup: %q", m.Text)
			}
		})
	}
}

func TestDigestMessageLinksUseExactFormatAndPublicOrigin(t *testing.T) {
	r := mustRenderer(t)
	m, err := r.DigestMessage(digestMember, "en", digestSample("en"))
	if err != nil {
		t.Fatal(err)
	}
	homeURL := testPublicURL + "/?household=" + digestHouseholdID
	for _, want := range []string{
		testPublicURL + "/items/item-1?household=" + digestHouseholdID,
		testPublicURL + "/items/item-2?household=" + digestHouseholdID,
		homeURL,
		testPublicURL + "/account",
	} {
		if !strings.Contains(m.HTML, `href="`+want+`"`) {
			t.Fatalf("HTML misses link %s", want)
		}
		if !strings.Contains(m.Text, want+"\n") {
			t.Fatalf("text misses link line %s", want)
		}
	}
	if strings.Contains(m.HTML, "evil.test") || strings.Contains(m.Text, "evil.test") {
		t.Fatal("unexpected host in output")
	}
}

// Entry and household IDs are escaped for their URL component, so a value with
// separators cannot change the path or add a query parameter.
func TestDigestMessageEscapesIdentifiersInLinks(t *testing.T) {
	r := mustRenderer(t)
	d := digestSample("en")
	d.HouseholdID = "h&x=1 2"
	d.NeedsAttention[0].ItemID = "a/b?c#d"
	m, err := r.DigestMessage(digestMember, "en", d)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(m.Text, testPublicURL+"/items/a%2Fb%3Fc%23d?household=h%26x%3D1+2") {
		t.Fatalf("identifiers not escaped in link: %q", m.Text)
	}
	if !strings.Contains(m.Text, testPublicURL+"/?household=h%26x%3D1+2") {
		t.Fatalf("home link not escaped: %q", m.Text)
	}
}

func TestDigestMessageEscapesHostileTextInHTML(t *testing.T) {
	r := mustRenderer(t)
	d := digestSample("en")
	d.HouseholdName = `<script>alert(1)</script>`
	d.NeedsAttention[0].Title = `<img src="https://tracker.test/p.gif">`
	d.NeedsAttention[0].Subject = `"><a href="https://evil.test">x</a>`
	m, err := r.DigestMessage(digestMember, "en", d)
	if err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"<script", "<img", `href="https://evil.test"`, `src="https://tracker.test`, `"><a`} {
		if strings.Contains(m.HTML, bad) {
			t.Fatalf("HTML contains unescaped %q", bad)
		}
	}
	if !strings.Contains(m.HTML, "&lt;script&gt;") || !strings.Contains(m.Subject, "<script>") {
		t.Fatal("household name must be escaped in HTML and kept as plain text in the subject")
	}
}

// A household name with line breaks cannot start a header line: it becomes one
// spaced line in the subject, and the full message still builds and parses.
func TestDigestMessageHeaderInjectionIsNeutralised(t *testing.T) {
	r := mustRenderer(t)
	s := SMTPSettings{FromAddress: "noreply@example.test", FromName: "Tendo"}
	cases := []struct {
		name   string
		mutate func(*Digest)
	}{
		{"household name CR LF", func(d *Digest) { d.HouseholdName = "Home\r\nBcc: x@evil.test" }},
		{"household name bare LF", func(d *Digest) { d.HouseholdName = "Home\nBcc: x@evil.test" }},
		{"household name NUL and tab", func(d *Digest) { d.HouseholdName = "Home\x00\tName" }},
		{"item title CR LF", func(d *Digest) { d.NeedsAttention[0].Title = "Pay\r\nBcc: x@evil.test" }},
		{"subject name CR LF", func(d *Digest) { d.NeedsAttention[0].Subject = "Car\r\nBcc: x@evil.test" }},
		{"household id CR LF", func(d *Digest) { d.HouseholdID = "h\r\nBcc: x@evil.test" }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			d := digestSample("en")
			tc.mutate(&d)
			m, err := r.DigestMessage(digestMember, "en", d)
			if err != nil {
				t.Fatal(err)
			}
			if strings.ContainsAny(m.Subject, "\r\n\x00\t") {
				t.Fatalf("subject has control characters: %q", m.Subject)
			}
			raw, err := buildMessage(s, m, testNow)
			if err != nil {
				t.Fatalf("send refused: %v", err)
			}
			parsed, err := mail.ReadMessage(bytes.NewReader(raw))
			if err != nil {
				t.Fatal(err)
			}
			if parsed.Header.Get("Bcc") != "" {
				t.Fatal("injected Bcc header")
			}
		})
	}
}

func TestDigestHouseholdNameIsCappedAndSafeInSubject(t *testing.T) {
	r := mustRenderer(t)
	s := SMTPSettings{FromAddress: "noreply@example.test", FromName: "Tendo"}
	long := strings.Repeat("Úklid ", 40) // 240 runes, about 300 bytes
	d := digestSample("cs")
	d.HouseholdName = long
	m, err := r.DigestMessage(digestMember, "cs", d)
	if err != nil {
		t.Fatal(err)
	}
	if len(m.Subject) > maxSubjectBytes {
		t.Fatalf("subject %d bytes exceeds the header budget", len(m.Subject))
	}
	if !strings.Contains(m.HTML, strings.TrimSpace(string([]rune(long)[:maxDigestNameRunes]))) {
		t.Fatal("name is not the first 100 characters in the heading")
	}
	if _, err := buildMessage(s, m, testNow); err != nil {
		t.Fatalf("send refused for long name: %v", err)
	}
}

func TestDigestMessageRefusesInvalidInput(t *testing.T) {
	r := mustRenderer(t)
	for _, tc := range []struct {
		name   string
		lang   string
		mutate func(*Digest)
	}{
		{"unknown language", "de", func(*Digest) {}},
		{"empty household id", "en", func(d *Digest) { d.HouseholdID = "  " }},
		{"empty household name", "en", func(d *Digest) { d.HouseholdName = " \r\n " }},
		{"no entries", "en", func(d *Digest) { d.NeedsAttention, d.Upcoming = nil, nil }},
		{"blank entry title", "en", func(d *Digest) { d.Upcoming[0].Title = "\n" }},
		{"blank entry id", "en", func(d *Digest) { d.Upcoming[0].ItemID = "" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := digestSample("en")
			tc.mutate(&d)
			if _, err := r.DigestMessage(digestMember, tc.lang, d); err == nil {
				t.Fatal("invalid digest accepted")
			}
		})
	}
}

func TestDigestMessageSingleSectionOmitsTheOther(t *testing.T) {
	r := mustRenderer(t)
	for _, tc := range []struct {
		name    string
		mutate  func(*Digest)
		present string
		absent  string
	}{
		{"needs attention only", func(d *Digest) { d.Upcoming = nil }, ">Needs attention</h2>", ">Coming up</h2>"},
		{"upcoming only", func(d *Digest) { d.NeedsAttention = nil }, ">Coming up</h2>", ">Needs attention</h2>"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := digestSample("en")
			tc.mutate(&d)
			m, err := r.DigestMessage(digestMember, "en", d)
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(m.HTML, tc.present) || strings.Contains(m.HTML, tc.absent) {
				t.Fatalf("HTML sections wrong for %s", tc.name)
			}
			presentTitle, absentTitle := strings.TrimSuffix(strings.TrimPrefix(tc.present, ">"), "</h2>"), strings.TrimSuffix(strings.TrimPrefix(tc.absent, ">"), "</h2>")
			if !strings.Contains(m.Text, "\n"+presentTitle+"\n") || strings.Contains(m.Text, "\n"+absentTitle+"\n") {
				t.Fatalf("text sections wrong for %s", tc.name)
			}
		})
	}
}

func TestDigestMessageNilDateUsesLocalizedNoDate(t *testing.T) {
	r := mustRenderer(t)
	for _, tc := range []struct{ lang, want string }{{"en", "No date"}, {"cs", "Bez data"}} {
		d := digestSample(tc.lang)
		d.NeedsAttention[0].AttentionOn = nil
		d.NeedsAttention[0].Subject = ""
		m, err := r.DigestMessage(digestMember, tc.lang, d)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(m.HTML, ">"+tc.want+"</div>") || !strings.Contains(m.Text, "- Pojištění auta ("+tc.want+")") {
			t.Fatalf("%s: nil date not rendered as %q", tc.lang, tc.want)
		}
	}
}

func TestDigestCzechDatesUseGenitiveMonths(t *testing.T) {
	want := []string{"ledna", "února", "března", "dubna", "května", "června", "července", "srpna", "září", "října", "listopadu", "prosince"}
	for i, name := range want {
		got := localizedDate("cs", time.Date(2027, time.Month(i+1), 3, 0, 0, 0, 0, time.UTC))
		if got != fmt.Sprintf("3. %s 2027", name) {
			t.Fatalf("month %d: got %q", i+1, got)
		}
	}
	if got := localizedDate("en", time.Date(2026, 12, 22, 0, 0, 0, 0, time.UTC)); got != "22 December 2026" {
		t.Fatalf("english date %q", got)
	}
}

func TestDigestPluralKeys(t *testing.T) {
	for _, tc := range []struct {
		lang string
		n    int
		want string
	}{
		// Czech integer rules (CLDR): one = 1, few = 2 to 4, other otherwise.
		{"en", 1, "one"}, {"en", 2, "many"}, {"en", 21, "many"},
		{"cs", 1, "one"}, {"cs", 2, "few"}, {"cs", 3, "few"}, {"cs", 4, "few"},
		{"cs", 0, "many"}, {"cs", 5, "many"}, {"cs", 11, "many"}, {"cs", 21, "many"},
		{"cs", 22, "many"}, {"cs", 25, "many"}, {"cs", 101, "many"}, {"cs", 102, "many"},
	} {
		if got := pluralKey(tc.lang, tc.n); got != tc.want {
			t.Fatalf("pluralKey(%s, %d) = %s, want %s", tc.lang, tc.n, got, tc.want)
		}
	}
}

func TestDigestFootnoteUsesLocalizedPluralForms(t *testing.T) {
	r := mustRenderer(t)
	for _, tc := range []struct {
		lang string
		n    int
		want string
	}{
		{"en", 1, "and 1 more item in Tendo. Open Home to see the rest."},
		{"en", 7, "and 7 more items in Tendo. Open Home to see the rest."},
		{"cs", 1, "a 1 další položka v Tendu. Zbytek najdete na přehledu."},
		{"cs", 3, "a 3 další položky v Tendu. Zbytek najdete na přehledu."},
		{"cs", 5, "a 5 dalších položek v Tendu. Zbytek najdete na přehledu."},
	} {
		if got := digestFootnote(tc.lang, r.locales[tc.lang], tc.n); got != tc.want {
			t.Fatalf("%s %d: got %q", tc.lang, tc.n, got)
		}
	}
}

// digestEntries returns n entries with titles that are not prefixes of one
// another, so a count of visible titles is exact.
func digestEntries(prefix string, n int) []DigestEntry {
	out := make([]DigestEntry, n)
	for i := range out {
		out[i] = DigestEntry{ItemID: fmt.Sprintf("%s-%03d", prefix, i), Title: fmt.Sprintf("%s %03d", prefix, i)}
	}
	return out
}

func TestDigestMessageCapsAtFiftyEntriesNeedsFirst(t *testing.T) {
	r := mustRenderer(t)
	for _, tc := range []struct {
		name         string
		needs        int
		upcoming     int
		listed       int
		footnote     string
		lastListed   string
		firstOmitted string
	}{
		{"exactly fifty", 50, 0, 50, "", "Need 049", ""},
		{"fifty one needs", 51, 0, 50, "and 1 more item in Tendo.", "Need 049", "Need 050"},
		{"mixed past the cap", 30, 30, 50, "and 10 more items in Tendo.", "Soon 019", "Soon 020"},
		{"needs fill the cap", 60, 5, 50, "and 15 more items in Tendo.", "Need 049", "Need 050"},
		{"upcoming only, under the cap", 0, 49, 49, "", "Soon 048", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := digestSample("en")
			d.NeedsAttention = digestEntries("Need", tc.needs)
			d.Upcoming = digestEntries("Soon", tc.upcoming)
			m, err := r.DigestMessage(digestMember, "en", d)
			if err != nil {
				t.Fatal(err)
			}
			if got := strings.Count(m.Text, "\n  "+testPublicURL+"/items/"); got != tc.listed {
				t.Fatalf("listed %d entries, want %d", got, tc.listed)
			}
			if got := strings.Count(m.HTML, `href="`+testPublicURL+`/items/`); got != tc.listed {
				t.Fatalf("HTML lists %d entries, want %d", got, tc.listed)
			}
			if tc.footnote == "" {
				if strings.Contains(m.Text, " more ") {
					t.Fatal("footnote shown without omitted entries")
				}
			} else if !strings.Contains(m.Text, tc.footnote) || !strings.Contains(m.HTML, tc.footnote) {
				t.Fatalf("footnote %q missing", tc.footnote)
			}
			if tc.lastListed != "" && !strings.Contains(m.Text, tc.lastListed) {
				t.Fatalf("expected last listed %q", tc.lastListed)
			}
			if tc.firstOmitted != "" && strings.Contains(m.Text, tc.firstOmitted) {
				t.Fatalf("%q should be omitted", tc.firstOmitted)
			}
		})
	}
}

func TestDigestMessageCzechFootnoteFollowsPluralForm(t *testing.T) {
	r := mustRenderer(t)
	for _, tc := range []struct {
		omitted int
		want    string
	}{{1, "a 1 další položka"}, {2, "a 2 další položky"}, {5, "a 5 dalších položek"}, {22, "a 22 dalších položek"}} {
		d := digestSample("cs")
		d.NeedsAttention = digestEntries("Need", 50)
		d.Upcoming = digestEntries("Soon", tc.omitted)
		m, err := r.DigestMessage(digestMember, "cs", d)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(m.Text, tc.want+" v Tendu") {
			t.Fatalf("omitted %d: missing %q in %q", tc.omitted, tc.want, m.Text)
		}
	}
}

// The digest never shows the recipient address or a note. The API has no notes
// field, so the only input free text is the title, subject name and household.
func TestDigestMessageOmitsRecipientAddress(t *testing.T) {
	r := mustRenderer(t)
	for _, lang := range []string{"en", "cs"} {
		m, err := r.DigestMessage(digestMember, lang, digestSample(lang))
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(m.HTML, digestMember) || strings.Contains(m.Text, digestMember) || strings.Contains(m.Subject, digestMember) {
			t.Fatalf("%s: recipient address appears in the body or subject", lang)
		}
		if m.To != digestMember {
			t.Fatalf("%s: To=%q", lang, m.To)
		}
	}
}

// Every fixed digest string a reader sees must appear in both alternatives in
// both languages, so no key is defined and then silently dropped.
func TestDigestFixedCopyAppearsInBothAlternatives(t *testing.T) {
	r := mustRenderer(t)
	for _, lang := range []string{"en", "cs"} {
		strs := r.locales[lang]
		d := digestSample(lang)
		d.NeedsAttention[0].AttentionOn = nil
		d.NeedsAttention[0].Subject = ""
		d.Upcoming = append(d.Upcoming, digestEntries("Soon", 1)...)
		m, err := r.DigestMessage(digestMember, lang, d)
		if err != nil {
			t.Fatal(err)
		}
		for _, key := range []string{"digest.section.needs", "digest.section.upcoming", "digest.body", "digest.action", "digest.settings", "digest.date.none"} {
			if !strings.Contains(m.HTML, strs[key]) || !strings.Contains(m.Text, strs[key]) {
				t.Fatalf("%s: %s (%q) missing from HTML or text", lang, key, strs[key])
			}
		}
		if !strings.Contains(m.Subject, strings.Split(strs["digest.subject"], "%s")[0]) {
			t.Fatalf("%s: subject template not used: %q", lang, m.Subject)
		}
	}
}
