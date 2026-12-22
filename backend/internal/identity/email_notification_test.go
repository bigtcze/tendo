package identity

import (
	"bytes"
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

// These tests drive the production service with an in-memory repository and a
// fake mailer. They pin the rules of #841: defaults, versions, the destination
// rule, the one-answer confirmation, budgets spent only after validation, and
// the detached cleanup after a failed send. Real SQL is tested in
// identity/postgres.

type notificationClock struct{ now time.Time }

func (c *notificationClock) Now() time.Time { return c.now }

type memNotificationRepo struct {
	live    bool
	row     EmailNotificationRow
	hasRow  bool
	pending *EmailNotificationChallenge
	signIn  string
	loads   int
	// inspectTx, when set, sees the context of every write transaction.
	inspectTx func(context.Context)
}

func (r *memNotificationRepo) snapshot() EmailNotificationSnapshot {
	snap := EmailNotificationSnapshot{Row: r.row, HasRow: r.hasRow, SignIn: r.signIn}
	if r.pending != nil {
		p := *r.pending
		snap.Pending = &p
	}
	return snap
}

func (r *memNotificationRepo) LoadEmailNotifications(context.Context, string) (EmailNotificationSnapshot, error) {
	r.loads++
	if !r.live {
		return EmailNotificationSnapshot{}, ErrUnauthenticated
	}
	return r.snapshot(), nil
}

func (r *memNotificationRepo) WithEmailNotificationTransaction(ctx context.Context, _ string, work func(context.Context, EmailNotificationTransaction) error) error {
	if !r.live {
		return ErrUnauthenticated
	}
	if r.inspectTx != nil {
		r.inspectTx(ctx)
	}
	row, has, pending := r.row, r.hasRow, r.pending
	if err := work(ctx, &memNotificationTx{r: r}); err != nil {
		r.row, r.hasRow, r.pending = row, has, pending
		return err
	}
	return nil
}

// memNotificationTx mirrors the SQL semantics the service relies on. Updates
// replace the stored value rather than mutating it, so a rollback is exact.
type memNotificationTx struct{ r *memNotificationRepo }

func (t *memNotificationTx) Snapshot(context.Context, string) (EmailNotificationSnapshot, error) {
	return t.r.snapshot(), nil
}

func (t *memNotificationTx) SaveRow(_ context.Context, _ string, row EmailNotificationRow) error {
	t.r.row, t.r.hasRow = row, true
	return nil
}

func (t *memNotificationTx) LockChallenge(context.Context, string) (EmailNotificationChallenge, bool, error) {
	if t.r.pending == nil {
		return EmailNotificationChallenge{}, false, nil
	}
	return *t.r.pending, true, nil
}

func (t *memNotificationTx) SaveChallenge(_ context.Context, _ string, c EmailNotificationChallenge) error {
	t.r.pending = &c
	return nil
}

func (t *memNotificationTx) IncrementAttempts(context.Context, string) error {
	p := *t.r.pending
	p.Attempts++
	t.r.pending = &p
	return nil
}

func (t *memNotificationTx) DeleteChallenge(context.Context, string) error {
	t.r.pending = nil
	return nil
}

func (t *memNotificationTx) DeleteChallengeIfCurrent(_ context.Context, _, address string, codeHash []byte) error {
	if p := t.r.pending; p != nil && p.Address == address && bytes.Equal(p.CodeHash, codeHash) {
		t.r.pending = nil
	}
	return nil
}

func (t *memNotificationTx) DeleteExpiredChallenges(context.Context, time.Time, string, int) error {
	return nil
}

type memNotificationMailer struct {
	reject     bool
	codes      []string
	tests      []string
	sendErr    error
	beforeSend func()
}

func (m *memNotificationMailer) AcceptsRecipient(address string) bool {
	return !m.reject && !strings.Contains(address, "bad")
}

func (m *memNotificationMailer) SendVerificationCode(_ context.Context, _, _, code string) error {
	m.codes = append(m.codes, code)
	if m.beforeSend != nil {
		m.beforeSend()
	}
	return m.sendErr
}

func (m *memNotificationMailer) SendTestMessage(_ context.Context, to, _ string) error {
	m.tests = append(m.tests, to)
	return m.sendErr
}

type notificationFixture struct {
	svc    *EmailNotificationService
	repo   *memNotificationRepo
	mailer *memNotificationMailer
	clock  *notificationClock
}

func newNotificationFixture(t *testing.T) notificationFixture {
	t.Helper()
	clock := &notificationClock{now: time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)}
	repo := &memNotificationRepo{live: true}
	mailer := &memNotificationMailer{}
	svc, err := NewEmailNotificationService(repo, mailer, clock.Now)
	if err != nil {
		t.Fatal(err)
	}
	return notificationFixture{svc: svc, repo: repo, mailer: mailer, clock: clock}
}

