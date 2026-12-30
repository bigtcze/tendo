// Package itemtest provides an in-memory item.Repository for tests. It follows
// the repository contract: every operation is household-scoped, updates are
// version-checked, and listing is ordered by id.
package itemtest

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/bigtcze/tendo/backend/internal/item"
	"github.com/bigtcze/tendo/backend/internal/schedule"
)

type Repo struct {
	mu    sync.Mutex
	rows  map[string]item.Item
	Calls int
	// Err, when set, is returned by every operation.
	Err error
	// Clock stamps created and updated times.
	Clock       time.Time
	seq         int
	completions []item.Completion
	creations   map[string][]byte
	creationIDs map[string]string
}

func New() *Repo {
	return &Repo{rows: map[string]item.Item{}, creations: map[string][]byte{}, creationIDs: map[string]string{}, Clock: time.Date(2026, 10, 7, 10, 0, 0, 0, time.UTC)}
}

// Seed stores a row as-is.
func (r *Repo) Seed(i item.Item) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.rows[i.ID] = i
}

// Row returns the stored row, bypassing the service.
func (r *Repo) Row(id string) (item.Item, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	i, ok := r.rows[id]
	return i, ok
}

func (r *Repo) Count() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.rows)
}

func (r *Repo) CompletionCount() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.completions)
}

// SeedCompletion adds a receipt directly for pagination tests.
func (r *Repo) SeedCompletion(c item.Completion) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.completions = append(r.completions, c)
}

func replayUndoneCompletion(original item.Completion) item.Completion {
	if original.CycleAttentionOn == nil {
		return original
	}
	if original.Recurrence == nil {
		original.NextAttentionOn, original.NextAnchorDay = nil, nil
		return original
	}
	anchor := original.CycleAttentionOn.Day()
	if original.CycleAnchorDay != nil {
		anchor = *original.CycleAnchorDay
	}
	current, err := schedule.NewCycle(*original.CycleAttentionOn, anchor)
	if err != nil {
		return original
	}
	next, err := schedule.NextCycle(&current, original.CompletedOn, *original.Recurrence)
	if err == nil {
		if next == nil {
			original.NextAttentionOn, original.NextAnchorDay = nil, nil
		} else {
			on, anchor := next.On, next.AnchorDay
			original.NextAttentionOn, original.NextAnchorDay = &on, &anchor
		}
	}
	return original
}

func (r *Repo) Complete(_ context.Context, householdID, itemID, key string, fingerprint [32]byte, decide item.CompletionDecider) (item.Completion, bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	current, ok := r.rows[itemID]
	if !ok || current.HouseholdID != householdID {
		return item.Completion{}, false, item.ErrNotFound
	}
	var existing *item.Completion
	for i := range r.completions {
		if r.completions[i].ItemID == itemID && r.completions[i].IdempotencyKey == key {
			if r.completions[i].UndoneAt != nil {
				original := replayUndoneCompletion(r.completions[i])
				existing = &original
			} else {
				existing = &r.completions[i]
			}
			break
		}
	}
	plan, err := decide(current, existing)
	if err != nil {
		return item.Completion{}, false, err
	}
	if existing != nil {
		return *existing, true, nil
	}
	r.seq++
	plan.Receipt.ID = "0198a2f0-7c1e-7a53-9b0e-" + pad(r.seq)
	plan.Receipt.Fingerprint = fingerprint
	plan.Receipt.CreatedAt = r.Clock
	plan.Item.UpdatedAt = r.Clock.Add(time.Hour)
	r.rows[itemID] = plan.Item
	r.completions = append(r.completions, plan.Receipt)
	return plan.Receipt, false, nil
}
func completionIndex(completions []item.Completion, householdID, itemID, completionID string) int {
	for i := range completions {
		c := completions[i]
		if c.ID == completionID && c.ItemID == itemID && c.HouseholdID == householdID {
			return i
		}
	}
	return -1
}

func latestActiveCompletionVersion(completions []item.Completion, itemID string) *int64 {
	var latest *int64
	for i := range completions {
		c := completions[i]
		if c.ItemID == itemID && c.UndoneAt == nil && (latest == nil || c.ItemVersionBefore > *latest) {
			version := c.ItemVersionBefore
			latest = &version
		}
	}
	return latest
}

