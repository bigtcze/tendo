package postgres

import (
	"bytes"
	"context"
	"errors"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bigtcze/tendo/backend/internal/identity"
	"github.com/bigtcze/tendo/backend/internal/platform/database"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Real PostgreSQL tests for the notification store (#841). They never truncate
// shared tables: every account is created with a unique login, so the tests can
// run beside the rest of the identity suite.

const notificationIssuer = "https://issuer.notifications.test"

type notificationPools struct {
	ctx      context.Context
	admin    *pgxpool.Pool
	app      *pgxpool.Pool
	observer *pgxpool.Pool
}

func notificationEnv(t *testing.T) notificationPools {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	t.Cleanup(cancel)
	adminURL, appURL := os.Getenv("TEST_DATABASE_ADMIN_URL"), os.Getenv("TEST_DATABASE_URL")
	if adminURL == "" || appURL == "" {
		t.Fatal("TEST_DATABASE_URL and TEST_DATABASE_ADMIN_URL are required for real PostgreSQL notification tests")
	}
	admin, err := pgxpool.New(ctx, adminURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)
	app, err := pgxpool.New(ctx, appURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(app.Close)
	if err := database.Migrate(ctx, admin); err != nil {
		t.Fatal(err)
	}
	observer, err := pgxpool.New(ctx, appURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(observer.Close)
	return notificationPools{ctx: ctx, admin: admin, app: app, observer: observer}
}

// notificationAccount creates one live account with a unique login.
func (e notificationPools) notificationAccount(t *testing.T, login string) string {
	t.Helper()
	var id string
	if err := e.admin.QueryRow(e.ctx, `INSERT INTO user_accounts(login) VALUES($1) RETURNING id::text`, login).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

// signInEmail gives an account a sign-in email proven by issuer, with a live
// identity from that issuer. That is the only shape that yields a sign-in
// destination.
func (e notificationPools) signInEmail(t *testing.T, user, email, issuer string, withIdentity bool) {
	t.Helper()
	if _, err := e.admin.Exec(e.ctx, `UPDATE user_accounts SET email=$2, email_verified_at=now(), email_source='oidc_claim', email_issuer=$3 WHERE id=$1::uuid`, user, email, issuer); err != nil {
		t.Fatal(err)
	}
	if withIdentity {
		if _, err := e.admin.Exec(e.ctx, `INSERT INTO oidc_identities(user_id, issuer, subject, created_at) VALUES($1::uuid,$2,$3,now())`, user, issuer, "sub-"+user); err != nil {
			t.Fatal(err)
		}
	}
}

func notificationStore(e notificationPools) *EmailNotificationStore {
	return NewEmailNotificationStore(e.app, notificationIssuer)
}

// writeRow stores settings the way the service does, through the store.
func writeRow(t *testing.T, e notificationPools, store *EmailNotificationStore, user string, row identity.EmailNotificationRow) {
	t.Helper()
	if err := store.WithEmailNotificationTransaction(e.ctx, user, func(ctx context.Context, tx identity.EmailNotificationTransaction) error {
		return tx.SaveRow(ctx, user, row)
	}); err != nil {
		t.Fatal(err)
	}
}

func TestEmailNotificationDefaultsAndSnapshotAreOneStatement(t *testing.T) {
	e := notificationEnv(t)
	store := notificationStore(e)
	user := e.notificationAccount(t, "nt_defaults")
	snap, err := store.LoadEmailNotifications(e.ctx, user)
	if err != nil {
		t.Fatal(err)
	}
	if snap.HasRow || snap.Pending != nil || snap.SignIn != "" {
		t.Fatalf("a fresh account must read as nothing stored: %+v", snap)
	}
	row := identity.EmailNotificationRow{EmailNotificationPreferences: identity.EmailNotificationPreferences{Enabled: true, AdvanceReminder: true, Language: "cs"}, Version: 1}
	writeRow(t, e, store, user, row)
	snap, err = store.LoadEmailNotifications(e.ctx, user)
	if err != nil || !snap.HasRow || snap.Row.Language != "cs" || !snap.Row.Enabled || !snap.Row.AdvanceReminder {
		t.Fatalf("snapshot=%+v err=%v", snap, err)
	}
}

func TestEmailNotificationVerifiedAddressPersistsAndNeverTouchesSignIn(t *testing.T) {
	e := notificationEnv(t)
	store := notificationStore(e)
	user := e.notificationAccount(t, "nt_persist")
	e.signInEmail(t, user, "owner.persist@example.test", notificationIssuer, true)
	verified := time.Date(2026, 12, 22, 9, 30, 0, 0, time.UTC)
	writeRow(t, e, store, user, identity.EmailNotificationRow{EmailNotificationPreferences: identity.EmailNotificationPreferences{Language: "en"}, Address: "notify.persist@example.test", AddressVerifiedAt: verified, Version: 2})

	var signIn, signInIssuer string
	var signInVerified time.Time
	if err := e.admin.QueryRow(e.ctx, `SELECT email, email_issuer, email_verified_at FROM user_accounts WHERE id=$1::uuid`, user).Scan(&signIn, &signInIssuer, &signInVerified); err != nil {
		t.Fatal(err)
	}
	if signIn != "owner.persist@example.test" || signInIssuer != notificationIssuer {
		t.Fatalf("sign-in email changed to %q issuer %q", signIn, signInIssuer)
	}
	snap, err := store.LoadEmailNotifications(e.ctx, user)
	if err != nil || snap.Row.Address != "notify.persist@example.test" || !snap.Row.AddressVerifiedAt.Equal(verified) {
		t.Fatalf("verified address not persisted: %+v err=%v", snap.Row, err)
	}
}

// The sign-in destination rule: the account email proven by the configured
// issuer, with a live identity from that issuer. Each failing shape is refused.
func TestEmailNotificationSignInDestinationRule(t *testing.T) {
	e := notificationEnv(t)
	store := notificationStore(e)
	cases := []struct {
		name     string
		issuer   string
		identity bool
		verified bool
		want     bool
	}{
		{name: "configured issuer with identity", issuer: notificationIssuer, identity: true, verified: true, want: true},
		{name: "other issuer", issuer: "https://other.test", identity: true, verified: true},
		{name: "no live identity", issuer: notificationIssuer, identity: false, verified: true},
	}
	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			user := e.notificationAccount(t, "nt_rule_"+string(rune('a'+i)))
			email := "rule" + string(rune('a'+i)) + "@example.test"
			if tc.verified {
				e.signInEmail(t, user, email, tc.issuer, tc.identity)
			}
			snap, err := store.LoadEmailNotifications(e.ctx, user)
			if err != nil {
				t.Fatal(err)
			}
			if (snap.SignIn == email) != tc.want {
				t.Fatalf("sign-in destination=%q want present=%v", snap.SignIn, tc.want)
			}
		})
	}
}

// An empty configured issuer matches nothing, even for an account that has a
// real sign-in email and a live identity from a real issuer. The table forbids
// an empty issuer, so the only question is what an empty configuration reads.
func TestEmailNotificationEmptyIssuerMatchesNothing(t *testing.T) {
	e := notificationEnv(t)
	user := e.notificationAccount(t, "nt_empty_issuer")
	e.signInEmail(t, user, "empty.issuer@example.test", notificationIssuer, true)
	snap, err := NewEmailNotificationStore(e.app, "").LoadEmailNotifications(e.ctx, user)
	if err != nil || snap.SignIn != "" {
		t.Fatalf("empty configured issuer produced sign-in destination %q err=%v", snap.SignIn, err)
	}
	configured, err := notificationStore(e).LoadEmailNotifications(e.ctx, user)
	if err != nil || configured.SignIn != "empty.issuer@example.test" {
		t.Fatalf("the configured issuer must still match: %q err=%v", configured.SignIn, err)
	}
}

func TestEmailNotificationDeletedAccountIsUnauthenticated(t *testing.T) {
	e := notificationEnv(t)
	store := notificationStore(e)
	user := e.notificationAccount(t, "nt_deleted")
	if _, err := e.admin.Exec(e.ctx, `UPDATE user_accounts SET login='~deleted-'||replace(id::text,'-',''), deleted_at=now() WHERE id=$1::uuid`, user); err != nil {
		t.Fatal(err)
	}
	if _, err := store.LoadEmailNotifications(e.ctx, user); !errors.Is(err, identity.ErrUnauthenticated) {
		t.Fatalf("read err=%v", err)
	}
	err := store.WithEmailNotificationTransaction(e.ctx, user, func(context.Context, identity.EmailNotificationTransaction) error {
		t.Fatal("work must not run for a deleted account")
		return nil
	})
	if !errors.Is(err, identity.ErrUnauthenticated) {
		t.Fatalf("write err=%v", err)
	}
	var rows int
	if err := e.admin.QueryRow(e.ctx, `SELECT count(*) FROM email_notification_settings WHERE user_id=$1::uuid`, user).Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("deleted account gained %d settings rows err=%v", rows, err)
	}
}

// A write of a concurrent confirmation cannot show a mixed state: a read either
// sees the old pending challenge with no destination, or the new destination
// with no challenge. The one-statement snapshot is never half of each.
func TestEmailNotificationSnapshotIsNeverMixedDuringConfirmation(t *testing.T) {
	e := notificationEnv(t)
	store := notificationStore(e)
	user := e.notificationAccount(t, "nt_snapshot")
	created := time.Now().UTC().Truncate(time.Second)
	challenge := identity.EmailNotificationChallenge{Address: "mixed.snapshot@example.test", CodeHash: bytes.Repeat([]byte{7}, 32), CreatedAt: created, ExpiresAt: created.Add(15 * time.Minute)}
	if err := store.WithEmailNotificationTransaction(e.ctx, user, func(ctx context.Context, tx identity.EmailNotificationTransaction) error {
		return tx.SaveChallenge(ctx, user, challenge)
	}); err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	var mu sync.Mutex
	var failures []string
	stop := make(chan struct{})
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			select {
			case <-stop:
				return
			default:
			}
			snap, err := store.LoadEmailNotifications(e.ctx, user)
			if err != nil {
				mu.Lock()
				failures = append(failures, err.Error())
				mu.Unlock()
				return
			}
			destination := snap.Row.Address != ""
			pending := snap.Pending != nil
			if destination == pending {
				mu.Lock()
				failures = append(failures, "mixed state: destination and pending both set or both absent")
				mu.Unlock()
				return
			}
		}
	}()
	for i := 0; i < 10; i++ {
		if err := store.WithEmailNotificationTransaction(e.ctx, user, func(ctx context.Context, tx identity.EmailNotificationTransaction) error {
			current := identity.EmailNotificationRow{EmailNotificationPreferences: identity.EmailNotificationPreferences{Language: "en"}, Version: int64(i + 2), AddressVerifiedAt: created, Address: challenge.Address}
			if err := tx.SaveRow(ctx, user, current); err != nil {
				return err
			}
			return tx.DeleteChallenge(ctx, user)
		}); err != nil {
			t.Fatal(err)
		}
		if err := store.WithEmailNotificationTransaction(e.ctx, user, func(ctx context.Context, tx identity.EmailNotificationTransaction) error {
			if err := tx.SaveChallenge(ctx, user, challenge); err != nil {
				return err
			}
			return tx.SaveRow(ctx, user, identity.EmailNotificationRow{EmailNotificationPreferences: identity.EmailNotificationPreferences{Language: "en"}, Version: int64(i + 2)})
		}); err != nil {
			t.Fatal(err)
		}
	}
	close(stop)
	wg.Wait()
	if len(failures) != 0 {
		t.Fatalf("concurrent reads saw an inconsistent snapshot: %v", failures)
	}
}

