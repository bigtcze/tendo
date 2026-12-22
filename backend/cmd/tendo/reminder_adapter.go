package main

import (
	"context"
	"errors"
	"time"

	householdpostgres "github.com/bigtcze/tendo/backend/internal/household/postgres"
	identityapp "github.com/bigtcze/tendo/backend/internal/identity"
	itempostgres "github.com/bigtcze/tendo/backend/internal/item/postgres"
	"github.com/bigtcze/tendo/backend/internal/platform/email"
	"github.com/bigtcze/tendo/backend/internal/reminder"
	"github.com/bigtcze/tendo/backend/internal/schedule"
)

// reminderHouseholdReader lists households and their current members.
type reminderHouseholdReader interface {
	ListReminderHouseholds(ctx context.Context) ([]householdpostgres.ReminderHousehold, error)
	ListCurrentMemberIDs(ctx context.Context, householdID string) ([]string, error)
	IsCurrentMember(ctx context.Context, householdID, userID string) (bool, error)
}

// reminderItemReader lists the items one recipient may be reminded about.
type reminderItemReader interface {
	ListReminderCandidates(ctx context.Context, householdID, recipientID string, today, advanceOn time.Time) ([]itempostgres.ReminderCandidate, error)
}

// reminderSubjectReader resolves subject names within one household.
type reminderSubjectReader interface {
	SubjectNames(ctx context.Context, householdID string, subjectIDs []string) (map[string]string, error)
}

// reminderNotificationReader reads a recipient's notification state.
type reminderNotificationReader interface {
	LoadEmailNotifications(ctx context.Context, userID string) (identityapp.EmailNotificationSnapshot, error)
}

// reminderPorts implements reminder.Ports over the owning modules and the mail
// transport. It holds no state of its own and never routes by subject, creator,
// admin status or default household.
type reminderPorts struct {
	households reminderHouseholdReader
	items      reminderItemReader
	subjects   reminderSubjectReader
	notify     reminderNotificationReader
	renderer   *email.Renderer
	sender     *email.Sender
}

// Households lists every household that may have a digest run.
func (p reminderPorts) Households(ctx context.Context) ([]reminder.Household, error) {
	rows, err := p.households.ListReminderHouseholds(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]reminder.Household, 0, len(rows))
	for _, r := range rows {
		out = append(out, reminder.Household{ID: r.ID, Name: r.Name, Timezone: r.Timezone, CreatedAt: r.CreatedAt})
	}
	return out, nil
}

// MemberIDs returns the household's current members.
func (p reminderPorts) MemberIDs(ctx context.Context, householdID string) ([]string, error) {
	return p.households.ListCurrentMemberIDs(ctx, householdID)
}

// Recipient reads the member's preferences and destination, fresh for this send.
// Membership is rechecked here, so a removed member never receives mail.
func (p reminderPorts) Recipient(ctx context.Context, householdID, userID string) (reminder.Recipient, error) {
	member, err := p.households.IsCurrentMember(ctx, householdID, userID)
	if err != nil {
		return reminder.Recipient{}, err
	}
	if !member {
		return reminder.Recipient{}, nil
	}
	r, err := identityapp.ReadReminderRecipient(ctx, p.notify, userID)
	if err != nil {
		return reminder.Recipient{}, err
	}
	return reminder.Recipient{Address: r.Address, Language: r.Language, AdvanceReminder: r.AdvanceReminder, Eligible: r.Eligible}, nil
}

// Candidates returns the items the recipient may be reminded about today.
func (p reminderPorts) Candidates(ctx context.Context, householdID, userID string, today, advanceOn schedule.Date) ([]reminder.Candidate, error) {
	rows, err := p.items.ListReminderCandidates(ctx, householdID, userID, dateOf(today), dateOf(advanceOn))
	if err != nil {
		return nil, err
	}
	out := make([]reminder.Candidate, 0, len(rows))
	for _, r := range rows {
		c := reminder.Candidate{ItemID: r.ItemID, SubjectID: r.SubjectID, Title: r.Title}
		if r.AttentionOn != nil {
			d, err := schedule.NewDate(r.AttentionOn.Year(), r.AttentionOn.Month(), r.AttentionOn.Day())
			if err != nil {
				return nil, err
			}
			c.AttentionOn = &d
		}
		out = append(out, c)
	}
	return out, nil
}

// errRecipientRefused is an address the mail layer refuses before any connection.
// It is permanent: the same address is refused on every attempt. Only this
// sentinel is permanent in the "message" stage; other message-stage failures
// (for example an OS randomness fault while building the Message-ID) stay transient.
var errRecipientRefused = errors.New("reminder: recipient address refused")

// Send builds the digest for the due reminders, renders it in the recipient's
// language and hands it to SMTP. Subject names are read for this household only.
func (p reminderPorts) Send(ctx context.Context, d reminder.Digest, recipient reminder.Recipient, due []reminder.Due) error {
	if !email.AcceptsRecipient(recipient.Address) {
		return errRecipientRefused
	}
	ids := make([]string, 0, len(due))
	for _, item := range due {
		ids = append(ids, item.Candidate.SubjectID)
	}
	names, err := p.subjects.SubjectNames(ctx, d.HouseholdID, ids)
	if err != nil {
		return err
	}
	digest := email.Digest{HouseholdID: d.HouseholdID, HouseholdName: d.HouseholdName}
	for _, item := range due {
		entry := email.DigestEntry{
			ItemID:      item.Candidate.ItemID,
			Title:       item.Candidate.Title,
			Subject:     names[item.Candidate.SubjectID],
			AttentionOn: attentionTime(item.Candidate.AttentionOn),
		}
		// An advance reminder is coming up; an attention reminder needs attention now.
		if item.Kind == reminder.KindAdvance {
			digest.Upcoming = append(digest.Upcoming, entry)
		} else {
			digest.NeedsAttention = append(digest.NeedsAttention, entry)
		}
	}
	msg, err := p.renderer.DigestMessage(recipient.Address, recipient.Language, digest)
	if err != nil {
		return err
	}
	return p.sender.Send(ctx, msg)
}

// attentionTime converts a schedule date for the digest, which takes a time.Time.
func attentionTime(d *schedule.Date) *time.Time {
	if d == nil {
		return nil
	}
	t := dateOf(*d)
	return &t
}

// dateOf converts a schedule date to the time.Time the database layer takes.
func dateOf(d schedule.Date) time.Time {
	return time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, time.UTC)
}

// classifySMTP maps a transport error to the reminder's retry outcome. An
// address the mail layer refuses locally and a 5xx reply at recipient or data
// time are permanent; everything else is transient.
func classifySMTP(err error) reminder.Outcome {
	// A recipient the transport refuses locally will be refused on every attempt.
	if errors.Is(err, errRecipientRefused) {
		return reminder.Permanent
	}
	var smtpErr *email.Error
	if errors.As(err, &smtpErr) && smtpErr.Code >= 500 && smtpErr.Code < 600 &&
		(smtpErr.Stage == "rcpt" || smtpErr.Stage == "data") {
		return reminder.Permanent
	}
	return reminder.Transient
}
