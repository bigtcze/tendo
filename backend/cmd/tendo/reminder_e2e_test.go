package main

import (
	"context"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	householdapp "github.com/bigtcze/tendo/backend/internal/household"
	householdpostgres "github.com/bigtcze/tendo/backend/internal/household/postgres"
	identitypostgres "github.com/bigtcze/tendo/backend/internal/identity/postgres"
	itemapp "github.com/bigtcze/tendo/backend/internal/item"
	itempostgres "github.com/bigtcze/tendo/backend/internal/item/postgres"
	"github.com/bigtcze/tendo/backend/internal/platform/database"
	"github.com/bigtcze/tendo/backend/internal/platform/email"
	"github.com/bigtcze/tendo/backend/internal/reminder"
	reminderpostgres "github.com/bigtcze/tendo/backend/internal/reminder/postgres"
	"github.com/bigtcze/tendo/backend/internal/schedule"
	subjectapp "github.com/bigtcze/tendo/backend/internal/subject"
	subjectpostgres "github.com/bigtcze/tendo/backend/internal/subject/postgres"
	"github.com/bigtcze/tendo/backend/internal/testpostgres"
	"github.com/jackc/pgx/v5/pgxpool"
)

// End-to-end digest tests (#842). Each test runs the production reminder Service
// over the real reminder store and the real household, item, subject and
// identity adapters, on its own migrated database. Mail goes through the real
// email.Sender to a local capture server. Time is an injected clock shared by
// the item and reminder services. Subject archive state comes from the real
// subject service, the same wiring main.go uses.

// e2eZone is the household zone. 2026-05-10 is a Sunday; Prague is UTC+2 then.
const e2eZone = "Europe/Prague"

// e2eMorning is 2026-05-10 at 09:00 Prague time, after the 08:00 run hour.
var e2eMorning = time.Date(2026, time.May, 10, 7, 0, 0, 0, time.UTC)

// e2eClock is a settable instant shared by every service in one test.
type e2eClock struct {
	mu sync.Mutex
	at time.Time
}

func (c *e2eClock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.at
}

func (c *e2eClock) set(at time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.at = at
}

// e2eWorld is one migrated database with the production wiring over it.
type e2eWorld struct {
	t        *testing.T
	admin    *pgxpool.Pool
	app      *pgxpool.Pool
	capture  *captureSMTP
	clock    *e2eClock
	items    *itemapp.Service
	subjects *subjectapp.Service
	issuer   string
	keySeq   int
}