// disabledNotificationFixture has no mailer. It passes an untyped nil, so the
// service must see a true nil interface, not a typed nil.
func disabledNotificationFixture(t *testing.T) *EmailNotificationService {
	t.Helper()
	svc, err := NewEmailNotificationService(&memNotificationRepo{live: true}, nil, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	return svc
}

func countingAdmit(calls *int) EmailNotificationAdmit {
	return func(string) error {
		*calls++
		return nil
	}
}

// lastCode returns the code the most recent verification mail carried.
func (f notificationFixture) lastCode(t *testing.T) string {
	t.Helper()
	if len(f.mailer.codes) == 0 {
		t.Fatal("no verification mail was sent")
	}
	return f.mailer.codes[len(f.mailer.codes)-1]
}

func TestEmailNotificationDefaultsReadAtVersionOne(t *testing.T) {
	f := newNotificationFixture(t)
	view, err := f.svc.Read(context.Background(), "u-1")
	if err != nil {
		t.Fatal(err)
	}
	if !view.Available || view.Preferences != (EmailNotificationPreferences{Language: "en"}) || view.Version != 1 || view.Destination != nil || view.Pending != nil {
		t.Fatalf("defaults=%+v", view)
	}
}

func TestEmailNotificationDisabledInstallationRefusesBeforeAnySpend(t *testing.T) {
	svc := disabledNotificationFixture(t)
	calls := 0
	ctx := context.Background()
	if _, err := svc.StartVerification(ctx, "u-1", "anna@example.test", "en", countingAdmit(&calls)); !errors.Is(err, ErrEmailNotificationUnavailable) {
		t.Fatalf("start err=%v want unavailable", err)
	}
	if err := svc.SendTest(ctx, "u-1", countingAdmit(&calls)); !errors.Is(err, ErrEmailNotificationUnavailable) {
		t.Fatalf("test err=%v want unavailable", err)
	}
	if calls != 0 {
		t.Fatalf("budget spent %d times on a disabled installation", calls)
	}
	view, err := svc.Read(ctx, "u-1")
	if err != nil || view.Available {
		t.Fatalf("read=%+v err=%v want unavailable", view, err)
	}
}

func TestEmailNotificationUpdateIsFullReplacementAndVersionFollowsChange(t *testing.T) {
	f := newNotificationFixture(t)
	ctx := context.Background()
	view, err := f.svc.Update(ctx, "u-1", EmailNotificationPreferences{Enabled: true, Language: "cs"}, 1)
	if err != nil || view.Version != 2 || !view.Preferences.Enabled || view.Preferences.Language != "cs" {
		t.Fatalf("first update=%+v err=%v", view, err)
	}
	same, err := f.svc.Update(ctx, "u-1", EmailNotificationPreferences{Enabled: true, Language: "cs"}, 2)
	if err != nil || same.Version != 2 {
		t.Fatalf("unchanged update must keep version: %+v err=%v", same, err)
	}
	if _, err := f.svc.Update(ctx, "u-1", EmailNotificationPreferences{Language: "en"}, 1); !errors.Is(err, ErrEmailNotificationVersionStale) {
		t.Fatalf("stale version err=%v", err)
	}
	if _, err := f.svc.Update(ctx, "u-1", EmailNotificationPreferences{Language: "de"}, 2); !errors.Is(err, ErrEmailNotificationInvalidLanguage) {
		t.Fatalf("invalid language err=%v", err)
	}
	reminder, err := f.svc.Update(ctx, "u-1", EmailNotificationPreferences{Enabled: true, AdvanceReminder: true, Language: "cs"}, 2)
	if err != nil || reminder.Version != 3 || !reminder.Preferences.AdvanceReminder {
		t.Fatalf("advance reminder stored as given: %+v err=%v", reminder, err)
	}
}

func TestEmailNotificationVerificationConfirmsNormalizedCodeOnce(t *testing.T) {
	f := newNotificationFixture(t)
	ctx := context.Background()
	calls := 0
	started, err := f.svc.StartVerification(ctx, "u-1", " Anna@Example.TEST ", "cs", countingAdmit(&calls))
	if err != nil {
		t.Fatal(err)
	}
	if started.Pending == nil || started.Pending.Address != "Anna@example.test" || started.Version != 2 {
		t.Fatalf("start view=%+v", started)
	}
	if calls != 1 {
		t.Fatalf("admit calls=%d want 1", calls)
	}
	code := f.lastCode(t)
	typed := strings.ToLower(code[:4] + "-" + code[4:])
	done, err := f.svc.ConfirmVerification(ctx, "u-1", typed)
	if err != nil {
		t.Fatalf("confirm with lowercase and hyphen: %v", err)
	}
	if done.Destination == nil || done.Destination.Source != "own" || done.Destination.Address != "Anna@example.test" || done.Pending != nil || done.Version != 3 {
		t.Fatalf("confirmed view=%+v", done)
	}
	if _, err := f.svc.ConfirmVerification(ctx, "u-1", code); !errors.Is(err, ErrEmailNotificationCodeInvalid) {
		t.Fatalf("reused code err=%v want invalid", err)
	}
}

// A wrong code is recorded and committed. After five wrong entries the challenge
// is exhausted: every answer reports no pending verification, even while the row
// still exists, and the right code no longer works.
func TestEmailNotificationExhaustedChallengeReadsAsNoPendingEverywhere(t *testing.T) {
	f := newNotificationFixture(t)
	ctx := context.Background()
	calls := 0
	if _, err := f.svc.StartVerification(ctx, "u-1", "anna@example.test", "en", countingAdmit(&calls)); err != nil {
		t.Fatal(err)
	}
	code := f.lastCode(t)
	wrong := "2" + code[1:]
	if code[0] == '2' {
		wrong = "3" + code[1:]
	}
	for i := 0; i < emailNotificationMaxAttempts; i++ {
		if _, err := f.svc.ConfirmVerification(ctx, "u-1", wrong); !errors.Is(err, ErrEmailNotificationCodeInvalid) {
			t.Fatalf("attempt %d err=%v", i+1, err)
		}
	}
	if f.repo.pending == nil || f.repo.pending.Attempts != emailNotificationMaxAttempts {
		t.Fatalf("the exhausted row must still exist with attempts=5: %+v", f.repo.pending)
	}
	read, err := f.svc.Read(ctx, "u-1")
	if err != nil || read.Pending != nil {
		t.Fatalf("GET reported pending for an exhausted challenge: %+v err=%v", read, err)
	}
	if _, err := f.svc.ConfirmVerification(ctx, "u-1", code); !errors.Is(err, ErrEmailNotificationCodeInvalid) {
		t.Fatalf("right code after exhaustion err=%v want invalid", err)
	}
	updated, err := f.svc.Update(ctx, "u-1", EmailNotificationPreferences{Language: "en"}, read.Version)
	if err != nil || updated.Pending != nil {
		t.Fatalf("write answer reported pending for an exhausted challenge: %+v err=%v", updated, err)
	}
	if _, err := f.svc.StartVerification(ctx, "u-1", "other@example.test", "en", countingAdmit(&calls)); err != nil {
		t.Fatal(err)
	}
	if _, err := f.svc.ConfirmVerification(ctx, "u-1", code); !errors.Is(err, ErrEmailNotificationCodeInvalid) {
		t.Fatalf("old code after replacement err=%v want invalid", err)
	}
}

func TestEmailNotificationExpiredChallengeHiddenAndRemovedOnConfirm(t *testing.T) {
	f := newNotificationFixture(t)
	ctx := context.Background()
	calls := 0
	if _, err := f.svc.StartVerification(ctx, "u-1", "anna@example.test", "en", countingAdmit(&calls)); err != nil {
		t.Fatal(err)
	}
	code := f.lastCode(t)
	f.clock.now = f.clock.now.Add(emailNotificationVerificationTTL)
	read, err := f.svc.Read(ctx, "u-1")
	if err != nil || read.Pending != nil {
		t.Fatalf("expired challenge still pending: %+v err=%v", read, err)
	}
	if _, err := f.svc.ConfirmVerification(ctx, "u-1", code); !errors.Is(err, ErrEmailNotificationCodeInvalid) {
		t.Fatalf("expired code err=%v", err)
	}
	if f.repo.pending != nil {
		t.Fatal("expired challenge must be deleted on confirm")
	}
}

// A failed send removes its own challenge. The cleanup runs on a context the
// client cannot cancel, with its own bound. The mailer cancels the request
// context before it fails, which is the client-disconnect case. The cleanup
// transaction is inspected while it runs: its context must be live and carry a
// deadline of its own, because the caller's context is already cancelled.
func TestEmailNotificationFailedSendCleansUpOnDetachedContext(t *testing.T) {
	f := newNotificationFixture(t)
	reqCtx, cancel := context.WithCancel(context.Background())
	defer cancel()
	f.mailer.sendErr = errors.New("smtp unreachable")
	f.mailer.beforeSend = cancel
	var cleanupErr error
	var cleanupDeadline time.Time
	var cleanupHasDeadline bool
	f.repo.inspectTx = func(ctx context.Context) {
		cleanupErr = ctx.Err()
		cleanupDeadline, cleanupHasDeadline = ctx.Deadline()
	}
	calls := 0
	_, err := f.svc.StartVerification(reqCtx, "u-1", "anna@example.test", "en", countingAdmit(&calls))
	if !errors.Is(err, ErrEmailDeliveryFailed) {
		t.Fatalf("err=%v want delivery failed", err)
	}
	if f.repo.pending != nil {
		t.Fatal("an undelivered challenge must be removed")
	}
	if cleanupErr != nil {
		t.Fatalf("cleanup context was cancelled with the request: %v", cleanupErr)
	}
	if !cleanupHasDeadline || time.Until(cleanupDeadline) > emailNotificationCleanupBudget {
		t.Fatalf("cleanup must carry its own bound: ok=%v until=%v", cleanupHasDeadline, time.Until(cleanupDeadline))
	}
}

// discardUndelivered removes only the challenge whose mail failed. A newer
// challenge, stored by a concurrent request, survives.
func TestEmailNotificationDiscardRemovesOnlyTheFailedChallenge(t *testing.T) {
	f := newNotificationFixture(t)
	ctx := context.Background()
	calls := 0
	if _, err := f.svc.StartVerification(ctx, "u-1", "anna@example.test", "en", countingAdmit(&calls)); err != nil {
		t.Fatal(err)
	}
	failed := *f.repo.pending
	newer := EmailNotificationChallenge{Address: "anna@example.test", CodeHash: []byte("0123456789abcdef0123456789abcdef"), ExpiresAt: failed.ExpiresAt}
	f.repo.pending = &newer
	f.svc.discardUndelivered(ctx, "u-1", failed.Address, failed.CodeHash)
	if f.repo.pending == nil || !bytes.Equal(f.repo.pending.CodeHash, newer.CodeHash) {
		t.Fatalf("a newer challenge was removed: %+v", f.repo.pending)
	}
}

func TestEmailNotificationAddressRefusedBeforeBudgetOrSend(t *testing.T) {
	f := newNotificationFixture(t)
	ctx := context.Background()
	calls := 0
	for _, raw := range []string{"not-an-address", "bad@example.test"} {
		if _, err := f.svc.StartVerification(ctx, "u-1", raw, "en", countingAdmit(&calls)); !errors.Is(err, ErrEmailNotificationInvalidAddress) {
			t.Fatalf("%q err=%v want invalid address", raw, err)
		}
	}
	f.mailer.reject = true
	if _, err := f.svc.StartVerification(ctx, "u-1", "anna@example.test", "en", countingAdmit(&calls)); !errors.Is(err, ErrEmailNotificationInvalidAddress) {
		t.Fatalf("unsendable err=%v", err)
	}
	if calls != 0 || len(f.mailer.codes) != 0 {
		t.Fatalf("budget=%d sends=%d for refused addresses", calls, len(f.mailer.codes))
	}
}

func TestEmailNotificationInvalidLanguageRefusedBeforeBudget(t *testing.T) {
	f := newNotificationFixture(t)
	calls := 0
	if _, err := f.svc.StartVerification(context.Background(), "u-1", "anna@example.test", "de", countingAdmit(&calls)); !errors.Is(err, ErrEmailNotificationInvalidLanguage) {
		t.Fatalf("err=%v", err)
	}
	if calls != 0 {
		t.Fatalf("budget spent %d times for an invalid language", calls)
	}
}

func TestEmailNotificationBudgetRefusalSendsNothing(t *testing.T) {
	f := newNotificationFixture(t)
	refused := errors.New("budget refused")
	_, err := f.svc.StartVerification(context.Background(), "u-1", "anna@example.test", "en", func(string) error { return refused })
	if !errors.Is(err, refused) || len(f.mailer.codes) != 0 || f.repo.pending != nil {
		t.Fatalf("err=%v sends=%d pending=%v", err, len(f.mailer.codes), f.repo.pending)
	}
}

func TestEmailNotificationDestinationRuleOwnFirstThenSignIn(t *testing.T) {
	f := newNotificationFixture(t)
	ctx := context.Background()
	f.repo.signIn = "owner@example.test"
	view, err := f.svc.Read(ctx, "u-1")
	if err != nil || view.Destination == nil || view.Destination.Source != "sign_in" || view.Destination.Address != "owner@example.test" {
		t.Fatalf("sign-in destination=%+v err=%v", view.Destination, err)
	}
	calls := 0
	if _, err := f.svc.StartVerification(ctx, "u-1", "own@example.test", "en", countingAdmit(&calls)); err != nil {
		t.Fatal(err)
	}
	if _, err := f.svc.ConfirmVerification(ctx, "u-1", f.lastCode(t)); err != nil {
		t.Fatal(err)
	}
	view, err = f.svc.Read(ctx, "u-1")
	if err != nil || view.Destination == nil || view.Destination.Source != "own" || view.Destination.Address != "own@example.test" {
		t.Fatalf("own address must win over sign-in: %+v err=%v", view.Destination, err)
	}
}

func TestEmailNotificationTestMessageNeedsDestinationBeforeBudget(t *testing.T) {
	f := newNotificationFixture(t)
	calls := 0
	if err := f.svc.SendTest(context.Background(), "u-1", countingAdmit(&calls)); !errors.Is(err, ErrEmailNotificationNoDestination) {
		t.Fatalf("err=%v want no destination", err)
	}
	if calls != 0 || len(f.mailer.tests) != 0 {
		t.Fatalf("budget=%d sends=%d without a destination", calls, len(f.mailer.tests))
	}
	f.repo.signIn = "owner@example.test"
	if err := f.svc.SendTest(context.Background(), "u-1", countingAdmit(&calls)); err != nil {
		t.Fatal(err)
	}
	if calls != 1 || len(f.mailer.tests) != 1 || f.mailer.tests[0] != "owner@example.test" {
		t.Fatalf("budget=%d tests=%v", calls, f.mailer.tests)
	}
}

// Read answers from one repository load. Confirmation is one write, so the
// read cannot be built from two separate queries that could disagree.
func TestEmailNotificationReadIsOneRepositoryLoad(t *testing.T) {
	f := newNotificationFixture(t)
	if _, err := f.svc.Read(context.Background(), "u-1"); err != nil {
		t.Fatal(err)
	}
	if f.repo.loads != 1 {
		t.Fatalf("loads=%d want 1", f.repo.loads)
	}
}

func TestEmailNotificationDeletedAccountIsUnauthenticated(t *testing.T) {
	f := newNotificationFixture(t)
	f.repo.live = false
	ctx := context.Background()
	if _, err := f.svc.Read(ctx, "u-1"); !errors.Is(err, ErrUnauthenticated) {
		t.Fatalf("read err=%v", err)
	}
	if _, err := f.svc.Update(ctx, "u-1", EmailNotificationPreferences{Language: "en"}, 1); !errors.Is(err, ErrUnauthenticated) {
		t.Fatalf("update err=%v", err)
	}
}

func TestEmailNotificationCodeAlphabetAndLength(t *testing.T) {
	seen := map[string]bool{}
	for i := 0; i < 500; i++ {
		code, err := newEmailNotificationCode()
		if err != nil {
			t.Fatal(err)
		}
		if len(code) != emailNotificationCodeLength {
			t.Fatalf("length=%d", len(code))
		}
		for _, r := range code {
			if !strings.ContainsRune(emailNotificationAlphabet, r) {
				t.Fatalf("symbol %q outside the alphabet", r)
			}
			if strings.ContainsRune("01IOL", r) {
				t.Fatalf("look-alike %q in code %q", r, code)
			}
		}
		seen[code] = true
	}
	if len(seen) < 495 {
		t.Fatalf("only %d distinct codes in 500 draws", len(seen))
	}
}

func TestEmailNotificationCodeNormalization(t *testing.T) {
	for in, want := range map[string]string{
		"7kq2-m9xd":   "7KQ2M9XD",
		" 7KQ2 M9XD ": "7KQ2M9XD",
		"7KQ2M9XD":    "7KQ2M9XD",
	} {
		if got := normalizeEmailNotificationCode(in); got != want {
			t.Fatalf("normalize(%q)=%q want %q", in, got, want)
		}
	}
}

func TestEmailNotificationDigestBindsAccountAddressAndCode(t *testing.T) {
	svc := disabledNotificationFixture(t)
	base := svc.emailNotificationCodeDigest("u-1", "anna@example.test", "7KQ2M9XD")
	if !bytes.Equal(base, svc.emailNotificationCodeDigest("u-1", "anna@example.test", "7KQ2M9XD")) {
		t.Fatal("digest must be deterministic")
	}
	for name, other := range map[string][]byte{
		"account": svc.emailNotificationCodeDigest("u-2", "anna@example.test", "7KQ2M9XD"),
		"address": svc.emailNotificationCodeDigest("u-1", "bob@example.test", "7KQ2M9XD"),
		"code":    svc.emailNotificationCodeDigest("u-1", "anna@example.test", "7KQ2M9XE"),
	} {
		if bytes.Equal(base, other) {
			t.Fatalf("digest does not bind %s", name)
		}
	}
}

func TestNewEmailNotificationServiceRequiresRepositoryAndClock(t *testing.T) {
	if _, err := NewEmailNotificationService(nil, nil, time.Now); err == nil {
		t.Fatal("nil repository accepted")
	}
	if _, err := NewEmailNotificationService(&memNotificationRepo{}, nil, nil); err == nil {
		t.Fatal("nil clock accepted")
	}
}
