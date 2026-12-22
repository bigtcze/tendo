package identity

import (
	"context"
	"errors"
)

// ReminderRecipient is one account's reminder eligibility at a single read. It
// never carries a household: membership is the caller's concern (#842).
type ReminderRecipient struct {
	// Address is the destination. Empty unless Eligible.
	Address string
	// Language is "en" or "cs" as stored, or the default when no row exists.
	Language string
	// AdvanceReminder reports the stored advance-reminder preference.
	AdvanceReminder bool
	// Eligible is true only when the account is live, has opted in and has a
	// usable destination resolved by the same rule the settings page uses.
	Eligible bool
}

// ReminderRecipientReader resolves recipients for reminder digests.
type ReminderRecipientReader interface {
	LoadEmailNotifications(ctx context.Context, userID string) (EmailNotificationSnapshot, error)
}

// ReadReminderRecipient returns the reminder eligibility of userID. A missing or
// deleted account is not an error for the reminder job: it is simply not a
// recipient, so the result is not Eligible.
func ReadReminderRecipient(ctx context.Context, reader ReminderRecipientReader, userID string) (ReminderRecipient, error) {
	snap, err := reader.LoadEmailNotifications(ctx, userID)
	if errors.Is(err, ErrUnauthenticated) {
		return ReminderRecipient{}, nil
	}
	if err != nil {
		return ReminderRecipient{}, err
	}
	row := currentRow(snap.Row, snap.HasRow)
	out := ReminderRecipient{Language: row.Language, AdvanceReminder: row.AdvanceReminder}
	if !row.Enabled {
		return out, nil
	}
	destination, ok := destinationOf(snap)
	if !ok {
		return out, nil
	}
	out.Address = destination.Address
	out.Eligible = true
	return out, nil
}