func newE2EWorld(t *testing.T) *e2eWorld {
	t.Helper()
	adminURL, appURL := os.Getenv("TEST_DATABASE_ADMIN_URL"), os.Getenv("TEST_DATABASE_URL")
	if adminURL == "" && appURL == "" {
		t.Skip("real PostgreSQL integration environment is not configured")
	}
	if adminURL == "" || appURL == "" {
		t.Fatal("TEST_DATABASE_URL and TEST_DATABASE_ADMIN_URL are both required")
	}
	ctx := t.Context()
	base, err := pgxpool.New(ctx, adminURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(base.Close)
	dbName := testpostgres.CreateDatabase(t, ctx, base)
	admin, err := pgxpool.NewWithConfig(ctx, testpostgres.PoolConfigForDatabase(t, adminURL, dbName))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	app, err := pgxpool.NewWithConfig(ctx, testpostgres.PoolConfigForDatabase(t, appURL, dbName))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(app.Close)

	w := &e2eWorld{t: t, admin: admin, app: app, capture: startCaptureSMTP(t), clock: &e2eClock{at: e2eMorning}, issuer: "http://127.0.0.1:1"}

	householdService := householdapp.NewService(householdpostgres.NewRepository(app))
	membership := householdpostgres.MembershipServiceFor(app)
	w.subjects = subjectapp.NewService(subjectpostgres.NewRepository(app), subjectMembership(householdService.Get), subjectMembers(membership.GetMembership))
	w.items = itemapp.NewService(itempostgres.NewRepository(app), itemHouseholds(householdService.Get),
		itemSubjects(w.subjects.Get), itemMembers(membership.GetMembership), w.clock.now)
	return w
}

// household seeds a household created two days before the clock, with an admin
// and the given plain members. It returns the household id and the user ids,
// admin first.
func (w *e2eWorld) household(name string, members ...string) (string, []string) {
	w.t.Helper()
	ctx := w.t.Context()
	var hid string
	if err := w.admin.QueryRow(ctx, `INSERT INTO households (name, timezone, created_at) VALUES ($1, $2, $3) RETURNING id::text`,
		name, e2eZone, w.clock.now().Add(-48*time.Hour)).Scan(&hid); err != nil {
		w.t.Fatalf("seed household: %v", err)
	}
	users := []string{w.user("admin")}
	w.member(hid, users[0], "admin")
	for _, m := range members {
		u := w.user(m)
		w.member(hid, u, "member")
		users = append(users, u)
	}
	return hid, users
}

func (w *e2eWorld) user(label string) string {
	w.t.Helper()
	var id string
	if err := w.admin.QueryRow(w.t.Context(), `INSERT INTO user_accounts (login) VALUES ($1 || '_' || substr(gen_random_uuid()::text,1,8)) RETURNING id::text`, label).Scan(&id); err != nil {
		w.t.Fatalf("seed user: %v", err)
	}
	return id
}

func (w *e2eWorld) member(hid, uid, role string) {
	w.t.Helper()
	if _, err := w.admin.Exec(w.t.Context(), `INSERT INTO household_memberships (user_id, household_id, role) VALUES ($1::uuid, $2::uuid, $3)`, uid, hid, role); err != nil {
		w.t.Fatalf("seed membership: %v", err)
	}
}

// optIn gives a user a verified destination and turns reminders on, the same
// row the settings page writes.
func (w *e2eWorld) optIn(uid, address string, advance bool) {
	w.t.Helper()
	if _, err := w.admin.Exec(w.t.Context(), `INSERT INTO email_notification_settings (user_id, enabled, advance_reminder, language, address, address_verified_at) VALUES ($1::uuid, true, $2, 'en', $3, now())`, uid, advance, address); err != nil {
		w.t.Fatalf("seed opt-in: %v", err)
	}
}

// subject creates a person subject through the production subject service.
func (w *e2eWorld) subjectOf(hid, uid string) string {
	w.t.Helper()
	s, err := w.subjects.Create(w.t.Context(), uid, hid, "subj-"+hid[:8], "Home", subjectapp.TypePerson, nil)
	if err != nil {
		w.t.Fatalf("create subject: %v", err)
	}
	return s.ID
}

// createItem creates an item through the production item service.
func (w *e2eWorld) createItem(uid, hid, subject, title string, attention *string, responsible *string) itemapp.Item {
	w.t.Helper()
	it, err := w.items.Create(w.t.Context(), uid, hid, w.creationKey(title, uid), itemapp.NewItem{
		SubjectID: subject, Title: title, AttentionOn: attention, ResponsibleUserID: responsible,
	})
	if err != nil {
		w.t.Fatalf("create item %q: %v", title, err)
	}
	return it
}

// creationKey returns a unique printable-ASCII key with no spaces. The items
// table rejects any other byte (creation_key !~ '[^!-~]').
func (w *e2eWorld) creationKey(title, uid string) string {
	w.keySeq++
	return fmt.Sprintf("create-%d-%s-%s", w.keySeq, strings.ReplaceAll(title, " ", "-"), uid[:8])
}

func ptr(s string) *string { return &s }

// reminderService builds the production service over the real store and ports.
// hook, when non-nil, runs before every send and may fail it.
func (w *e2eWorld) reminderService(hook func() error) *reminder.Service {
	w.t.Helper()
	return w.buildService(func(p reminder.Ports) reminder.Ports {
		if hook == nil {
			return p
		}
		return hookPorts{Ports: p, before: hook}
	})
}

// reminderServiceHookedBeforeRead is reminderService with the hook on the
// recipient read. That read happens after the digest claim and before the
// candidate read, so a change made in the hook is seen by the plan.
func (w *e2eWorld) reminderServiceHookedBeforeRead(hook func() error) *reminder.Service {
	w.t.Helper()
	return w.buildService(func(p reminder.Ports) reminder.Ports {
		return recipientHookPorts{Ports: p, before: hook}
	})
}

// buildService is the one place the production ports are assembled. wrap lets a
// test decorate the ports with a hook.
func (w *e2eWorld) buildService(wrap func(reminder.Ports) reminder.Ports) *reminder.Service {
	w.t.Helper()
	renderer, err := email.NewRenderer("http://127.0.0.1")
	if err != nil {
		w.t.Fatal(err)
	}
	var ports reminder.Ports = reminderPorts{
		households: householdpostgres.NewRepository(w.app),
		items:      itempostgres.NewRepository(w.app),
		subjects:   subjectpostgres.NewRepository(w.app),
		notify:     identitypostgres.NewEmailNotificationStore(w.app, w.issuer),
		renderer:   renderer,
		sender: email.NewSender(email.SMTPSettings{
			Host: "127.0.0.1", Port: w.capture.port(), Security: email.SecurityNone,
			FromAddress: "noreply@tendo.example.test", FromName: "Tendo",
		}),
	}
	ports = wrap(ports)
	svc, err := reminder.NewService(reminderpostgres.NewStore(w.app), ports, classifySMTP, w.clock.now, 5*time.Second)
	if err != nil {
		w.t.Fatal(err)
	}
	return svc
}

// recipientHookPorts runs a hook on the recipient read, which comes after the
// claim and before the candidate read. onlyFor limits it to one member's read.
type recipientHookPorts struct {
	reminder.Ports
	onlyFor string
	before  func() error
}

func (h recipientHookPorts) Recipient(ctx context.Context, householdID, userID string) (reminder.Recipient, error) {
	if h.onlyFor == "" || h.onlyFor == userID {
		if err := h.before(); err != nil {
			return reminder.Recipient{}, err
		}
	}
	return h.Ports.Recipient(ctx, householdID, userID)
}

// hookPorts runs a hook before each send, so a test can inject a fault.
type hookPorts struct {
	reminder.Ports
	before func() error
}

func (h hookPorts) Send(ctx context.Context, d reminder.Digest, r reminder.Recipient, due []reminder.Due) error {
	if err := h.before(); err != nil {
		return err
	}
	return h.Ports.Send(ctx, d, r, due)
}

// sentTo counts accepted messages addressed to one address.
func (w *e2eWorld) sentTo(address string) int {
	n := 0
	for _, m := range w.capture.accepted() {
		for _, to := range m.To {
			if strings.EqualFold(to, address) {
				n++
			}
		}
	}
	return n
}

// bodiesTo returns the raw message bytes accepted for one address, so a test can
// check which item titles a member's digest carries.
func (w *e2eWorld) bodiesTo(address string) []string {
	var out []string
	for _, m := range w.capture.accepted() {
		for _, to := range m.To {
			if strings.EqualFold(to, address) {
				out = append(out, string(m.Data))
			}
		}
	}
	return out
}

func (w *e2eWorld) scan(svc *reminder.Service) reminder.Report {
	w.t.Helper()
	rep, err := svc.Scan(w.t.Context())
	if err != nil {
		w.t.Fatalf("scan: %v", err)
	}
	return rep
}

// digestStatus reads one member's digest status for today, through the admin role.
func (w *e2eWorld) digestStatus(hid, uid string) string {
	w.t.Helper()
	var status string
	if err := w.admin.QueryRow(w.t.Context(), `SELECT status FROM reminder_digests WHERE household_id=$1::uuid AND user_id=$2::uuid`, hid, uid).Scan(&status); err != nil {
		w.t.Fatalf("read digest status: %v", err)
	}
	return status
}

// TestReminderTwoScannersSendOnce runs two production services at once over the
// same database. Each digest is claimed by exactly one of them.
func TestReminderTwoScannersSendOnce(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("concurrent", "member-a")
	addr := "concurrent@example.test"
	w.optIn(users[1], addr, false)
	w.createItem(users[0], hid, w.subjectOf(hid, users[0]), "Boiler service", ptr("2026-05-10"), nil)

	a, b := w.reminderService(nil), w.reminderService(nil)
	var wg sync.WaitGroup
	for _, svc := range []*reminder.Service{a, b} {
		wg.Add(1)
		go func(s *reminder.Service) {
			defer wg.Done()
			if _, err := s.Scan(t.Context()); err != nil {
				t.Errorf("concurrent scan: %v", err)
			}
		}(svc)
	}
	wg.Wait()
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("two concurrent scanners sent %d messages, want 1", n)
	}
}