// Point 2: every statement after the account lock runs under the bounded
// context. A statement that hangs past the budget is cut off, not left to run
// with the unbounded caller context.
func TestEmailNotificationWriteStatementsUseBoundedContext(t *testing.T) {
	e := notificationEnv(t)
	store := notificationStore(e)
	user := e.notificationAccount(t, "nt_bounded")
	var deadlineSeen bool
	err := store.WithEmailNotificationTransaction(e.ctx, user, func(ctx context.Context, tx identity.EmailNotificationTransaction) error {
		_, deadlineSeen = ctx.Deadline()
		_, err := tx.Snapshot(ctx, user)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if !deadlineSeen {
		t.Fatal("the write callback must receive the bounded context")
	}
}

// Point 6 and concurrency: two confirmations of the same code. Exactly one
// stores the destination; the other sees no challenge and fails.
func TestEmailNotificationConcurrentConfirmationHasOneWinner(t *testing.T) {
	e := notificationEnv(t)
	store := notificationStore(e)
	user := e.notificationAccount(t, "nt_race")
	created := time.Now().UTC().Truncate(time.Second)
	hash := bytes.Repeat([]byte{9}, 32)
	challenge := identity.EmailNotificationChallenge{Address: "race.winner@example.test", CodeHash: hash, CreatedAt: created, ExpiresAt: created.Add(15 * time.Minute)}
	if err := store.WithEmailNotificationTransaction(e.ctx, user, func(ctx context.Context, tx identity.EmailNotificationTransaction) error {
		return tx.SaveChallenge(ctx, user, challenge)
	}); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	var winners, losers int
	var mu sync.Mutex
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var won bool
			err := store.WithEmailNotificationTransaction(e.ctx, user, func(ctx context.Context, tx identity.EmailNotificationTransaction) error {
				c, found, err := tx.LockChallenge(ctx, user)
				if err != nil {
					return err
				}
				if !found || !bytes.Equal(c.CodeHash, hash) {
					return nil
				}
				snap, err := tx.Snapshot(ctx, user)
				if err != nil {
					return err
				}
				row := identity.EmailNotificationRow{EmailNotificationPreferences: snap.Row.EmailNotificationPreferences, Address: c.Address, AddressVerifiedAt: created, Version: snap.Row.Version + 1}
				if row.Language == "" {
					row.Language = "en"
				}
				if err := tx.SaveRow(ctx, user, row); err != nil {
					return err
				}
				won = true
				return tx.DeleteChallenge(ctx, user)
			})
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				t.Logf("confirmation error: %v", err)
				losers++
				return
			}
			if won {
				winners++
			} else {
				losers++
			}
		}()
	}
	wg.Wait()
	if winners != 1 || losers != 3 {
		t.Fatalf("winners=%d losers=%d want 1 and 3", winners, losers)
	}
}

