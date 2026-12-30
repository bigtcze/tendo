package postgres

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/item"
	"github.com/bigtcze/tendo/backend/internal/platform/database"
)

// TestOverviewMineOrUnassignedAgainstPostgres runs two members of one household through the real service and
// PostgreSQL. Overview's mineOrUnassigned filter shows each member only their own and unassigned items, before summary
// counts, group limits and pagination; the plain list (All items) keeps every household item for both members.
func TestOverviewMineOrUnassignedAgainstPostgres(t *testing.T) {
	appURL, adminURL := integrationURLs(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	admin, app := pool(t, ctx, adminURL), pool(t, ctx, appURL)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	var h, alice, bob, subject string
	for _, q := range []struct {
		sql string
		dst *string
	}{
		{`INSERT INTO households(name,timezone) VALUES('overview mine home','UTC') RETURNING id::text`, &h},
		{`INSERT INTO user_accounts(login) VALUES('overview_alice') RETURNING id::text`, &alice},
		{`INSERT INTO user_accounts(login) VALUES('overview_bob') RETURNING id::text`, &bob},
		{`INSERT INTO subjects(household_id,type,name) VALUES(
			(SELECT id FROM households WHERE name='overview mine home'),'person','overview subject') RETURNING id::text`, &subject},
	} {
		if err := admin.QueryRow(ctx, q.sql).Scan(q.dst); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := admin.Exec(ctx, `INSERT INTO household_memberships(user_id,household_id,role) VALUES($1::uuid,$3::uuid,'member'),($2::uuid,$3::uuid,'member')`, alice, bob, h); err != nil {
		t.Fatal(err)
	}
	// Four items each for Alice and Bob and four unassigned, so every page of 3 crosses the member boundary.
	titles := map[string]string{}
	for _, row := range []struct{ title, responsible string }{
		{"alice-1", alice}, {"alice-2", alice}, {"alice-3", alice}, {"alice-4", alice},
		{"bob-1", bob}, {"bob-2", bob}, {"bob-3", bob}, {"bob-4", bob},
		{"unassigned-1", ""}, {"unassigned-2", ""}, {"unassigned-3", ""}, {"unassigned-4", ""},
	} {
		var responsible any
		if row.responsible != "" {
			responsible = row.responsible
		}
		var id string
		if err := admin.QueryRow(ctx, `INSERT INTO items(household_id,subject_id,responsible_user_id,title) VALUES($1::uuid,$2::uuid,$3::uuid,$4) RETURNING id::text`, h, subject, responsible, row.title).Scan(&id); err != nil {
			t.Fatal(err)
		}
		titles[id] = row.title
	}

	repo := NewRepository(app)
	houses := func(_ context.Context, userID, householdID string) (string, error) {
		if householdID != h || (userID != alice && userID != bob) {
			return "", item.ErrNotFound
		}
		return "UTC", nil
	}
	svc := item.NewService(repo, houses, nil, nil, func() time.Time { return time.Date(2026, time.March, 2, 12, 0, 0, 0, time.UTC) })
	mineOnly := func(member string) []string { return visibleTitles(t, svc, member, h, titles, true) }

	for _, tc := range []struct {
		name, member string
		want         []string
	}{
		{"alice sees her own and unassigned only", alice, []string{"alice-1", "alice-2", "alice-3", "alice-4", "unassigned-1", "unassigned-2", "unassigned-3", "unassigned-4"}},
		{"bob sees his own and unassigned only", bob, []string{"bob-1", "bob-2", "bob-3", "bob-4", "unassigned-1", "unassigned-2", "unassigned-3", "unassigned-4"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := mineOnly(tc.member)
			if !slices.Equal(sorted(got), sorted(tc.want)) {
				t.Fatalf("visible=%v want=%v", got, tc.want)
			}
			// Summary counts follow the same rule: all eight are needs-attention, none belongs to the other member.
			summary, err := svc.Summary(ctx, tc.member, h, item.SummaryQuery{MineOrUnassigned: true})
			if err != nil {
				t.Fatal(err)
			}
			if summary.Total != int64(len(tc.want)) || summary.NeedsAttention != int64(len(tc.want)) {
				t.Fatalf("summary total=%d needsAttention=%d want %d", summary.Total, summary.NeedsAttention, len(tc.want))
			}
		})
	}

	t.Run("pagination walks only the visible items", func(t *testing.T) {
		seen := []string{}
		cursor := ""
		for pages := 0; pages < 10; pages++ {
			page, err := svc.List(ctx, alice, h, item.ListQuery{MineOrUnassigned: true, Limit: 3, Cursor: cursor, Sort: item.SortAttention, AttentionDate: "2026-03-02"})
			if err != nil {
				t.Fatalf("page %d: %v", pages, err)
			}
			for _, row := range page.Items {
				seen = append(seen, titles[row.ID])
			}
			if page.NextCursor == nil {
				break
			}
			cursor = *page.NextCursor
		}
		if !slices.Equal(sorted(seen), sorted([]string{"alice-1", "alice-2", "alice-3", "alice-4", "unassigned-1", "unassigned-2", "unassigned-3", "unassigned-4"})) {
			t.Fatalf("walked %v", seen)
		}
	})

	t.Run("filtered cursor is bound to the member who resolved it", func(t *testing.T) {
		page, err := svc.List(ctx, alice, h, item.ListQuery{MineOrUnassigned: true, Limit: 3, Sort: item.SortAttention, AttentionDate: "2026-03-02"})
		if err != nil || page.NextCursor == nil {
			t.Fatalf("first page err=%v next=%v", err, page.NextCursor)
		}
		_, err = svc.List(ctx, bob, h, item.ListQuery{MineOrUnassigned: true, Limit: 3, Cursor: *page.NextCursor, Sort: item.SortAttention, AttentionDate: "2026-03-02"})
		var invalid *item.InvalidQueryError
		if !errors.As(err, &invalid) || invalid.Parameter != "cursor" {
			t.Fatalf("Alice's cursor replayed as Bob err=%v, want invalid cursor", err)
		}
	})

	t.Run("plain list keeps every household item for both members", func(t *testing.T) {
		for _, member := range []string{alice, bob} {
			page, err := svc.List(ctx, member, h, item.ListQuery{Limit: 100})
			if err != nil {
				t.Fatal(err)
			}
			if len(page.Items) != len(titles) {
				t.Fatalf("member %s plain list=%d items, want %d", member, len(page.Items), len(titles))
			}
		}
	})
}

// visibleTitles lists every page of the Overview filter for one member and returns the titles it shows.
func visibleTitles(t *testing.T, svc *item.Service, member, h string, titles map[string]string, mine bool) []string {
	t.Helper()
	var out []string
	cursor := ""
	for {
		page, err := svc.List(context.Background(), member, h, item.ListQuery{MineOrUnassigned: mine, Limit: 100, Cursor: cursor})
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range page.Items {
			out = append(out, titles[row.ID])
		}
		if page.NextCursor == nil {
			return out
		}
		cursor = *page.NextCursor
	}
}

func sorted(values []string) []string {
	out := slices.Clone(values)
	slices.Sort(out)
	return out
}