// TestReminderRepeatedAndRestartedScanSendNothingTwice covers a same-day rescan
// and a fresh process on the same database later the same day.
func TestReminderRepeatedAndRestartedScanSendNothingTwice(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("restart")
	addr := "restart@example.test"
	w.optIn(users[0], addr, false)
	w.createItem(users[0], hid, w.subjectOf(hid, users[0]), "Filter", ptr("2026-05-10"), nil)

	w.scan(w.reminderService(nil))
	w.scan(w.reminderService(nil))
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("repeated same-day scan sent %d, want 1", n)
	}
	w.clock.set(e2eMorning.Add(4 * time.Hour))
	w.scan(w.reminderService(nil))
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("restarted scan sent %d, want 1", n)
	}
}

// TestReminderLeaseRecovery: an expired lease left by a dead sender is retried
// once, and a live lease is left alone. The stuck row is written through the
// admin role, standing in for the process that died mid-send.
func TestReminderLeaseRecovery(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("lease")
	addr := "lease@example.test"
	w.optIn(users[0], addr, false)
	w.createItem(users[0], hid, w.subjectOf(hid, users[0]), "Gutter", ptr("2026-05-10"), nil)

	// Claim the run and insert the digest row, then simulate a dead sender.
	w.scan(w.reminderService(func() error { return fmt.Errorf("sender died") }))
	w.setDigestLease(hid, users[0], w.clock.now().Add(-time.Minute))
	w.scan(w.reminderService(nil))
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("expired lease: sent %d, want 1", n)
	}
}

