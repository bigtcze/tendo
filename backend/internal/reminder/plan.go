// Package reminder plans and sends the daily household email digest (#842).
//
// The planning functions here are pure: they decide which reminders are due for
// one recipient from the current items and the durable sent records. Storage,
// recipient routing and SMTP live in the service and its ports.
package reminder

import (
	"errors"

	"github.com/bigtcze/tendo/backend/internal/schedule"
)

const (
	// AdvanceDays is how far ahead of an attention date the optional advance
	// reminder is sent. The advance is sent only on that exact day.
	AdvanceDays = 3
	// CadenceDays is the minimum gap between repeated attention reminders for
	// one item cycle while the item still needs attention.
	CadenceDays = 7
)

// Kind names the two reminder types. Advance and attention keep separate sent
// records: an advance never changes the attention cadence.
type Kind string

const (
	KindAdvance   Kind = "advance"
	KindAttention Kind = "attention"
)

// Candidate is one item the recipient may be reminded about. AttentionOn nil
// means the item has no date and is a Needs attention item in its own cycle.
type Candidate struct {
	ItemID      string
	SubjectID   string
	Title       string
	AttentionOn *schedule.Date
}

// Sent is one durable record that a reminder was accepted by SMTP. CycleOn is
// the attention date of the cycle the reminder belongs to; nil is its own cycle.
type Sent struct {
	ItemID     string
	Kind       Kind
	CycleOn    *schedule.Date
	LastSentOn schedule.Date
}

// Due is one reminder the digest must carry.
type Due struct {
	Candidate Candidate
	Kind      Kind
	CycleOn   *schedule.Date
}

// ErrInvalidToday means the household business date is not a valid date.
var ErrInvalidToday = errors.New("reminder: invalid business date")

// Plan returns the reminders due today for one recipient, in candidate order.
//
// An attention reminder is due when its cycle has no attention record yet, or
// when the latest record for that cycle is at least CadenceDays old. An advance
// reminder is due only when advanceEnabled is set, the item has a date exactly
// AdvanceDays ahead, and that cycle has no advance record. A cycle that already
// started never gets an advance.
func Plan(today schedule.Date, advanceEnabled bool, candidates []Candidate, sent []Sent) ([]Due, error) {
	if !today.Valid() {
		return nil, ErrInvalidToday
	}
	advanceOn, err := today.AddDays(AdvanceDays)
	if err != nil {
		return nil, err
	}
	index := indexSent(sent)
	var due []Due
	for _, c := range candidates {
		attention, err := schedule.DeriveAttention(c.AttentionOn, today)
		if err != nil {
			return nil, err
		}
		if attention == schedule.NeedsAttention {
			ok, err := attentionDue(c, today, index)
			if err != nil {
				return nil, err
			}
			if ok {
				due = append(due, Due{Candidate: c, Kind: KindAttention, CycleOn: c.AttentionOn})
			}
		}
		if advanceEnabled && c.AttentionOn != nil && c.AttentionOn.Compare(advanceOn) == 0 &&
			!index.has(c.ItemID, KindAdvance, c.AttentionOn) {
			due = append(due, Due{Candidate: c, Kind: KindAdvance, CycleOn: c.AttentionOn})
		}
	}
	return due, nil
}

// sentKey identifies one sent record: item, kind and cycle. A nil cycle has
// its own key, matching the database's NULLS NOT DISTINCT uniqueness.
type sentKey struct {
	itemID string
	kind   Kind
	cycle  string
}

// sentIndex maps each key to its last sent day, so planning is a lookup per
// candidate rather than a scan of every record.
type sentIndex map[sentKey]schedule.Date

func keyOf(itemID string, kind Kind, cycle *schedule.Date) sentKey {
	k := sentKey{itemID: itemID, kind: kind}
	if cycle != nil {
		k.cycle = cycle.String()
	}
	return k
}

func indexSent(sent []Sent) sentIndex {
	idx := make(sentIndex, len(sent))
	for _, s := range sent {
		idx[keyOf(s.ItemID, s.Kind, s.CycleOn)] = s.LastSentOn
	}
	return idx
}

func (idx sentIndex) has(itemID string, kind Kind, cycle *schedule.Date) bool {
	_, ok := idx[keyOf(itemID, kind, cycle)]
	return ok
}

func attentionDue(c Candidate, today schedule.Date, idx sentIndex) (bool, error) {
	last, ok := idx[keyOf(c.ItemID, KindAttention, c.AttentionOn)]
	if !ok {
		return true, nil
	}
	next, err := last.AddDays(CadenceDays)
	if err != nil {
		return false, err
	}
	return !today.Before(next), nil
}
