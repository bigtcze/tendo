package email

import (
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// This file builds the household attention digest (#842): one message per
// recipient per household per day. It carries item titles, subject names,
// attention dates and links only. Notes and the recipient address never reach
// the body, because DigestEntry has no field for them.

// digestListLimit bounds how many entries one digest lists. Needs attention
// entries come first; the rest are counted in a footnote, so a household with
// many open items still receives one bounded message.
const digestListLimit = 50

// maxDigestNameRunes is the longest household name the domain allows.
const maxDigestNameRunes = 100

// czechMonthsGenitive names the months in the genitive, as Czech dates need
// ("22. prosince 2026"). Index 0 is January.
var czechMonthsGenitive = [...]string{
	"ledna", "února", "března", "dubna", "května", "června",
	"července", "srpna", "září", "října", "listopadu", "prosince",
}

// DigestEntry is one item in a digest. AttentionOn is a date only: its calendar
// day is used as given, and nil means the item has no date.
type DigestEntry struct {
	ItemID      string
	Title       string
	Subject     string
	AttentionOn *time.Time
}

// Digest is the content of one household's digest for one recipient. The
// caller has already applied the recipient's eligibility rules.
type Digest struct {
	HouseholdID    string
	HouseholdName  string
	NeedsAttention []DigestEntry
	Upcoming       []DigestEntry
}

// DigestMessage renders the digest for to in lang. It refuses a digest without
// entries, so no empty message is ever built. Entries beyond digestListLimit
// are not listed; a footnote counts them and the primary action opens Home.
func (r *Renderer) DigestMessage(to, lang string, d Digest) (Message, error) {
	strs, ok := r.locales[lang]
	if !ok {
		return Message{}, fmt.Errorf("unsupported language %q", lang)
	}
	householdID := strings.TrimSpace(d.HouseholdID)
	name := digestName(d.HouseholdName)
	if householdID == "" || name == "" {
		return Message{}, errors.New("digest needs a household id and name")
	}
	if len(d.NeedsAttention)+len(d.Upcoming) == 0 {
		return Message{}, errors.New("digest has no entries")
	}
	if err := validateDigestEntries(d.NeedsAttention); err != nil {
		return Message{}, err
	}
	if err := validateDigestEntries(d.Upcoming); err != nil {
		return Message{}, err
	}

	needs, upcoming, omitted := capDigest(d)
	c := Content{
		Lang:    lang,
		Subject: fmt.Sprintf(strs["digest.subject"], fitBytes(name, maxSubjectBytes-subjectFrameBytes(strs["digest.subject"]))),
		Heading: fmt.Sprintf(strs["digest.heading"], name),
		Body:    []string{strs["digest.body"]},
		Sections: digestSections(digestSectionInput{
			lang: lang, strs: strs, householdID: householdID,
			needsTitle: strs["digest.section.needs"], needs: needs,
			upcomingTitle: strs["digest.section.upcoming"], upcoming: upcoming,
		}),
		Footnote:   digestFootnote(lang, strs, omitted),
		Action:     Action{Label: strs["digest.action"], Path: "/?household=" + url.QueryEscape(householdID)},
		FooterLink: Action{Label: strs["digest.settings"], Path: notificationAccountPath},
	}
	return r.notificationMessage(to, lang, c)
}

// digestName returns the household name as one header-safe line of at most
// maxDigestNameRunes characters. Control characters, including CR and LF, become
// spaces, so the name cannot start a new header or line.
func digestName(raw string) string {
	name := singleLine(raw)
	if utf8.RuneCountInString(name) > maxDigestNameRunes {
		name = string([]rune(name)[:maxDigestNameRunes])
	}
	return strings.TrimSpace(name)
}

// singleLine turns text into one line: control characters become spaces and the
// ends are trimmed. Titles and subject names pass through it too.
func singleLine(s string) string {
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, s))
}

// subjectFrameBytes is the length of the subject template without its name, so
// the name can use the rest of the subject budget.
func subjectFrameBytes(template string) int {
	return len(strings.Replace(template, "%s", "", 1))
}