// TestReminderLiveLeaseIsNotReclaimed: a sender still inside its lease owns the
// digest. The scan does not list it, and the store's claim refuses it when it is
// asked directly, so a second scanner cannot take it over. The claim is called
// on the real store with the same arguments the service uses.
func TestReminderLiveLeaseIsNotReclaimed(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("live")
	addr := "live@example.test"
	w.optIn(users[0], addr, false)
	w.createItem(users[0], hid, w.subjectOf(hid, users[0]), "Smoke alarm", ptr("2026-05-10"), nil)

	// Insert the run and a pending digest without sending it.
	w.scan(w.reminderService(func() error { return fmt.Errorf("sender busy") }))
	if s := w.digestStatus(hid, users[0]); s != "pending" {
		t.Fatalf("setup: digest status %q, want pending", s)
	}
	// A live sender holds the digest for another hour.
	w.setDigestLease(hid, users[0], w.clock.now().Add(time.Hour))

	// The scan must not send it, because the due list skips a live lease.
	w.scan(w.reminderService(nil))
	if n := w.sentTo(addr); n != 0 {
		t.Fatalf("live lease was sent by the scan: sent %d, want 0", n)
	}

	// The claim itself must also refuse the live lease. This calls the real
	// store with the digest's identity, bypassing the due list.
	store := reminderpostgres.NewStore(w.app)
	d := reminder.Digest{HouseholdID: hid, UserID: users[0], DigestOn: w.today()}
	_, ok, err := store.ClaimDigest(t.Context(), d, w.clock.now(), w.clock.now().Add(time.Minute))
	if err != nil {
		t.Fatalf("claim: %v", err)
	}
	if ok {
		t.Fatal("ClaimDigest took a digest under a live lease")
	}
	if s := w.digestStatus(hid, users[0]); s != "sending" {
		t.Fatalf("live lease changed status to %q, want sending", s)
	}
}

// today is the local calendar date of the test clock in the household zone.
func (w *e2eWorld) today() schedule.Date {
	w.t.Helper()
	d, err := schedule.BusinessDate(w.clock.now(), e2eZone)
	if err != nil {
		w.t.Fatal(err)
	}
	return d
}

// setDigestLease marks today's digest as claimed by a sender whose lease ends at
// leaseEnd, as a sender that died or is still working would leave it.
func (w *e2eWorld) setDigestLease(hid, uid string, leaseEnd time.Time) {
	w.t.Helper()
	tag, err := w.admin.Exec(w.t.Context(), `UPDATE reminder_digests SET status='sending', attempts=1, next_attempt_at=NULL, lease_expires_at=$3
	    WHERE household_id=$1::uuid AND user_id=$2::uuid`, hid, uid, leaseEnd)
	if err != nil {
		w.t.Fatal(err)
	}
	if tag.RowsAffected() != 1 {
		w.t.Fatalf("expected one digest row to mark, got %d", tag.RowsAffected())
	}
}