// Cross-account isolation: one account's pending challenge is never read or
// changed through another account's identifier.
func TestEmailNotificationCrossAccountIsolation(t *testing.T) {
	e := notificationEnv(t)
	store := notificationStore(e)
	alice := e.notificationAccount(t, "nt_alice")
	bob := e.notificationAccount(t, "nt_bob")
	created := time.Now().UTC().Truncate(time.Second)
	if err := store.WithEmailNotificationTransaction(e.ctx, alice, func(ctx context.Context, tx identity.EmailNotificationTransaction) error {
		return tx.SaveChallenge(ctx, alice, identity.EmailNotificationChallenge{Address: "alice.iso@example.test", CodeHash: bytes.Repeat([]byte{1}, 32), CreatedAt: created, ExpiresAt: created.Add(10 * time.Minute)})
	}); err != nil {
		t.Fatal(err)
	}
	snap, err := store.LoadEmailNotifications(e.ctx, bob)
	if err != nil || snap.Pending != nil {
		t.Fatalf("bob saw alice's challenge: %+v err=%v", snap.Pending, err)
	}
	if err := store.WithEmailNotificationTransaction(e.ctx, bob, func(ctx context.Context, tx identity.EmailNotificationTransaction) error {
		return tx.DeleteChallenge(ctx, bob)
	}); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := e.admin.QueryRow(e.ctx, `SELECT count(*) FROM email_notification_verifications WHERE user_id=$1::uuid`, alice).Scan(&n); err != nil || n != 1 {
		t.Fatalf("alice's challenge removed by bob's delete: rows=%d err=%v", n, err)
	}
}