func restoreLastCompletion(itemID string, completions []item.Completion, current *item.Item) {
	current.LastCompletedOn = nil
	var lastVersion int64
	for i := range completions {
		c := completions[i]
		if c.ItemID == itemID && c.UndoneAt == nil && c.ItemVersionBefore > lastVersion {
			date := c.CompletedOn
			current.LastCompletedOn = &date
			lastVersion = c.ItemVersionBefore
		}
	}
}

func (r *Repo) UndoCompletion(_ context.Context, householdID, itemID, completionID string, decide item.CompletionUndoDecider) (item.Completion, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	current, ok := r.rows[itemID]
	if !ok || current.HouseholdID != householdID {
		return item.Completion{}, item.ErrNotFound
	}
	idx := completionIndex(r.completions, householdID, itemID, completionID)
	if idx < 0 {
		return item.Completion{}, item.ErrNotFound
	}
	latest := latestActiveCompletionVersion(r.completions, itemID)
	plan, err := decide(current, r.completions[idx], latest)
	if err != nil {
		return item.Completion{}, err
	}
	if plan.Apply {
		plan.Receipt.UndoneAt = ptrTime(plan.UndoneAt)
		userID := plan.UndoneByUserID
		plan.Receipt.UndoneByUserID = &userID
		plan.Item.UpdatedAt = r.Clock
		r.rows[itemID] = plan.Item
		r.completions[idx] = plan.Receipt
		restoreLastCompletion(itemID, r.completions, &current)
		plan.Item.LastCompletedOn = current.LastCompletedOn
		r.rows[itemID] = plan.Item
	}
	return plan.Receipt, nil
}

func ptrTime(t time.Time) *time.Time { return &t }

