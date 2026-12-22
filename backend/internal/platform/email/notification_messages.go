package email

import (
	"errors"
	"fmt"
)

// This file builds the two account messages of the notification address (#841):
// the verification code and the test message. Both carry no household content
// and no user-supplied text. Only the code, its expiry and fixed localized copy
// appear, and the code is never part of the subject.

// notificationAccountPath is the one link either message carries: the account
// settings page. It is root-relative, so it stays on the canonical origin.
const notificationAccountPath = "/account"

// VerificationMessage renders the code mail in lang. The validity period is part
// of the fixed copy ("expires in 15 minutes"), so no timestamp is rendered.
func (r *Renderer) VerificationMessage(to, lang, code string) (Message, error) {
	if code == "" {
		return Message{}, errors.New("verification code is required")
	}
	strs, ok := r.locales[lang]
	if !ok {
		return Message{}, fmt.Errorf("unsupported language %q", lang)
	}
	body := []string{
		strs["notification.verification.body.1"],
		code,
		strs["notification.verification.body.2"],
	}
	return r.notificationMessage(to, lang, Content{
		Lang:    lang,
		Subject: strs["notification.verification.subject"],
		Heading: strs["notification.verification.heading"],
		Body:    body,
		Action:  Action{Label: strs["notification.verification.action"], Path: notificationAccountPath},
	})
}

// TestMessage renders the test mail in lang. It has no body data besides the
// fixed copy.
func (r *Renderer) TestMessage(to, lang string) (Message, error) {
	strs, ok := r.locales[lang]
	if !ok {
		return Message{}, fmt.Errorf("unsupported language %q", lang)
	}
	return r.notificationMessage(to, lang, Content{
		Lang:    lang,
		Subject: strs["notification.test.subject"],
		Heading: strs["notification.test.heading"],
		Body:    []string{strs["notification.test.body.1"], strs["notification.test.body.2"]},
		Action:  Action{Label: strs["notification.test.action"], Path: notificationAccountPath},
	})
}

func (r *Renderer) notificationMessage(to, lang string, c Content) (Message, error) {
	rendered, err := r.Render(c)
	if err != nil {
		return Message{}, err
	}
	return Message{To: to, Subject: rendered.Subject, Text: rendered.Text, HTML: rendered.HTML}, nil
}

// AcceptsRecipient reports whether the transport can send to address. It applies
// the same single-address rule the message builder enforces, so an address that
// passes here cannot be refused later for its form.
func AcceptsRecipient(address string) bool {
	_, err := singleAddress(address)
	return err == nil
}
