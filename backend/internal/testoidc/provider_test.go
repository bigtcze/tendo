package testoidc

import (
	"crypto/sha256"
	"encoding/base64"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func TestTokenPKCESingleUseAndRedirectBinding(t *testing.T) {
	p, err := New()
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	redirect := p.Issuer() + "/callback"
	p.RedirectURI = redirect
	verifier := "correct-verifier-value"
	challenge := func(v string) string {
		sum := sha256.Sum256([]byte(v))
		return base64.RawURLEncoding.EncodeToString(sum[:])
	}
	authorize := func(red string) string {
		u, _ := url.Parse(p.Issuer() + "/authorize")
		q := u.Query()
		q.Set("client_id", p.ClientID)
		q.Set("response_type", "code")
		q.Set("code_challenge_method", "S256")
		q.Set("code_challenge", challenge(verifier))
		q.Set("redirect_uri", red)
		q.Set("state", "s")
		q.Set("nonce", "n")
		u.RawQuery = q.Encode()
		resp, e := noRedirectClient().Get(u.String())
		if e != nil {
			t.Fatal(e)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusFound {
			t.Fatalf("authorize status=%d", resp.StatusCode)
		}
		loc, e := url.Parse(resp.Header.Get("Location"))
		if e != nil {
			t.Fatal(e)
		}
		code := loc.Query().Get("code")
		if code == "" {
			t.Fatalf("authorize redirect lacked code: %q", resp.Header.Get("Location"))
		}
		return code
	}
	post := func(code, verify, red string) int {
		form := url.Values{"client_id": {p.ClientID}, "client_secret": {p.ClientSecret}, "code": {code}, "code_verifier": {verify}, "redirect_uri": {red}}
		resp, e := http.Post(p.Issuer()+"/token", "application/x-www-form-urlencoded", strings.NewReader(form.Encode()))
		if e != nil {
			t.Fatal(e)
		}
		defer resp.Body.Close()
		_, _ = io.ReadAll(resp.Body)
		return resp.StatusCode
	}
	if got := post(authorize(redirect), "", redirect); got == http.StatusOK {
		t.Fatal("missing PKCE accepted")
	}
	if got := post(authorize(redirect), "wrong-verifier", redirect); got == http.StatusOK {
		t.Fatal("wrong PKCE accepted")
	}
	goodCode := authorize(redirect)
	if got := post(goodCode, verifier, redirect); got != http.StatusOK {
		t.Fatalf("valid exchange status=%d", got)
	}
	if got := post(goodCode, verifier, redirect); got == http.StatusOK {
		t.Fatal("reused code accepted")
	}
	mismatchCode := authorize(redirect)
	if got := post(mismatchCode, verifier, p.Issuer()+"/wrong"); got == http.StatusOK {
		t.Fatal("redirect mismatch accepted")
	}
}
func noRedirectClient() *http.Client {
	return &http.Client{CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
}

// TestAuthorizeRedirectBindsToRegisteredCallback checks /authorize on the success path and both denial paths. An
// accepted registration (http or https, with an existing query parameter) receives a redirect built from the
// registration. Anything else fails closed with 400, no Location and no code. The invalid-registration cases send the
// same invalid value as the request, so only the registration check can reject them.
func TestAuthorizeRedirectBindsToRegisteredCallback(t *testing.T) {
	outcomes := []struct {
		name   string
		query  url.Values
		fault  bool // Faults.Deny set on the provider
		denied bool // the response must be the access_denied redirect
	}{
		{name: "success"},
		{name: "denied by query", query: url.Values{"deny": {"1"}}, denied: true},
		{name: "denied by fault", fault: true, denied: true},
	}
	cases := []struct {
		name       string
		registered string
		requested  string
		accepted   bool
	}{
		{name: "https with existing query", registered: "https://app.test/api/v1/auth/oidc/callback?tenant=t1", requested: "https://app.test/api/v1/auth/oidc/callback?tenant=t1", accepted: true},
		{name: "http", registered: "http://localhost:3000/api/v1/auth/oidc/callback", requested: "http://localhost:3000/api/v1/auth/oidc/callback", accepted: true},
		{name: "unregistered", requested: "https://app.test/cb"},
		{name: "registration with fragment", registered: "https://app.test/cb#frag", requested: "https://app.test/cb#frag"},
		{name: "registration with unsupported scheme", registered: "ftp://app.test/cb", requested: "ftp://app.test/cb"},
		{name: "registration without host", registered: "https://:443/cb", requested: "https://:443/cb"},
		{name: "registration not parseable", registered: "https://app.test/%zz", requested: "https://app.test/%zz"},
		{name: "malformed requested", registered: "https://app.test/cb", requested: "https://app.test/%zz"},
		{name: "mismatched requested", registered: "https://app.test/cb", requested: "https://evil.test/cb"},
		{name: "trailing slash requested", registered: "https://app.test/cb", requested: "https://app.test/cb/"},
	}
	for _, c := range cases {
		for _, outcome := range outcomes {
			t.Run(outcome.name+"/"+c.name, func(t *testing.T) {
				p, err := New()
				if err != nil {
					t.Fatal(err)
				}
				defer p.Close()
				p.RedirectURI = c.registered
				p.Faults.Deny = outcome.fault
				q := url.Values{"client_id": {p.ClientID}, "response_type": {"code"}, "code_challenge_method": {"S256"}, "code_challenge": {"challenge-value"}, "redirect_uri": {c.requested}, "state": {"s"}}
				for k, v := range outcome.query {
					q[k] = v
				}
				resp, err := noRedirectClient().Get(p.Issuer() + "/authorize?" + q.Encode())
				if err != nil {
					t.Fatal(err)
				}
				defer resp.Body.Close()
				body, err := io.ReadAll(resp.Body)
				if err != nil {
					t.Fatal(err)
				}
				location := resp.Header.Get("Location")
				if !c.accepted {
					p.mu.Lock()
					issued := len(p.codes)
					p.mu.Unlock()
					if resp.StatusCode != http.StatusBadRequest || string(body) != "invalid request\n" || location != "" || issued != 0 {
						t.Fatalf("status=%d location=%q body=%q codes=%d, want 400 invalid request, no Location, no code", resp.StatusCode, location, body, issued)
					}
					return
				}
				if resp.StatusCode != http.StatusFound {
					t.Fatalf("status=%d body=%q, want 302", resp.StatusCode, body)
				}
				want, err := url.Parse(c.registered)
				if err != nil {
					t.Fatal(err)
				}
				got, err := url.Parse(location)
				if err != nil {
					t.Fatal(err)
				}
				if got.Scheme != want.Scheme || got.Host != want.Host || got.Path != want.Path || got.Query().Get("tenant") != want.Query().Get("tenant") {
					t.Fatalf("redirect target=%q, want registered callback %q", got, want)
				}
				if got.Query().Get("state") != "s" {
					t.Fatalf("state=%q, want s", got.Query().Get("state"))
				}
				if outcome.denied {
					if got.Query().Get("error") != "access_denied" || got.Query().Get("code") != "" {
						t.Fatalf("denied redirect=%q, want error=access_denied without code", got)
					}
					return
				}
				if got.Query().Get("code") == "" || got.Query().Get("error") != "" {
					t.Fatalf("success redirect=%q, want code without error", got)
				}
			})
		}
	}
}

func TestParseEmails(t *testing.T) {
	emails, err := ParseEmails("subject-1=anna@example.test:true, subject-2=bob@example.test:string,subject-3=c@example.test:false")
	if err != nil {
		t.Fatal(err)
	}
	if len(emails) != 3 || emails["subject-1"].Verified != true || emails["subject-1"].Address != "anna@example.test" {
		t.Fatalf("emails=%+v", emails)
	}
	if emails["subject-2"].Verified != "true" || emails["subject-3"].Verified != false {
		t.Fatalf("emails=%+v", emails)
	}
	if _, err := ParseEmails("subject-1=anna@example.test:maybe"); err == nil {
		t.Fatal("invalid verification mode accepted")
	}
	if _, err := ParseEmails("subject-1"); err == nil {
		t.Fatal("malformed entry accepted")
	}
}
