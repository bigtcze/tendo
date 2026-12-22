package reminder

import (
	"strconv"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/schedule"
)

func date(t *testing.T, y int, m int, d int) *schedule.Date {
	t.Helper()
	v, err := schedule.NewDate(y, time.Month(m), d)
	if err != nil {
		t.Fatalf("date: %v", err)
	}
	return &v
}

func today(t *testing.T) schedule.Date {
	t.Helper()
	v, err := schedule.NewDate(2026, time.May, 10)
	if err != nil {
		t.Fatalf("today: %v", err)
	}
	return v
}

func TestPlanAttentionAndAdvanceRules(t *testing.T) {
	now := today(t)
	cases := []struct {
		name     string
		advance  bool
		attn     *schedule.Date
		sent     []Sent
		wantKind []Kind
	}{
		{name: "null date needs attention without a record", attn: nil, wantKind: []Kind{KindAttention}},
		{name: "date before today needs attention", attn: date(t, 2026, 5, 9), wantKind: []Kind{KindAttention}},
		{name: "date on today needs attention", attn: date(t, 2026, 5, 10), wantKind: []Kind{KindAttention}},
		{name: "date tomorrow is upcoming and not advance", attn: date(t, 2026, 5, 11), wantKind: nil},
		{name: "advance on exact day when enabled", advance: true, attn: date(t, 2026, 5, 13), wantKind: []Kind{KindAdvance}},
		{name: "advance off on exact day", advance: false, attn: date(t, 2026, 5, 13), wantKind: nil},
		{name: "advance one day early is not sent", advance: true, attn: date(t, 2026, 5, 12), wantKind: nil},
		{name: "advance one day late is not sent", advance: true, attn: date(t, 2026, 5, 14), wantKind: nil},
		{
			name:    "advance already sent for the cycle",
			advance: true, attn: date(t, 2026, 5, 13),
			sent:     []Sent{{ItemID: "i1", Kind: KindAdvance, CycleOn: date(t, 2026, 5, 13), LastSentOn: *date(t, 2026, 5, 10)}},
			wantKind: nil,
		},
		{
			name:     "attention sent six days ago is not due",
			attn:     date(t, 2026, 5, 1),
			sent:     []Sent{{ItemID: "i1", Kind: KindAttention, CycleOn: date(t, 2026, 5, 1), LastSentOn: *date(t, 2026, 5, 4)}},
			wantKind: nil,
		},
		{
			name:     "attention sent seven days ago is due again",
			attn:     date(t, 2026, 5, 1),
			sent:     []Sent{{ItemID: "i1", Kind: KindAttention, CycleOn: date(t, 2026, 5, 1), LastSentOn: *date(t, 2026, 5, 3)}},
			wantKind: []Kind{KindAttention},
		},
		{
			name:     "advance record does not block attention cadence",
			attn:     date(t, 2026, 5, 9),
			sent:     []Sent{{ItemID: "i1", Kind: KindAdvance, CycleOn: date(t, 2026, 5, 9), LastSentOn: *date(t, 2026, 5, 6)}},
			wantKind: []Kind{KindAttention},
		},
		{
			name:     "new cycle is not blocked by an old cycle record",
			attn:     date(t, 2026, 5, 9),
			sent:     []Sent{{ItemID: "i1", Kind: KindAttention, CycleOn: date(t, 2026, 4, 9), LastSentOn: *date(t, 2026, 5, 9)}},
			wantKind: []Kind{KindAttention},
		},
		{
			name:     "null cycle keeps its own cadence",
			attn:     nil,
			sent:     []Sent{{ItemID: "i1", Kind: KindAttention, CycleOn: nil, LastSentOn: *date(t, 2026, 5, 9)}},
			wantKind: nil,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			sent := tc.sent
			for i := range sent {
				sent[i].ItemID = "i1"
			}
			due, err := Plan(now, tc.advance, []Candidate{{ItemID: "i1", SubjectID: "s1", Title: "t", AttentionOn: tc.attn}}, sent)
			if err != nil {
				t.Fatalf("Plan: %v", err)
			}
			got := make([]Kind, 0, len(due))
			for _, d := range due {
				got = append(got, d.Kind)
			}
			if !sameKinds(got, tc.wantKind) {
				t.Fatalf("kinds = %v, want %v", got, tc.wantKind)
			}
		})
	}
}

func TestPlanRejectsInvalidDate(t *testing.T) {
	if _, err := Plan(schedule.Date{}, false, nil, nil); err == nil {
		t.Fatal("expected invalid business date error")
	}
}

func TestPlanCoalescesOnlyCurrentDue(t *testing.T) {
	now := today(t)
	candidates := []Candidate{
		{ItemID: "a", AttentionOn: nil},
		{ItemID: "b", AttentionOn: date(t, 2026, 5, 1)},
		{ItemID: "c", AttentionOn: date(t, 2026, 6, 1)},
	}
	due, err := Plan(now, false, candidates, nil)
	if err != nil {
		t.Fatalf("Plan: %v", err)
	}
	if len(due) != 2 || due[0].Candidate.ItemID != "a" || due[1].Candidate.ItemID != "b" {
		t.Fatalf("due = %+v, want a and b only", due)
	}
}

func sameKinds(a, b []Kind) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// Planning must consider every candidate it is given, even when the list is
// long: an item past the first page must still be reminded.
func TestPlanConsidersEveryCandidateOfALongList(t *testing.T) {
	now := today(t)
	var cands []Candidate
	for i := 0; i < 1500; i++ {
		cands = append(cands, Candidate{ItemID: itemIDFor(i), AttentionOn: nil})
	}
	due, err := Plan(now, false, cands, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(due) != 1500 {
		t.Fatalf("due=%d, want all 1500 items reminded", len(due))
	}
}

func itemIDFor(i int) string {
	return "00000000-0000-4000-8000-" + strconv.Itoa(100000000000 + i)[1:]
}