// TestReminderTransientThenSuccessSendsOnce fails the first send transiently and
// succeeds on the retry the same local day.
func TestReminderTransientThenSuccessSendsOnce(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("retry")
	addr := "retry@example.test"
	w.optIn(users[0], addr, false)
	w.createItem(users[0], hid, w.subjectOf(hid, users[0]), "Radiator", ptr("2026-05-10"), nil)

	failures := 1
	svc := w.reminderService(func() error {
		if failures > 0 {
			failures--
			return &email.Error{Stage: "connect", Err: fmt.Errorf("dial refused")}
		}
		return nil
	})
	rep := w.scan(svc)
	if rep.Retried != 1 || w.sentTo(addr) != 0 {
		t.Fatalf("first attempt: retried=%d sent=%d, want retried=1 sent=0", rep.Retried, w.sentTo(addr))
	}
	w.clock.set(w.clock.now().Add(6 * time.Minute))
	w.scan(svc)
	w.scan(svc)
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("after retry: sent %d, want 1", n)
	}
}

// TestReminderPermanentRejectEndsTheDay makes RCPT fail with a 5xx. The digest is
// marked failed and is not retried.
func TestReminderPermanentRejectEndsTheDay(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("reject")
	addr := "reject@example.test"
	w.optIn(users[0], addr, false)
	w.createItem(users[0], hid, w.subjectOf(hid, users[0]), "Lock", ptr("2026-05-10"), nil)
	w.capture.rejectNextRcpt()

	svc := w.reminderService(nil)
	rep := w.scan(svc)
	if rep.Failed != 1 {
		t.Fatalf("permanent reject: failed=%d, want 1 (report %+v)", rep.Failed, rep)
	}
	w.clock.set(w.clock.now().Add(20 * time.Minute))
	w.scan(svc)
	if n := w.sentTo(addr); n != 0 {
		t.Fatalf("permanent reject was retried: sent %d", n)
	}
	if s := w.digestStatus(hid, users[0]); s != "failed" {
		t.Fatalf("digest status %q, want failed", s)
	}
}

// TestReminderNoRetryCrossesMidnight: a transient failure late in the evening
// must not be retried after local midnight. The digest of that day is failed.
func TestReminderNoRetryCrossesMidnight(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("midnight")
	addr := "midnight@example.test"
	w.optIn(users[0], addr, false)
	w.createItem(users[0], hid, w.subjectOf(hid, users[0]), "Late", ptr("2026-05-10"), nil)
	// 23:58 Prague: the 5-minute backoff crosses local midnight.
	w.clock.set(time.Date(2026, time.May, 10, 21, 58, 0, 0, time.UTC))
	svc := w.reminderService(func() error { return &email.Error{Stage: "connect", Err: fmt.Errorf("refused")} })
	w.scan(svc)
	if s := w.digestStatus(hid, users[0]); s != "failed" {
		t.Fatalf("retry crossed midnight: digest status %q, want failed", s)
	}
}

// TestReminderLeaseExpiringAfterMidnightIsClosedNotSent: a sender dies and its
// lease runs past local midnight. The scan runs after the lease expires but before
// 08:00 the next day, when no new digest row can replace it. The leftover digest
// must be closed without a send.
func TestReminderLeaseExpiringAfterMidnightIsClosedNotSent(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("stale")
	addr := "stale@example.test"
	w.optIn(users[0], addr, false)
	w.createItem(users[0], hid, w.subjectOf(hid, users[0]), "Stale", ptr("2026-05-10"), nil)

	// Claim the run and insert the digest row, then simulate a dead sender.
	w.scan(w.reminderService(func() error { return fmt.Errorf("sender died") }))
	// The lease ends at 00:05 Prague on 2026-05-11, after local midnight.
	w.setDigestLease(hid, users[0], time.Date(2026, time.May, 10, 22, 5, 0, 0, time.UTC))
	// 07:00 Prague on 2026-05-11: past midnight and the lease, before the 08:00 run hour.
	w.clock.set(time.Date(2026, time.May, 11, 5, 0, 0, 0, time.UTC))
	w.scan(w.reminderService(nil))
	if n := len(w.capture.accepted()); n != 0 {
		t.Fatalf("stale digest after midnight: %d messages accepted, want 0", n)
	}
	if s := w.digestStatus(hid, users[0]); s != "failed" {
		t.Fatalf("stale digest status %q, want failed", s)
	}
}

