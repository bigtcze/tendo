package postgres

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/platform/database"
)

// More candidates than one page must all be returned. The seeded household has
// reminderPageSize+ items, so ListReminderCandidates must page through the keyset
// and return every one, including the ones past the first page.
func TestListReminderCandidatesPagesThroughAllItems(t *testing.T) {
	appURL, adminURL := integrationURLs(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	admin, app := pool(t, ctx, adminURL), pool(t, ctx, appURL)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	var house, subject, member string
	if err := admin.QueryRow(ctx, `INSERT INTO households(name,timezone) VALUES('reminder-paging','UTC') RETURNING id::text`).Scan(&house); err != nil {
		t.Fatal(err)
	}
	if err := admin.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES('paging_member_'||substr(gen_random_uuid()::text,1,8)) RETURNING id::text`).Scan(&member); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, `INSERT INTO household_memberships(user_id,household_id,role) VALUES($1::uuid,$2::uuid,'member')`, member, house); err != nil {
		t.Fatal(err)
	}
	if err := admin.QueryRow(ctx, `INSERT INTO subjects(household_id,type,name) VALUES($1::uuid,'person','paging') RETURNING id::text`, house).Scan(&subject); err != nil {
		t.Fatal(err)
	}
	const total = 1200 // more than two pages of 500
	for i := 0; i < total; i++ {
		if _, err := admin.Exec(ctx, `INSERT INTO items(household_id,subject_id,title) VALUES($1::uuid,$2::uuid,$3)`, house, subject, fmt.Sprintf("item-%05d", i)); err != nil {
			t.Fatal(err)
		}
	}
	today := time.Date(2026, time.May, 10, 0, 0, 0, 0, time.UTC)
	repo := NewRepository(app)
	got, err := repo.ListReminderCandidates(ctx, house, member, today, today.AddDate(0, 0, 3))
	if err != nil {
		t.Fatalf("ListReminderCandidates: %v", err)
	}
	if len(got) != total {
		t.Fatalf("candidates=%d, want all %d (paging must not drop items past one page)", len(got), total)
	}
	seen := map[string]bool{}
	for _, c := range got {
		if seen[c.ItemID] {
			t.Fatalf("item %s returned twice across pages", c.ItemID)
		}
		seen[c.ItemID] = true
	}
}

// Paging must also hold across dated rows: a page boundary that falls inside
// the dated section must neither skip nor repeat items. Here every item is due
// today, so each one is a candidate, and the list is compared to the full set.
func TestListReminderCandidatesPagesDatedRowsWithoutGapsOrRepeats(t *testing.T) {
	appURL, adminURL := integrationURLs(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	admin, app := pool(t, ctx, adminURL), pool(t, ctx, appURL)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	var house, subject, member string
	if err := admin.QueryRow(ctx, `INSERT INTO households(name,timezone) VALUES('reminder-dated','UTC') RETURNING id::text`).Scan(&house); err != nil {
		t.Fatal(err)
	}
	if err := admin.QueryRow(ctx, `INSERT INTO user_accounts(login) VALUES('dated_member_'||substr(gen_random_uuid()::text,1,8)) RETURNING id::text`).Scan(&member); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, `INSERT INTO household_memberships(user_id,household_id,role) VALUES($1::uuid,$2::uuid,'member')`, member, house); err != nil {
		t.Fatal(err)
	}
	if err := admin.QueryRow(ctx, `INSERT INTO subjects(household_id,type,name) VALUES($1::uuid,'person','dated') RETURNING id::text`, house).Scan(&subject); err != nil {
		t.Fatal(err)
	}
	// 700 dated items on the same day (ties broken by id) plus 300 undated ones,
	// so both the NULL section and the dated section span a page boundary.
	const dated, undated = 700, 300
	for i := 0; i < dated; i++ {
		if _, err := admin.Exec(ctx, `INSERT INTO items(household_id,subject_id,title,attention_on,attention_anchor_day) VALUES($1::uuid,$2::uuid,$3,'2026-05-10'::date,10)`, house, subject, fmt.Sprintf("dated-%04d", i)); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < undated; i++ {
		if _, err := admin.Exec(ctx, `INSERT INTO items(household_id,subject_id,title) VALUES($1::uuid,$2::uuid,$3)`, house, subject, fmt.Sprintf("undated-%04d", i)); err != nil {
			t.Fatal(err)
		}
	}
	today := time.Date(2026, time.May, 10, 0, 0, 0, 0, time.UTC)
	got, err := NewRepository(app).ListReminderCandidates(ctx, house, member, today, today.AddDate(0, 0, 3))
	if err != nil {
		t.Fatalf("ListReminderCandidates: %v", err)
	}
	if len(got) != dated+undated {
		t.Fatalf("candidates=%d, want %d", len(got), dated+undated)
	}
	seen := map[string]bool{}
	for _, c := range got {
		if seen[c.ItemID] {
			t.Fatalf("item %s returned twice across pages", c.ItemID)
		}
		seen[c.ItemID] = true
	}
	// Ordering contract: undated rows first, then dated rows by date.
	for i, c := range got {
		if i < undated && c.AttentionOn != nil {
			t.Fatalf("row %d: dated item before the undated section ended", i)
		}
		if i >= undated && c.AttentionOn == nil {
			t.Fatalf("row %d: undated item after the dated section began", i)
		}
	}
}
