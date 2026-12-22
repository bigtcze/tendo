package email

import (
	"bytes"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	htmltemplate "html/template"
	"net/url"
	"strings"
	texttemplate "text/template"
)

//go:embed locales/*.json
var localeFiles embed.FS

// Content is one localized email. Paths are root-relative only ("/items/1"),
// so every link stays on the canonical public origin the renderer was built with.
type Content struct {
	Lang     string
	Subject  string
	Heading  string
	Body     []string
	Sections []Section
	// Action is the primary button. The zero value is the localized "Open Tendo"
	// link to the home page.
	Action Action
	// FooterLink is an optional link shown after the footer copy. The zero value
	// adds nothing, so messages without it render exactly as before.
	FooterLink Action
	// Footnote is an optional line after the sections, such as a count of entries
	// that are not listed. The zero value adds nothing.
	Footnote string
}

// Section is a titled group of entries, such as "Needs attention".
type Section struct {
	Title   string
	Entries []Entry
}

// Entry is one line in a section. Path is optional; without it the entry is
// plain text.
type Entry struct {
	Title  string
	Detail string
	Path   string
}

// Action is the primary call to action.
type Action struct {
	Label string
	Path  string
}

// Renderer builds the HTML and plain-text alternatives. Its only input that
// affects links is the canonical public origin, never a request Host header.
type Renderer struct {
	origin  string
	locales map[string]map[string]string
	html    *htmltemplate.Template
	text    *texttemplate.Template
}

// Rendered is the complete body of one message.
type Rendered struct {
	Subject string
	Text    string
	HTML    string
}

// NewRenderer returns a renderer for the canonical public origin. It returns an
// error for an origin that is not an absolute HTTP(S) origin with no path.
func NewRenderer(publicURL string) (*Renderer, error) {
	u, err := url.Parse(publicURL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" ||
		u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return nil, errors.New("public origin must be an absolute HTTP(S) origin without a path")
	}
	locales, err := loadLocales()
	if err != nil {
		return nil, err
	}
	html, err := htmltemplate.New("html").Parse(htmlLayout)
	if err != nil {
		return nil, err
	}
	text, err := texttemplate.New("text").Parse(textLayout)
	if err != nil {
		return nil, err
	}
	return &Renderer{origin: strings.TrimSuffix(publicURL, "/"), locales: locales, html: html, text: text}, nil
}

func loadLocales() (map[string]map[string]string, error) {
	out := map[string]map[string]string{}
	for _, lang := range []string{"en", "cs"} {
		raw, err := localeFiles.ReadFile("locales/" + lang + ".json")
		if err != nil {
			return nil, err
		}
		var strs map[string]string
		if err := json.Unmarshal(raw, &strs); err != nil {
			return nil, fmt.Errorf("locale %s: %w", lang, err)
		}
		out[lang] = strs
	}
	return out, nil
}

// Render produces the subject, plain-text and HTML body. Dynamic text is escaped
// by html/template. Plain text is emitted as-is, so it is never HTML-escaped.
func (r *Renderer) Render(c Content) (Rendered, error) {
	strs, ok := r.locales[c.Lang]
	if !ok {
		return Rendered{}, fmt.Errorf("unsupported language %q", c.Lang)
	}
	if c.Subject == "" || c.Heading == "" {
		return Rendered{}, errors.New("subject and heading are required")
	}
	view, err := r.view(c, strs)
	if err != nil {
		return Rendered{}, err
	}
	var htmlBuf, textBuf bytes.Buffer
	if err := r.html.Execute(&htmlBuf, view); err != nil {
		return Rendered{}, err
	}
	if err := r.text.Execute(&textBuf, view); err != nil {
		return Rendered{}, err
	}
	return Rendered{Subject: c.Subject, Text: textBuf.String(), HTML: htmlBuf.String()}, nil
}

// view is the template input shared by both alternatives. Links are absolute
// here, so the HTML and text versions always agree on the URL.
type view struct {
	Lang, Subject, Heading, Brand, Footer, ActionLabel, ActionURL string
	FooterLabel, FooterURL, Footnote                              string
	Body                                                          []string
	Sections                                                      []viewSection
}

type viewSection struct {
	Title   string
	Entries []viewEntry
}

type viewEntry struct {
	Title, Detail, URL string
}

func (r *Renderer) view(c Content, strs map[string]string) (view, error) {
	actionPath := c.Action.Path
	actionLabel := c.Action.Label
	if actionPath == "" {
		actionPath = "/"
	}
	if actionLabel == "" {
		actionLabel = strs["layout.action.default"]
	}
	actionURL, err := r.absolute(actionPath)
	if err != nil {
		return view{}, err
	}
	v := view{
		Lang: c.Lang, Subject: c.Subject, Heading: c.Heading, Body: c.Body,
		Brand: "Tendo", Footer: strs["layout.footer"],
		ActionLabel: actionLabel, ActionURL: actionURL,
		Footnote: c.Footnote,
	}
	if c.FooterLink.Path != "" {
		if c.FooterLink.Label == "" {
			return view{}, errors.New("footer link needs a label")
		}
		v.FooterLabel = c.FooterLink.Label
		if v.FooterURL, err = r.absolute(c.FooterLink.Path); err != nil {
			return view{}, err
		}
	}
	for _, s := range c.Sections {
		vs := viewSection{Title: s.Title}
		for _, e := range s.Entries {
			ve := viewEntry{Title: e.Title, Detail: e.Detail}
			if e.Path != "" {
				if ve.URL, err = r.absolute(e.Path); err != nil {
					return view{}, err
				}
			}
			vs.Entries = append(vs.Entries, ve)
		}
		v.Sections = append(v.Sections, vs)
	}
	return v, nil
}

// errLinkPath omits the path, which can carry a single-use token.
var errLinkPath = errors.New("link path must be root-relative")

// absolute joins a root-relative path to the canonical origin. Anything that is
// not a root-relative path is refused, which blocks absolute URLs, scheme-relative
// "//host" values and backslash tricks.
func (r *Renderer) absolute(path string) (string, error) {
	if !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") || strings.ContainsAny(path, "\\\r\n\t ") {
		return "", errLinkPath
	}
	u, err := url.Parse(path)
	if err != nil || u.Scheme != "" || u.Host != "" || u.User != nil {
		return "", errLinkPath
	}
	return r.origin + path, nil
}