// TestReminderCatchUpSendsOnlyCurrentState: several days pass with no scan. One
// scan then sends one current digest and nothing is replayed.
func TestReminderCatchUpSendsOnlyCurrentState(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("catchup")
	addr := "catchup@example.test"
	w.optIn(users[0], addr, false)
	w.createItem(users[0], hid, w.subjectOf(hid, users[0]), "Old task", ptr("2026-05-10"), nil)

	w.clock.set(e2eMorning.AddDate(0, 0, 3))
	w.scan(w.reminderService(nil))
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("catch-up: sent %d, want 1 current digest", n)
	}
	w.scan(w.reminderService(nil))
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("catch-up second scan: sent %d, want 1", n)
	}
}

// TestReminderSevenDayCadence: nothing on day 6, a reminder on day 7 while the
// item still needs attention.
func TestReminderSevenDayCadence(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("cadence")
	addr := "cadence@example.test"
	w.optIn(users[0], addr, false)
	w.createItem(users[0], hid, w.subjectOf(hid, users[0]), "Fridge", ptr("2026-05-10"), nil)
	svc := w.reminderService(nil)

	w.scan(svc)
	w.clock.set(e2eMorning.AddDate(0, 0, 6))
	w.scan(svc)
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("day 6: sent %d, want 1", n)
	}
	w.clock.set(e2eMorning.AddDate(0, 0, 7))
	w.scan(svc)
	if n := w.sentTo(addr); n != 2 {
		t.Fatalf("day 7: sent %d, want 2", n)
	}
}

// TestReminderCompleteThenUndoSendsNoDuplicate completes an item and undoes it
// the same day. The restored cycle keeps its sent record, so no second reminder
// goes out. Completion and undo go through the production item service.
func TestReminderCompleteThenUndoSendsNoDuplicate(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("undo")
	addr := "undo@example.test"
	w.optIn(users[0], addr, false)
	it := w.createItem(users[0], hid, w.subjectOf(hid, users[0]), "Boiler check", ptr("2026-05-10"), nil)
	svc := w.reminderService(nil)
	w.scan(svc)
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("first digest: sent %d, want 1", n)
	}
	done, _, err := w.items.Complete(t.Context(), users[0], hid, it.ID, it.Version, "complete-boiler-1", itemapp.CompletionRequest{})
	if err != nil {
		t.Fatalf("complete: %v", err)
	}
	cur, err := w.items.Get(t.Context(), users[0], hid, it.ID)
	if err != nil {
		t.Fatalf("read item after completion: %v", err)
	}
	if _, err := w.items.UndoCompletion(t.Context(), users[0], hid, it.ID, done.ID, cur.Version); err != nil {
		t.Fatalf("undo: %v", err)
	}
	w.scan(svc)
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("after undo on the same day: sent %d, want 1", n)
	}
	// Next day: the restored cycle has a record from May 10, so the 7-day
	// cadence keeps it quiet. A new cycle would be sent at once.
	w.clock.set(e2eMorning.AddDate(0, 0, 1))
	w.scan(svc)
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("restored cycle re-sent the next day: sent %d, want 1", n)
	}
}

// TestReminderStaleAdvanceIsNotSentAfterAttentionStarts: the scanner was down on
// the advance day. When the item's date arrives, the attention reminder goes
// out and no advance record is written for a cycle that has already started.
func TestReminderStaleAdvanceIsNotSentAfterAttentionStarts(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("stale")
	addr := "stale@example.test"
	w.optIn(users[0], addr, true)
	w.createItem(users[0], hid, w.subjectOf(hid, users[0]), "Renewal", ptr("2026-05-13"), nil)

	// No scan on May 10 (the advance day). The first scan is on the attention day.
	w.clock.set(e2eMorning.AddDate(0, 0, 3))
	w.scan(w.reminderService(nil))
	if n := w.sentTo(addr); n != 1 {
		t.Fatalf("attention day: sent %d, want 1", n)
	}
	var advance int
	if err := w.admin.QueryRow(t.Context(), `SELECT count(*) FROM reminder_sent WHERE user_id=$1::uuid AND kind='advance'`, users[0]).Scan(&advance); err != nil {
		t.Fatal(err)
	}
	if advance != 0 {
		t.Fatalf("stale advance recorded %d time(s), want 0", advance)
	}
}

