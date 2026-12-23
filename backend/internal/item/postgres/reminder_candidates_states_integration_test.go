package postgres

import (
	"context"
	"fmt"
	"sort"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/database"
)

// Each row of this table is one item state. The candidate query must return only
// open items that are not done or archived, with an attention date that is
// unset, already due, or exactly the advance day. The item's constraints decide
// which combinations exist:
//
//   - workflow_state is one of open, in_progress, waiting, paused (the CHECK in
//     005_items.sql).
//   - done is set only by completing a one-off item, and the completion keeps the
//     item's previous workflow_state (completion_plan.go), so done=true can sit on
//     any state. Every row with done=true is therefore a real state.
//   - archived can be set on any state through an update.
//
// Each dated state is seeded at NULL, yesterday, today, today+1, today+2, today+3
// and today+4. The expected result depends only on whether the row is open, not
// done, not archived, and dated within the window.
func TestListReminderCandidatesFiltersWorkflowDoneAndArchived(t *testing.T) {
	appURL, adminURL := integrationURLs(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	admin, app := pool(t, ctx, adminURL), pool(t, ctx, appURL)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	var house, subject, member string
	if err := admin.QueryRow(ctx, `INSERT INTO households(name,timezone) VALUES('reminder-states','UTC') RETURNING id::text`).Scan(&house); err != nil {
		t.Fatal(err)
	}
	if err := admin.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES('states_member_'||substr(gen_random_uuid()::text,1,8)) RETURNING id::text`).Scan(&member); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, `INSERT INTO household_memberships(user_id,household_id,role) VALUES($1::uuid,$2::uuid,'member')`, member, house); err != nil {
		t.Fatal(err)
	}
	if err := admin.QueryRow(ctx, `INSERT INTO subjects(household_id,type,name) VALUES($1::uuid,'person','states') RETURNING id::text`, house).Scan(&subject); err != nil {
		t.Fatal(err)
	}

	today := time.Date(2026, time.May, 10, 0, 0, 0, 0, time.UTC)
	// Dates relative to today. nil means no attention date.
	dates := map[string]*time.Time{}
	for _, off := range []int{-1, 0, 1, 2, 3, 4} {
		d := today.AddDate(0, 0, off)
		dates[fmt.Sprintf("%+d", off)] = &d
	}
	dates["null"] = nil

	type row struct {
		state, label   string
		done, archived bool
		date           *time.Time
		wantCandidate  bool
	}
	states := []string{"open", "in_progress", "waiting", "paused"}
	var rows []row
	for _, st := range states {
		for label, d := range dates {
			// A dated row is a candidate only when it is open, not done and not
			// archived, and the date is NULL, <= today, or exactly today+3.
			ok := st == "open" && (d == nil || !d.After(today) || d.Equal(today.AddDate(0, 0, 3)))
			rows = append(rows, row{state: st, label: label, date: d, wantCandidate: ok})
			// done and archived, each on its own, and both together, are never candidates.
			for _, flags := range []struct{ done, archived bool }{{true, false}, {false, true}, {true, true}} {
				rows = append(rows, row{state: st, label: label, date: d, done: flags.done, archived: flags.archived, wantCandidate: false})
			}
		}
	}

	wantIDs := map[string]bool{}
	for i, r := range rows {
		var attention any
		if r.date != nil {
			attention = r.date.Format("2006-01-02")
		}
		title := fmt.Sprintf("row-%03d-%s-%s-d%t-a%t", i, r.state, r.label, r.done, r.archived)
		var id string
		if err := admin.QueryRow(ctx, `INSERT INTO items(household_id,subject_id,title,workflow_state,done,archived,attention_on,attention_anchor_day)
			VALUES($1::uuid,$2::uuid,$3,$4,$5,$6,$7::date,CASE WHEN $7::date IS NULL THEN NULL ELSE extract(day FROM $7::date)::int END)
			RETURNING id::text`, house, subject, title, r.state, r.done, r.archived, attention).Scan(&id); err != nil {
			t.Fatalf("seed %s: %v", title, err)
		}
		if r.wantCandidate {
			wantIDs[id] = true
		}
	}
	// Two more open candidates share today's date with the open, today row above,
	// so the returned order of tied rows is checked. The higher id is inserted
	// first. Removing the whole ORDER BY fails this test; removing only the id
	// tie-break does not, probably because the index in 015_item_attention_sort.sql
	// already ends in attention_on, id.
	for _, id := range []string{"00000000-0000-0000-0000-000000000002", "00000000-0000-0000-0000-000000000001"} {
		if _, err := admin.Exec(ctx, `INSERT INTO items(id,household_id,subject_id,title,workflow_state,done,archived,attention_on,attention_anchor_day)
			VALUES($1::uuid,$2::uuid,$3::uuid,$4,'open',false,false,$5::date,extract(day FROM $5::date)::int)`, id, house, subject, "tie-"+id, today.Format("2006-01-02")); err != nil {
			t.Fatalf("seed tie candidate %s: %v", id, err)
		}
		wantIDs[id] = true
	}

	advanceOn := today.AddDate(0, 0, 3)
	got, err := NewRepository(app).ListReminderCandidates(ctx, house, member, today, advanceOn)
	if err != nil {
		t.Fatalf("ListReminderCandidates: %v", err)
	}
	gotIDs := map[string]bool{}
	for _, c := range got {
		id := c.ItemID
		if gotIDs[id] {
			t.Fatalf("item %s returned twice", id)
		}
		gotIDs[id] = true
		if !wantIDs[id] {
			t.Fatalf("item %s (%q, date %v) is a candidate, want none: only open, not done, not archived, dated NULL/<=today/today+3 may appear", id, c.Title, c.AttentionOn)
		}
	}
	for id := range wantIDs {
		if !gotIDs[id] {
			t.Fatalf("open candidate %s is missing from the candidate list", id)
		}
	}
	// The query orders undated items first, then by attention date, then by id.
	// Canonical UUID text sorts like the UUID bytes PostgreSQL compares.
	less := func(i, j int) bool {
		a, b := got[i], got[j]
		if (a.AttentionOn == nil) != (b.AttentionOn == nil) {
			return a.AttentionOn == nil
		}
		if a.AttentionOn != nil && !a.AttentionOn.Equal(*b.AttentionOn) {
			return a.AttentionOn.Before(*b.AttentionOn)
		}
		return a.ItemID < b.ItemID
	}
	if !sort.SliceIsSorted(got, less) {
		t.Fatalf("candidates are not in query order (undated first, then attention date, then id): %v", got)
	}
}