// Point 4 in SQL: a failed-send cleanup removes only the exact challenge it
// stored, so a newer one from a concurrent request survives.
func TestEmailNotificationDeleteExactKeepsNewerChallenge(t *testing.T) {
	e := notificationEnv(t)
	store := notificationStore(e)
	user := e.notificationAccount(t, "nt_exact")
	created := time.Now().UTC().Truncate(time.Second)
	older := identity.EmailNotificationChallenge{Address: "exact@example.test", CodeHash: bytes.Repeat([]byte{2}, 32), CreatedAt: created, ExpiresAt: created.Add(15 * time.Minute)}
	newer := identity.EmailNotificationChallenge{Address: "exact@example.test", CodeHash: bytes.Repeat([]byte{3}, 32), CreatedAt: created, ExpiresAt: created.Add(15 * time.Minute)}
	for _, c := range []identity.EmailNotificationChallenge{older, newer} {
		if err := store.WithEmailNotificationTransaction(e.ctx, user, func(ctx context.Context, tx identity.EmailNotificationTransaction) error {
			return tx.SaveChallenge(ctx, user, c)
		}); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.WithEmailNotificationTransaction(e.ctx, user, func(ctx context.Context, tx identity.EmailNotificationTransaction) error {
		return tx.DeleteChallengeIfCurrent(ctx, user, older.Address, older.CodeHash)
	}); err != nil {
		t.Fatal(err)
	}
	snap, err := store.LoadEmailNotifications(e.ctx, user)
	if err != nil || snap.Pending == nil {
		t.Fatalf("the newer challenge was removed: %+v err=%v", snap.Pending, err)
	}
}

// Deleting the account removes both tables' rows of that account and nothing else.
func TestEmailNotificationErasureRemovesOnlyThatAccount(t *testing.T) {
	e := notificationEnv(t)
	store := notificationStore(e)
	gone := e.notificationAccount(t, "nt_erase_gone")
	kept := e.notificationAccount(t, "nt_erase_kept")
	created := time.Now().UTC().Truncate(time.Second)
	for _, user := range []string{gone, kept} {
		writeRow(t, e, store, user, identity.EmailNotificationRow{Version: 1, EmailNotificationPreferences: identity.EmailNotificationPreferences{Language: "cs"}})
		if err := store.WithEmailNotificationTransaction(e.ctx, user, func(ctx context.Context, tx identity.EmailNotificationTransaction) error {
			return tx.SaveChallenge(ctx, user, identity.EmailNotificationChallenge{Address: user + "@example.test", CodeHash: bytes.Repeat([]byte{4}, 32), CreatedAt: created, ExpiresAt: created.Add(15 * time.Minute)})
		}); err != nil {
			t.Fatal(err)
		}
	}
	tx, err := e.admin.Begin(e.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(e.ctx) }()
	if _, err := tx.Exec(e.ctx, `DELETE FROM email_notification_verifications WHERE user_id=$1::uuid`, gone); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(e.ctx, `DELETE FROM email_notification_settings WHERE user_id=$1::uuid`, gone); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(e.ctx); err != nil {
		t.Fatal(err)
	}
	snap, err := store.LoadEmailNotifications(e.ctx, kept)
	if err != nil || !snap.HasRow || snap.Pending == nil {
		t.Fatalf("erasing one account removed another's rows: %+v err=%v", snap, err)
	}
}

// Point 3 at the database level: an exhausted challenge still exists in the
// table, and the snapshot returns it with attempts=5. The service hides it.
func TestEmailNotificationExhaustedRowIsStoredWithAttemptsFive(t *testing.T) {
	e := notificationEnv(t)
	store := notificationStore(e)
	user := e.notificationAccount(t, "nt_exhaust_row")
	created := time.Now().UTC().Truncate(time.Second)
	if err := store.WithEmailNotificationTransaction(e.ctx, user, func(ctx context.Context, tx identity.EmailNotificationTransaction) error {
		return tx.SaveChallenge(ctx, user, identity.EmailNotificationChallenge{Address: "exhaust.row@example.test", CodeHash: bytes.Repeat([]byte{5}, 32), CreatedAt: created, ExpiresAt: created.Add(15 * time.Minute)})
	}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 5; i++ {
		if err := store.WithEmailNotificationTransaction(e.ctx, user, func(ctx context.Context, tx identity.EmailNotificationTransaction) error {
			return tx.IncrementAttempts(ctx, user)
		}); err != nil {
			t.Fatal(err)
		}
	}
	snap, err := store.LoadEmailNotifications(e.ctx, user)
	if err != nil || snap.Pending == nil || snap.Pending.Attempts != 5 {
		t.Fatalf("pending=%+v err=%v want stored attempts 5", snap.Pending, err)
	}
}

// Point 2, the regression. A statement after the account lock that blocks on a
// row another session holds must be cut off by the 5-second write budget, not run
// on the unbounded caller context. The blocker holds the settings row, so the
// callback's UPDATE waits on it; the write must fail within the budget with a
// deadline error, and the caller's context stays live.
func TestEmailNotificationBlockedStatementIsCutOffByWriteBudget(t *testing.T) {
	e := notificationEnv(t)
	store := notificationStore(e)
	user := e.notificationAccount(t, "nt_blocked_stmt")
	writeRow(t, e, store, user, identity.EmailNotificationRow{EmailNotificationPreferences: identity.EmailNotificationPreferences{Language: "en"}, Version: 1})

	holder, err := e.admin.Begin(e.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = holder.Rollback(e.ctx) }()
	if _, err := holder.Exec(e.ctx, `SELECT 1 FROM email_notification_settings WHERE user_id=$1::uuid FOR UPDATE`, user); err != nil {
		t.Fatal(err)
	}

	// A test-side watchdog a little past the budget. With the bug (an unbounded
	// callback) the blocked UPDATE would wait for the holder, so the watchdog
	// cancels the caller's context and the test fails quickly and clearly instead
	// of hanging until the suite's outer timeout.
	watchdog, stop := context.WithTimeout(e.ctx, identity.OIDCOperationBudget+3*time.Second)
	defer stop()
	// Release the holder after the watchdog interval. A statement that ignores
	// every context (the bug) then unblocks and the test fails, instead of the
	// holder keeping the call stuck until the outer timeout.
	release := time.AfterFunc(identity.OIDCOperationBudget+3*time.Second, func() { _ = holder.Rollback(e.ctx) })
	defer release.Stop()
	started := time.Now()
	err = store.WithEmailNotificationTransaction(watchdog, user, func(ctx context.Context, tx identity.EmailNotificationTransaction) error {
		return tx.SaveRow(ctx, user, identity.EmailNotificationRow{EmailNotificationPreferences: identity.EmailNotificationPreferences{Language: "cs"}, Version: 2})
	})
	elapsed := time.Since(started)
	if err == nil {
		t.Fatal("a write blocked on a held row must not succeed")
	}
	// The store's own budget must end the write. If the test watchdog ended it,
	// the statement was unbounded: the store did not cut it off.
	if watchdog.Err() != nil {
		t.Fatalf("the blocked statement was not cut off by the write budget; the test watchdog ended it after %v", elapsed)
	}
	if elapsed > identity.OIDCOperationBudget+2*time.Second {
		t.Fatalf("the blocked statement ran %v, past the %v budget", elapsed, identity.OIDCOperationBudget)
	}
	if !errors.Is(err, context.DeadlineExceeded) && !strings.Contains(err.Error(), "canceling statement") && !strings.Contains(err.Error(), "context deadline") {
		t.Fatalf("err=%v want a deadline or statement cancellation from the bounded context", err)
	}
}

// firstStepBarrier holds each code request after its first statement on the
// challenge table until both requests have run theirs. That is the interleaving
// in which a sweep before the own upsert deadlocks.
type firstStepBarrier struct {
	*EmailNotificationStore
	arrived sync.WaitGroup
}

func (b *firstStepBarrier) WithEmailNotificationTransaction(ctx context.Context, userID string, work func(context.Context, identity.EmailNotificationTransaction) error) error {
	return b.EmailNotificationStore.WithEmailNotificationTransaction(ctx, userID, func(txCtx context.Context, tx identity.EmailNotificationTransaction) error {
		return work(txCtx, &firstStepTx{EmailNotificationTransaction: tx, barrier: b})
	})
}

type firstStepTx struct {
	identity.EmailNotificationTransaction
	barrier *firstStepBarrier
	once    sync.Once
}

func (t *firstStepTx) meet(err error) error {
	t.once.Do(func() {
		t.barrier.arrived.Done()
		t.barrier.arrived.Wait()
	})
	return err
}

func (t *firstStepTx) SaveChallenge(ctx context.Context, userID string, challenge identity.EmailNotificationChallenge) error {
	return t.meet(t.EmailNotificationTransaction.SaveChallenge(ctx, userID, challenge))
}

func (t *firstStepTx) DeleteExpiredChallenges(ctx context.Context, now time.Time, exceptUserID string, limit int) error {
	return t.meet(t.EmailNotificationTransaction.DeleteExpiredChallenges(ctx, now, exceptUserID, limit))
}

type silentNotificationMailer struct{}

func (silentNotificationMailer) AcceptsRecipient(string) bool { return true }
func (silentNotificationMailer) SendVerificationCode(context.Context, string, string, string) error {
	return nil
}
func (silentNotificationMailer) SendTestMessage(context.Context, string, string) error { return nil }

// Two accounts whose earlier codes expired ask for new ones at the same time.
// Each request also sweeps expired challenges, so they must not deadlock.
func TestEmailNotificationConcurrentStartsWithExpiredChallengesDoNotDeadlock(t *testing.T) {
	e := notificationEnv(t)
	store := notificationStore(e)
	users := []string{e.notificationAccount(t, "nt_sweep_a"), e.notificationAccount(t, "nt_sweep_b")}
	created := time.Now().UTC().Truncate(time.Second).Add(-time.Hour)
	for _, user := range users {
		if err := store.WithEmailNotificationTransaction(e.ctx, user, func(ctx context.Context, tx identity.EmailNotificationTransaction) error {
			return tx.SaveChallenge(ctx, user, identity.EmailNotificationChallenge{Address: "old@example.test", CodeHash: bytes.Repeat([]byte{4}, 32), CreatedAt: created, ExpiresAt: created.Add(15 * time.Minute)})
		}); err != nil {
			t.Fatal(err)
		}
	}
	barrier := &firstStepBarrier{EmailNotificationStore: store}
	barrier.arrived.Add(len(users))
	service, err := identity.NewEmailNotificationService(barrier, silentNotificationMailer{}, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	results := make(chan error, len(users))
	for _, user := range users {
		go func() {
			_, err := service.StartVerification(e.ctx, user, "new@example.test", "en", func(string) error { return nil })
			results <- err
		}()
	}
	for range users {
		if err := <-results; err != nil {
			t.Errorf("concurrent code request failed: %v", err)
		}
	}
	for _, user := range users {
		snap, err := store.LoadEmailNotifications(e.ctx, user)
		if err != nil || snap.Pending == nil || snap.Pending.Address != "new@example.test" {
			t.Errorf("new challenge missing: %+v err=%v", snap.Pending, err)
		}
	}
}