// TestReminderRoutingResponsibleAndUnassigned: an item with a responsible member
// goes to that member only; an unassigned item goes to every opted-in member.
func TestReminderRoutingResponsibleAndUnassigned(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("routing", "alpha", "beta")
	alpha, beta := users[1], users[2]
	addrA, addrB, addrAdmin := "alpha@example.test", "beta@example.test", "admin@example.test"
	w.optIn(alpha, addrA, false)
	w.optIn(beta, addrB, false)
	w.optIn(users[0], addrAdmin, false)
	subj := w.subjectOf(hid, users[0])
	w.createItem(users[0], hid, subj, "For alpha", ptr("2026-05-10"), ptr(alpha))
	w.createItem(users[0], hid, subj, "Unassigned", ptr("2026-05-10"), nil)

	w.scan(w.reminderService(nil))
	if n := w.sentTo(addrA); n != 1 {
		t.Fatalf("alpha: %d messages, want 1 digest carrying both items", n)
	}
	if n := w.sentTo(addrB); n != 1 {
		t.Fatalf("beta: %d messages, want 1 (unassigned item only)", n)
	}
	if n := w.sentTo(addrAdmin); n != 1 {
		t.Fatalf("admin: %d messages, want 1 (unassigned item only)", n)
	}
	// The count cannot show which item went where, so check the titles too. The
	// responsible item must reach alpha only; the unassigned item reaches everyone.
	assertCarries(t, w.bodiesTo(addrA), "For alpha", "Unassigned")
	assertCarries(t, w.bodiesTo(addrB), "Unassigned")
	assertCarries(t, w.bodiesTo(addrAdmin), "Unassigned")
	assertLacks(t, w.bodiesTo(addrB), "For alpha")
	assertLacks(t, w.bodiesTo(addrAdmin), "For alpha")
}

// assertCarries fails unless every title appears in at least one message body.
func assertCarries(t *testing.T, bodies []string, titles ...string) {
	t.Helper()
	for _, title := range titles {
		found := false
		for _, b := range bodies {
			if strings.Contains(b, title) {
				found = true
			}
		}
		if !found {
			t.Fatalf("digest does not carry %q", title)
		}
	}
}

// assertLacks fails if the title appears in any message body.
func assertLacks(t *testing.T, bodies []string, title string) {
	t.Helper()
	for _, b := range bodies {
		if strings.Contains(b, title) {
			t.Fatalf("digest carries %q, which belongs to another member", title)
		}
	}
}

// TestReminderResponsibleNotOptedInGetsNothing: an item for a member who has not
// opted in reaches nobody else.
func TestReminderResponsibleNotOptedInGetsNothing(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("silent", "quiet")
	addrOwner := "owner@example.test"
	w.optIn(users[0], addrOwner, false)
	w.createItem(users[0], hid, w.subjectOf(hid, users[0]), "For quiet", ptr("2026-05-10"), ptr(users[1]))

	w.scan(w.reminderService(nil))
	if n := w.sentTo(addrOwner); n != 0 {
		t.Fatalf("item for a non-opted-in member reached the admin: %d", n)
	}
}

// TestReminderOneUserInTwoHouseholdsGetsSeparateDigests: one account in two
// households gets one digest per household, each with only its own items.
func TestReminderOneUserInTwoHouseholdsGetsSeparateDigests(t *testing.T) {
	w := newE2EWorld(t)
	h1, users1 := w.household("first")
	h2, _ := w.household("second")
	shared := users1[0]
	w.member(h2, shared, "member")
	addr := "shared@example.test"
	w.optIn(shared, addr, false)
	w.createItem(shared, h1, w.subjectOf(h1, shared), "Alpha item", ptr("2026-05-10"), nil)
	w.createItem(shared, h2, w.subjectOf(h2, shared), "Beta item", ptr("2026-05-10"), nil)

	w.scan(w.reminderService(nil))
	if n := w.sentTo(addr); n != 2 {
		t.Fatalf("one user in two households: %d messages, want 2", n)
	}
	// Each message carries exactly one household's item, never both.
	bodies := w.bodiesTo(addr)
	if len(bodies) != 2 {
		t.Fatalf("got %d bodies, want 2", len(bodies))
	}
	alpha, beta := 0, 0
	for _, b := range bodies {
		hasAlpha, hasBeta := strings.Contains(b, "Alpha item"), strings.Contains(b, "Beta item")
		if hasAlpha == hasBeta {
			t.Fatalf("a digest carries %s; want exactly one household's title per message", map[bool]string{true: "both titles", false: "neither title"}[hasAlpha])
		}
		if hasAlpha {
			alpha++
		} else {
			beta++
		}
	}
	if alpha != 1 || beta != 1 {
		t.Fatalf("Alpha in %d messages, Beta in %d; want one each", alpha, beta)
	}
}