// fitBytes shortens s to at most limit bytes, cutting only at rune boundaries.
func fitBytes(s string, limit int) string {
	for s != "" && len(s) > limit {
		_, size := utf8.DecodeLastRuneInString(s)
		s = s[:len(s)-size]
	}
	return strings.TrimSpace(s)
}

func validateDigestEntries(entries []DigestEntry) error {
	for _, e := range entries {
		if strings.TrimSpace(e.ItemID) == "" || singleLine(e.Title) == "" {
			return errors.New("digest entry needs an item id and title")
		}
	}
	return nil
}

// capDigest keeps the first digestListLimit entries, needs attention first, and
// counts the rest.
func capDigest(d Digest) (needs, upcoming []DigestEntry, omitted int) {
	needs = d.NeedsAttention[:min(len(d.NeedsAttention), digestListLimit)]
	upcoming = d.Upcoming[:min(len(d.Upcoming), digestListLimit-len(needs))]
	omitted = len(d.NeedsAttention) + len(d.Upcoming) - len(needs) - len(upcoming)
	return needs, upcoming, omitted
}

// digestSectionInput groups the listed entries and their localized titles.
type digestSectionInput struct {
	lang          string
	strs          map[string]string
	householdID   string
	needsTitle    string
	needs         []DigestEntry
	upcomingTitle string
	upcoming      []DigestEntry
}

// digestSections builds the non-empty sections in display order.
func digestSections(in digestSectionInput) []Section {
	var out []Section
	for _, group := range []struct {
		title   string
		entries []DigestEntry
	}{{in.needsTitle, in.needs}, {in.upcomingTitle, in.upcoming}} {
		if len(group.entries) == 0 {
			continue
		}
		section := Section{Title: group.title}
		for _, e := range group.entries {
			section.Entries = append(section.Entries, Entry{
				Title:  singleLine(e.Title),
				Detail: digestDetail(in.lang, in.strs, e),
				Path:   "/items/" + url.PathEscape(strings.TrimSpace(e.ItemID)) + "?household=" + url.QueryEscape(in.householdID),
			})
		}
		out = append(out, section)
	}
	return out
}

// digestDetail is the line under an entry: the subject name, then the attention
// date or the localized "no date" text.
func digestDetail(lang string, strs map[string]string, e DigestEntry) string {
	when := strs["digest.date.none"]
	if e.AttentionOn != nil {
		when = localizedDate(lang, *e.AttentionOn)
	}
	if subject := singleLine(e.Subject); subject != "" {
		return subject + " · " + when
	}
	return when
}

// localizedDate formats a date in the locale. English uses "22 December 2026"
// and Czech uses "22. prosince 2026".
func localizedDate(lang string, day time.Time) string {
	if lang == "cs" {
		return fmt.Sprintf("%d. %s %d", day.Day(), czechMonthsGenitive[day.Month()-1], day.Year())
	}
	return day.Format("2 January 2006")
}

// digestFootnote is the "and N more" line for entries past the limit. It names
// Home as the place to see them. The plural form comes from pluralKey.
func digestFootnote(lang string, strs map[string]string, omitted int) string {
	if omitted == 0 {
		return ""
	}
	return fmt.Sprintf(strs["digest.more."+pluralKey(lang, omitted)], omitted)
}

// pluralKey returns the plural category of a count n for lang, using the integer
// rules of CLDR: Czech is "one" for 1, "few" for 2 to 4 and "many" otherwise
// (21 and 22 are "many", as in "21 položek"). English is "one" for 1 and "many"
// otherwise. English has no "few" form, so en.json repeats the "many" text under
// that key; both locales then carry the same key set.
func pluralKey(lang string, n int) string {
	if lang == "cs" {
		switch n {
		case 1:
			return "one"
		case 2, 3, 4:
			return "few"
		}
		return "many"
	}
	if n == 1 {
		return "one"
	}
	return "many"
}