func (r *Repo) ListCompletions(_ context.Context, householdID, itemID, after string, limit int, newest bool) ([]item.Completion, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if i, ok := r.rows[itemID]; !ok || i.HouseholdID != householdID {
		return nil, item.ErrNotFound
	}
	var out []item.Completion
	for _, v := range r.completions {
		if v.ItemID == itemID && v.HouseholdID == householdID && ((!newest && v.ID > after) || (newest && v.ID < after)) {
			out = append(out, v)
		}
	}
	sort.Slice(out, func(i, j int) bool { return (out[i].ID < out[j].ID) != newest })
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

func (r *Repo) CreateIdempotent(_ context.Context, householdID string, d item.Draft) (item.Item, bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.Calls++
	if r.Err != nil {
		return item.Item{}, false, r.Err
	}
	key := householdID + ":" + d.ActorID + ":" + d.CreationKey
	if _, ok := r.creationIDs[key]; ok {
		return item.Item{}, false, nil
	}
	r.seq++
	id := "0198a2f0-7c1e-7a53-9b0e-" + pad(r.seq)
	i := item.Item{ID: id, HouseholdID: householdID, SubjectID: d.SubjectID, ResponsibleUserID: d.ResponsibleUserID, Title: d.Title, Notes: d.Notes, AttentionOn: d.AttentionOn, AttentionAnchorDay: d.AttentionAnchorDay, Recurrence: d.Recurrence, WorkflowState: item.StateOpen, CreatedAt: r.Clock, UpdatedAt: r.Clock, Version: 1}
	if d.InitializationReceipt != nil {
		i.Version = 2
		r.seq++
		receipt := *d.InitializationReceipt
		receipt.ID = "0198a2f0-7c1e-7a53-9b0e-" + pad(r.seq)
		receipt.HouseholdID, receipt.ItemID = householdID, id
		receipt.IdempotencyKey = "0198a2f0-7c1e-7a53-9b0e-000000000001"
		receipt.CreatedAt = r.Clock
		completed := receipt.CompletedOn
		i.LastCompletedOn = &completed
		r.completions = append(r.completions, receipt)
	}
	r.rows[id] = i
	r.creationIDs[key] = id
	r.creations[key] = append([]byte(nil), d.CreationFingerprint...)
	return i, true, nil
}

func (r *Repo) FindCreation(_ context.Context, householdID, actorID, key string) (item.Item, []byte, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.Calls++
	creation := householdID + ":" + actorID + ":" + key
	id, ok := r.creationIDs[creation]
	if !ok {
		return item.Item{}, nil, item.ErrNotFound
	}
	return r.rows[id], append([]byte(nil), r.creations[creation]...), nil
}

func (r *Repo) Get(_ context.Context, householdID, itemID string) (item.Item, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.Calls++
	if r.Err != nil {
		return item.Item{}, r.Err
	}
	i, ok := r.rows[itemID]
	if !ok || i.HouseholdID != householdID {
		return item.Item{}, item.ErrNotFound
	}
	return i, nil
}

func matchesCollection(i item.Item, f item.CollectionFilters, today schedule.Date) bool {
	return matchesSubject(i, f) && matchesResponsibleUser(i, f) && matchesMineOrUnassigned(i, f) &&
		matchesWorkflowState(i, f) && matchesAttention(i, f, today) && matchesRecurring(i, f) && matchesQuery(i, f)
}

func matchesMineOrUnassigned(i item.Item, f item.CollectionFilters) bool {
	return f.MineOrUnassignedUserID == "" || i.ResponsibleUserID == nil || *i.ResponsibleUserID == f.MineOrUnassignedUserID
}

func matchesSubject(i item.Item, f item.CollectionFilters) bool {
	return f.SubjectID == "" || i.SubjectID == f.SubjectID
}

func matchesResponsibleUser(i item.Item, f item.CollectionFilters) bool {
	if !f.ResponsibleUserID.Set {
		return true
	}
	if f.ResponsibleUserID.Value == nil {
		return i.ResponsibleUserID == nil
	}
	return i.ResponsibleUserID != nil && *f.ResponsibleUserID.Value == *i.ResponsibleUserID
}

func matchesWorkflowState(i item.Item, f item.CollectionFilters) bool {
	return f.WorkflowState == "" || i.WorkflowState == f.WorkflowState
}

func matchesAttention(i item.Item, f item.CollectionFilters, today schedule.Date) bool {
	switch f.Attention {
	case "":
		return true
	case schedule.NeedsAttention:
		return i.AttentionOn == nil || i.AttentionOn.Compare(today) <= 0
	case schedule.Upcoming:
		return i.AttentionOn != nil && i.AttentionOn.Compare(today) > 0
	default:
		return false
	}
}

func matchesRecurring(i item.Item, f item.CollectionFilters) bool {
	return f.Recurring == nil || (i.Recurrence != nil) == *f.Recurring
}

func matchesQuery(i item.Item, f item.CollectionFilters) bool {
	if f.Q == "" {
		return true
	}
	notes := ""
	if i.Notes != nil {
		notes = *i.Notes
	}
	return strings.Contains(strings.ToLower(i.Title+"\n"+notes), strings.ToLower(f.Q))
}

func (r *Repo) Summary(_ context.Context, householdID string, opts item.SummaryOptions) (item.SummaryCounts, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.Calls++
	if r.Err != nil {
		return item.SummaryCounts{}, r.Err
	}
	var out item.SummaryCounts
	for _, i := range r.rows {
		f := opts.Filters
		if i.HouseholdID != householdID {
			continue
		}
		if !matchesCollection(i, f, opts.Today) {
			continue
		}
		out.Total++
		switch {
		case i.Archived:
			out.Archived++
		case i.Done:
			out.Done++
		case i.WorkflowState == item.StatePaused:
			out.Paused++
		case i.WorkflowState == item.StateInProgress:
			out.InProgress++
		case i.WorkflowState == item.StateWaiting:
			out.Waiting++
		case i.AttentionOn == nil || i.AttentionOn.Compare(opts.Today) <= 0:
			out.NeedsAttention++
		default:
			out.Upcoming++
		}
	}
	return out, nil
}

func afterListCursor(i item.Item, opts item.ListOptions) bool {
	if opts.Sort == item.SortCreated {
		return i.ID > opts.AfterID
	}
	if opts.AfterAttentionOn == nil {
		return i.AttentionOn != nil || i.ID > opts.AfterID
	}
	if i.AttentionOn == nil {
		return false
	}
	cmp := i.AttentionOn.Compare(*opts.AfterAttentionOn)
	return cmp > 0 || cmp == 0 && i.ID > opts.AfterID
}

func lessByAttention(a, b item.Item) bool {
	x, y := a.AttentionOn, b.AttentionOn
	if x == nil && y != nil {
		return true
	}
	if x != nil && y == nil {
		return false
	}
	if x != nil && y != nil && x.Compare(*y) != 0 {
		return x.Compare(*y) < 0
	}
	return a.ID < b.ID
}

func (r *Repo) List(_ context.Context, householdID string, opts item.ListOptions) ([]item.Item, error) {
	if opts.Sort == "" {
		opts.Sort = item.SortCreated
	}
	if opts.Sort != item.SortCreated && opts.Sort != item.SortAttention {
		return nil, fmt.Errorf("itemtest: unsupported sort %q", opts.Sort)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.Calls++
	if r.Err != nil {
		return nil, r.Err
	}
	var all []item.Item
	for _, i := range r.rows {
		f := opts.Filters
		if i.HouseholdID != householdID || i.Archived != f.Archived || i.Done != f.Done || !afterListCursor(i, opts) {
			continue
		}
		if !matchesCollection(i, item.CollectionFilters{SubjectID: f.SubjectID, ResponsibleUserID: f.ResponsibleUserID, MineOrUnassignedUserID: f.MineOrUnassignedUserID, WorkflowState: f.WorkflowState, Attention: f.Attention, Recurring: f.Recurring, Q: f.Q}, opts.Today) {
			continue
		}
		all = append(all, i)
	}
	less := func(a, b item.Item) bool { return a.ID < b.ID }
	if opts.Sort == item.SortAttention {
		less = lessByAttention
	}
	sort.Slice(all, func(a, b int) bool { return less(all[a], all[b]) })
	if len(all) > opts.Limit {
		all = all[:opts.Limit]
	}
	return all, nil
}

func (r *Repo) Update(_ context.Context, householdID, itemID string, expected int64, c item.Change) (item.Item, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.Calls++
	if r.Err != nil {
		return item.Item{}, r.Err
	}
	i, ok := r.rows[itemID]
	if !ok || i.HouseholdID != householdID {
		return item.Item{}, item.ErrNotFound
	}
	if i.Version != expected {
		return item.Item{}, item.ErrVersionMismatch
	}
	if c.Title != nil {
		i.Title = *c.Title
	}
	if c.SubjectID != nil {
		i.SubjectID = *c.SubjectID
	}
	if c.ResponsibleUserID.Set {
		i.ResponsibleUserID = c.ResponsibleUserID.Value
	}
	if c.Notes.Set {
		i.Notes = c.Notes.Value
	}
	if c.AttentionOn.Set {
		if !sameDate(i.AttentionOn, c.AttentionOn.Value) {
			i.AttentionAnchorDay = nil
			if c.AttentionOn.Value != nil {
				anchor := c.AttentionOn.Value.Day()
				i.AttentionAnchorDay = &anchor
			}
		}
		i.AttentionOn = c.AttentionOn.Value
	}
	if c.Recurrence.Set {
		i.Recurrence = c.Recurrence.Value
	}
	if c.WorkflowState != nil {
		i.WorkflowState = *c.WorkflowState
	}
	if c.Archived != nil {
		i.Archived = *c.Archived
	}
	// Done is server-owned and is not writable through Change.
	i.Version++
	i.UpdatedAt = r.Clock.Add(time.Hour)
	r.rows[itemID] = i
	return i, nil
}

func sameDate(a, b *schedule.Date) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return a.Compare(*b) == 0
}

// Date builds a validated schedule date for fixtures.
func Date(year int, month time.Month, day int) *schedule.Date {
	d, err := schedule.NewDate(year, month, day)
	if err != nil {
		panic(err)
	}
	return &d
}

func pad(n int) string {
	const digits = "0123456789"
	b := []byte("000000000000")
	for i := len(b) - 1; i >= 0 && n > 0; i-- {
		b[i] = digits[n%10]
		n /= 10
	}
	return string(b)
}