// TestReminderRemovedMemberStopsMail removes a member through the production
// removal service. Their digest must not go out afterwards.
func TestReminderRemovedMemberStopsMail(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("removal", "leaving")
	admin, leaving := users[0], users[1]
	addr := "leaving@example.test"
	w.optIn(leaving, addr, false)
	w.createItem(admin, hid, w.subjectOf(hid, admin), "Shared", ptr("2026-05-10"), nil)

	// First scan: the leaving member's digest is claimed and left pending by a
	// transient failure, so a row exists when the member is removed.
	w.scan(w.reminderService(func() error { return &email.Error{Stage: "connect", Err: fmt.Errorf("refused")} }))
	if n := w.sentTo(addr); n != 0 {
		t.Fatalf("setup: sent %d before removal, want 0", n)
	}
	if err := newMemberRemovalService(w.app).RemoveMember(t.Context(), admin, hid, leaving, 1); err != nil {
		t.Fatalf("remove member: %v", err)
	}
	w.clock.set(w.clock.now().Add(6 * time.Minute))
	w.scan(w.reminderService(nil))
	if n := w.sentTo(addr); n != 0 {
		t.Fatalf("removed member received %d messages after removal", n)
	}
}

// TestReminderDisabledPreferenceAndUnverifiedAddressGetNothing covers the two
// refusals: a member who turned reminders off, and an address never verified.
func TestReminderDisabledPreferenceAndUnverifiedAddressGetNothing(t *testing.T) {
	w := newE2EWorld(t)
	hid, users := w.household("prefs", "off", "unverified")
	off, unverified := users[1], users[2]
	w.optIn(off, "off@example.test", false)
	if _, err := w.admin.Exec(t.Context(), `UPDATE email_notification_settings SET enabled = false WHERE user_id=$1::uuid`, off); err != nil {
		t.Fatal(err)
	}
	if _, err := w.admin.Exec(t.Context(), `INSERT INTO email_notification_settings (user_id, enabled, language) VALUES ($1::uuid, true, 'en')`, unverified); err != nil {
		t.Fatal(err)
	}
	w.createItem(users[0], hid, w.subjectOf(hid, users[0]), "Shared", ptr("2026-05-10"), nil)

	w.scan(w.reminderService(nil))
	if n := w.sentTo("off@example.test"); n != 0 {
		t.Fatalf("disabled preference got %d messages", n)
	}
	if n := len(w.capture.accepted()); n != 0 {
		t.Fatalf("disabled and unverified members produced %d messages, want 0", n)
	}
}

// TestReminderRunsAsRestrictedRole confirms the production runtime pool is not
// the migrator (owner) and cannot delete digest bookkeeping. The grant list is
// the least privilege the migration gives the runtime role.
func TestReminderRunsAsRestrictedRole(t *testing.T) {
	w := newE2EWorld(t)
	var runtimeUser, adminUser string
	if err := w.app.QueryRow(t.Context(), `SELECT current_user`).Scan(&runtimeUser); err != nil {
		t.Fatal(err)
	}
	if err := w.admin.QueryRow(t.Context(), `SELECT current_user`).Scan(&adminUser); err != nil {
		t.Fatal(err)
	}
	if runtimeUser == adminUser {
		t.Fatalf("runtime pool connects as the migrator role %q; it must be the restricted role", runtimeUser)
	}
	if _, err := w.app.Exec(t.Context(), `DELETE FROM reminder_digests`); err == nil {
		t.Fatal("runtime role can delete reminder_digests")
	}
}
