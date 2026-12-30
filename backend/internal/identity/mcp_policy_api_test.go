package identity

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

const (
	policyAdminID  = "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b80"
	policyTargetID = "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b81"
	policyPeerID   = "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b82"
	policyGoneID   = "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b99"
)

var (
	policyNow         = time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)
	errPolicyInjected = errors.New("policy injected failure")
)

// policyRepo is an in-memory MCPPolicyRepository that is also the transaction
// it opens. Every operation appends its name to log, so tests assert lock
// order. A missing row is inserted in memory only by UpdateAccountPolicy, so a
// refused repair leaves the row missing, as a rollback does.
type policyRepo struct {
	log      []string
	fail     string // the operation that returns errPolicyInjected
	admins   map[string]bool
	accounts map[string]bool
	rows     map[string]MCPPolicyRow
	events   []MCPPolicyEvent
	// base holds the installation switch and the default terms.
	base MCPPolicyRecord
	// inst is the installation row (B1b2). Nil models a missing row.
	inst *MCPInstallationRow
	// grants and the revocations are the administrator grant state (B1b3).
	grants             map[string]MCPGrantRecord
	revocations        map[string]MCPRevocation
	accountRevocations map[string]MCPRevocation
	// memberships maps "user/household" to a role; households maps a household
	// id to its stored values (#942 household permissions).
	memberships map[string]string
	households  map[string]MCPHouseholdRow
}

func membershipKey(userID, householdID string) string { return userID + "/" + householdID }

// LockHouseholdForMembership is the fake of the shared lock: a non-member is
// not found, as the database answers.
func (r *policyRepo) LockHouseholdForMembership(_ context.Context, userID, householdID string) error {
	if err := r.step("lockHousehold"); err != nil {
		return err
	}
	if _, member := r.memberships[membershipKey(userID, householdID)]; !member {
		return ErrNotFound
	}
	return nil
}

func (r *policyRepo) GetMembership(_ context.Context, userID, householdID string) (string, error) {
	if err := r.step("membership"); err != nil {
		return "", err
	}
	role, member := r.memberships[membershipKey(userID, householdID)]
	if !member {
		return "", ErrNotFound
	}
	return role, nil
}

// LockHouseholdByID is the fake of the instance-administrator lock: any known
// household is lockable whether or not the actor belongs to it (#943).
func (r *policyRepo) LockHouseholdByID(_ context.Context, householdID string) error {
	if err := r.step("lockHouseholdByID"); err != nil {
		return err
	}
	if !r.householdKnown(householdID) {
		return ErrNotFound
	}
	return nil
}

// HouseholdExists reports whether the fake household is known: it has a
// membership, or a stored policy row. A household with neither does not exist.
func (r *policyRepo) HouseholdExists(_ context.Context, householdID string) (bool, error) {
	if err := r.step("householdExists"); err != nil {
		return false, err
	}
	return r.householdKnown(householdID), nil
}

func (r *policyRepo) householdKnown(householdID string) bool {
	if _, stored := r.households[householdID]; stored {
		return true
	}
	for key := range r.memberships {
		if strings.HasSuffix(key, "/"+householdID) {
			return true
		}
	}
	return false
}

func (r *policyRepo) ReadHouseholdPolicy(_ context.Context, householdID string) (MCPHouseholdRow, error) {
	if err := r.step("readHousehold"); err != nil {
		return MCPHouseholdRow{}, err
	}
	if row, ok := r.households[householdID]; ok {
		return row, nil
	}
	return MCPHouseholdRow{Read: MCPPermissionInherit, Write: MCPPermissionInherit, Version: 1}, nil
}

func (r *policyRepo) UpsertHouseholdPolicy(_ context.Context, householdID string, row MCPHouseholdRow, _ time.Time) error {
	if err := r.step("upsertHousehold"); err != nil {
		return err
	}
	r.households[householdID] = row
	return nil
}

func newPolicyRepo() *policyRepo {
	return &policyRepo{
		admins:   map[string]bool{policyAdminID: true},
		accounts: map[string]bool{policyTargetID: true},
		rows:     map[string]MCPPolicyRow{policyTargetID: policyRow(1, nil, nil, true, mcpBoth)},
		base: MCPPolicyRecord{
			InstallationFound: true, InstallationEnabled: true,
			DefaultAccountEnabled: true, DefaultMaxScopes: slices.Clone(mcpBoth),
		},
		inst:               &MCPInstallationRow{Enabled: true, DefaultAccountEnabled: true, DefaultMaxScopes: slices.Clone(mcpBoth), Version: 1},
		grants:             map[string]MCPGrantRecord{},
		revocations:        map[string]MCPRevocation{},
		accountRevocations: map[string]MCPRevocation{},
		memberships:        map[string]string{},
		households:         map[string]MCPHouseholdRow{},
	}
}

// policyEventID is a uuidv7-shaped id that grows with insertion, as the
// database's uuidv7() does within one process.
func policyEventID(n int) string {
	return fmt.Sprintf("0198a2f0-7c1e-7a53-9b0e-%012x", n)
}

// policyRow builds a stored row. Nil administrator terms follow the default.
func policyRow(version int64, adminEnabled *bool, adminMax []string, userEnabled bool, userScopes []string) MCPPolicyRow {
	return MCPPolicyRow{
		AdminEnabled: adminEnabled, AdminMaxScopes: adminMax,
		UserEnabled: userEnabled, UserScopes: userScopes, Version: version,
	}
}

func (r *policyRepo) step(name string) error {
	r.log = append(r.log, name)
	if r.fail == name {
		return errPolicyInjected
	}
	return nil
}

func (r *policyRepo) WithMCPPolicyTransaction(_ context.Context, work func(MCPPolicyTransaction) error) error {
	r.log = append(r.log, "tx")
	return work(r)
}

func (r *policyRepo) RequireInstanceAdmin(_ context.Context, actorID string) error {
	if err := r.step("admin"); err != nil {
		return err
	}
	if !r.admins[actorID] {
		return ErrInstanceAdminRequired
	}
	return nil
}

func (r *policyRepo) LockLiveAccount(_ context.Context, userID string) error {
	if err := r.step("lockAccount"); err != nil {
		return err
	}
	if !r.accounts[userID] {
		return ErrNotFound
	}
	return nil
}

func (r *policyRepo) LockAccountPolicy(_ context.Context, userID string) (MCPPolicyRow, bool, error) {
	if err := r.step("lockPolicy"); err != nil {
		return MCPPolicyRow{}, false, err
	}
	if row, ok := r.rows[userID]; ok {
		return row, false, nil
	}
	// The database default row: the account follows the defaults, version 1.
	return policyRow(1, nil, nil, true, slices.Clone(mcpBoth)), true, nil
}

func (r *policyRepo) UpdateAccountPolicy(_ context.Context, userID string, row MCPPolicyRow, _ time.Time) error {
	if err := r.step("update"); err != nil {
		return err
	}
	r.rows[userID] = row
	return nil
}

func (r *policyRepo) AppendPolicyEvent(_ context.Context, event MCPPolicyEvent) error {
	if err := r.step("event"); err != nil {
		return err
	}
	event.ID = policyEventID(len(r.events) + 1)
	r.events = append(r.events, event)
	return nil
}

func (r *policyRepo) LockInstallationPolicy(_ context.Context) (MCPInstallationRow, error) {
	if err := r.step("lockInstallation"); err != nil {
		return MCPInstallationRow{}, err
	}
	if r.inst == nil {
		return MCPInstallationRow{}, ErrMCPInstallationMissing
	}
	return *r.inst, nil
}

func (r *policyRepo) ReadInstallationPolicy(_ context.Context) (MCPInstallationRow, error) {
	if err := r.step("readInstallation"); err != nil {
		return MCPInstallationRow{}, err
	}
	if r.inst == nil {
		return MCPInstallationRow{}, ErrMCPInstallationMissing
	}
	return *r.inst, nil
}

func (r *policyRepo) UpdateInstallationPolicy(_ context.Context, row MCPInstallationRow, _ time.Time) error {
	if err := r.step("update"); err != nil {
		return err
	}
	if r.inst == nil {
		return ErrMCPInstallationMissing
	}
	stored := row
	r.inst = &stored
	return nil
}

// ListPolicyEvents returns events with id below afterID (when set), newest
// first, at most limit of them.
func (r *policyRepo) ListPolicyEvents(_ context.Context, afterID string, limit int) ([]MCPPolicyEvent, error) {
	if err := r.step("listEvents"); err != nil {
		return nil, err
	}
	var out []MCPPolicyEvent
	for i := len(r.events) - 1; i >= 0 && len(out) < limit; i-- {
		if afterID == "" || r.events[i].ID < afterID {
			out = append(out, r.events[i])
		}
	}
	return out, nil
}

func (r *policyRepo) ReadLiveAccountPolicy(_ context.Context, userID string) (MCPPolicyRecord, int64, error) {
	if err := r.step("read"); err != nil {
		return MCPPolicyRecord{}, 0, err
	}
	if !r.accounts[userID] {
		return MCPPolicyRecord{}, 0, ErrNotFound
	}
	record := r.base
	row, ok := r.rows[userID]
	if !ok {
		return record, 0, nil
	}
	record.AccountFound = true
	record.AdminEnabled, record.AdminMaxScopes = row.AdminEnabled, row.AdminMaxScopes
	record.UserEnabled, record.UserScopes = row.UserEnabled, row.UserScopes
	record.UserAllowedScopes = row.UserAllowedScopes
	// Household levels of every household the account belongs to, as the
	// database reads them: a stored value, or none (inherit) for a membership.
	for key := range r.memberships {
		member, householdID, _ := strings.Cut(key, "/")
		if member != userID {
			continue
		}
		record.Households = append(record.Households, MCPHouseholdLevel{
			HouseholdID: householdID, Explicit: r.explicitFor(householdID),
		})
	}
	return record, row.Version, nil
}

// explicitFor is one household's stored values as explicit scope booleans.
func (r *policyRepo) explicitFor(householdID string) map[string]bool {
	explicit := map[string]bool{}
	row := r.households[householdID]
	if row.Read != MCPPermissionInherit {
		explicit[MCPScopeRead] = row.Read == MCPPermissionAllow
	}
	if row.Write != MCPPermissionInherit {
		explicit[MCPScopeWrite] = row.Write == MCPPermissionAllow
	}
	return explicit
}

func newPolicyService(t *testing.T, repo *policyRepo, mcpEnabled bool) *MCPPolicyService {
	t.Helper()
	svc, err := NewMCPPolicyService(repo, mcpEnabled, func() time.Time { return policyNow })
	if err != nil {
		t.Fatal(err)
	}
	return svc
}

func policyAssertLog(t *testing.T, got []string, want ...string) {
	t.Helper()
	if !slices.Equal(got, want) {
		t.Fatalf("log=%v want %v", got, want)
	}
}

// policyAssertScopes requires a non-nil list: an empty set is [] on the wire.
func policyAssertScopes(t *testing.T, label string, got, want []string) {
	t.Helper()
	if got == nil || !slices.Equal(got, want) {
		t.Fatalf("%s=%#v want %#v", label, got, want)
	}
}

func TestMCPPolicyAdminReadRequiresInstanceAdmin(t *testing.T) {
	repo := newPolicyRepo()
	_, err := newPolicyService(t, repo, true).AccountPolicy(context.Background(), policyPeerID, policyTargetID)
	if !errors.Is(err, ErrInstanceAdminRequired) {
		t.Fatalf("err=%v want ErrInstanceAdminRequired", err)
	}
	policyAssertLog(t, repo.log, "tx", "admin")
}

func TestMCPPolicyAdminReadMalformedIDIsNotFound(t *testing.T) {
	for _, id := range []string{"", "not-a-uuid", strings.ToUpper(policyTargetID), strings.ReplaceAll(policyTargetID, "-", "")} {
		repo := newPolicyRepo()
		_, err := newPolicyService(t, repo, true).AccountPolicy(context.Background(), policyAdminID, id)
		if !errors.Is(err, ErrNotFound) {
			t.Fatalf("%q: err=%v want ErrNotFound", id, err)
		}
		policyAssertLog(t, repo.log, "tx", "admin")
	}
}

func TestMCPPolicyAdminReadDeletedIsNotFound(t *testing.T) {
	repo := newPolicyRepo()
	_, err := newPolicyService(t, repo, true).AccountPolicy(context.Background(), policyAdminID, policyGoneID)
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("err=%v want ErrNotFound", err)
	}
}

func TestMCPPolicyAdminReadNilAdminColumnsAndSortedUserScopes(t *testing.T) {
	repo := newPolicyRepo()
	repo.rows[policyTargetID] = policyRow(7, nil, nil, true, []string{MCPScopeWrite, MCPScopeRead})
	got, err := newPolicyService(t, repo, true).AccountPolicy(context.Background(), policyAdminID, policyTargetID)
	if err != nil {
		t.Fatal(err)
	}
	if got.AdminEnabled != nil || got.AdminMaxScopes != nil || got.Version != 7 || !got.UserEnabled {
		t.Fatalf("view=%+v", got)
	}
	policyAssertScopes(t, "userScopes", got.UserScopes, mcpBoth)
	policyAssertScopes(t, "effective", got.Effective, mcpBoth)
}

// TestMCPPolicyAdminReadEffectiveFollowsMCPFlag: the administrator view sorts
// the stored maximum; the effective set is empty while TENDO_MCP_ENABLED is off.
func TestMCPPolicyAdminReadEffectiveFollowsMCPFlag(t *testing.T) {
	for _, tc := range []struct {
		name    string
		enabled bool
		want    []string
	}{
		{"mcp on", true, mcpBoth},
		{"mcp off", false, []string{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo := newPolicyRepo()
			repo.rows[policyTargetID] = policyRow(3, mcpBool(true), []string{MCPScopeWrite, MCPScopeRead}, true, mcpBoth)
			got, err := newPolicyService(t, repo, tc.enabled).AccountPolicy(context.Background(), policyAdminID, policyTargetID)
			if err != nil {
				t.Fatal(err)
			}
			if got.AdminEnabled == nil || !*got.AdminEnabled {
				t.Fatal("administrator override lost")
			}
			policyAssertScopes(t, "adminMaxScopes", got.AdminMaxScopes, mcpBoth)
			policyAssertScopes(t, "effective", got.Effective, tc.want)
		})
	}
}

// TestMCPPolicyAdminReadMissingRowReportsRepair: a missing row reports the
// values its repair inserts, version 1, and an inactive effective set.
func TestMCPPolicyAdminReadMissingRowReportsRepair(t *testing.T) {
	repo := newPolicyRepo()
	delete(repo.rows, policyTargetID)
	got, err := newPolicyService(t, repo, true).AccountPolicy(context.Background(), policyAdminID, policyTargetID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Version != 1 || got.AdminEnabled != nil || got.AdminMaxScopes != nil || !got.UserEnabled {
		t.Fatalf("view=%+v", got)
	}
	policyAssertScopes(t, "userScopes", got.UserScopes, mcpBoth)
	policyAssertScopes(t, "effective", got.Effective, []string{})
}

// TestMCPPolicyAdminUpdateLockOrder: the administrator check, then the account
// lock, then the policy row lock, then the write and its single event.
func TestMCPPolicyAdminUpdateLockOrder(t *testing.T) {
	repo := newPolicyRepo()
	change := MCPAccountPolicyChange{Enabled: mcpBool(false), MaxScopes: mcpReadOnly}
	if _, err := newPolicyService(t, repo, true).UpdateAccountPolicy(context.Background(), policyAdminID, policyTargetID, change, 1); err != nil {
		t.Fatal(err)
	}
	policyAssertLog(t, repo.log, "tx", "admin", "lockAccount", "lockPolicy", "update", "event", "read")
}

func TestMCPPolicyAdminUpdateStaleVersionWritesNothing(t *testing.T) {
	repo := newPolicyRepo()
	change := MCPAccountPolicyChange{Enabled: mcpBool(false)}
	_, err := newPolicyService(t, repo, true).UpdateAccountPolicy(context.Background(), policyAdminID, policyTargetID, change, 6)
	if !errors.Is(err, ErrMCPPolicyPreconditionFailed) {
		t.Fatalf("err=%v want precondition failed", err)
	}
	policyAssertLog(t, repo.log, "tx", "admin", "lockAccount", "lockPolicy")
	if len(repo.events) != 0 || repo.rows[policyTargetID].Version != 1 {
		t.Fatal("a stale write stored or audited")
	}
}

// TestMCPPolicyAdminUpdateNoOpKeepsVersion: the same values, with maxScopes in
// another order, change nothing and append nothing.
func TestMCPPolicyAdminUpdateNoOpKeepsVersion(t *testing.T) {
	repo := newPolicyRepo()
	repo.rows[policyTargetID] = policyRow(4, mcpBool(false), mcpBoth, true, mcpBoth)
	change := MCPAccountPolicyChange{Enabled: mcpBool(false), MaxScopes: []string{MCPScopeWrite, MCPScopeRead}}
	got, err := newPolicyService(t, repo, true).UpdateAccountPolicy(context.Background(), policyAdminID, policyTargetID, change, 4)
	if err != nil {
		t.Fatal(err)
	}
	if slices.Contains(repo.log, "update") || len(repo.events) != 0 {
		t.Fatalf("no-op wrote: log=%v events=%d", repo.log, len(repo.events))
	}
	if got.Version != 4 {
		t.Fatalf("version=%d want 4", got.Version)
	}
}

func TestMCPPolicyAdminUpdateChangeBumpsVersionAndAudits(t *testing.T) {
	repo := newPolicyRepo()
	change := MCPAccountPolicyChange{Enabled: mcpBool(false), MaxScopes: []string{MCPScopeWrite, MCPScopeRead}}
	got, err := newPolicyService(t, repo, true).UpdateAccountPolicy(context.Background(), policyAdminID, policyTargetID, change, 1)
	if err != nil {
		t.Fatal(err)
	}
	if got.Version != 2 || repo.rows[policyTargetID].Version != 2 {
		t.Fatalf("version=%d stored=%d want 2", got.Version, repo.rows[policyTargetID].Version)
	}
	if len(repo.events) != 1 {
		t.Fatalf("events=%d want 1", len(repo.events))
	}
	ev := repo.events[0]
	if ev.Kind != MCPPolicyEventAccount || ev.ActorUserID != policyAdminID || ev.TargetUserID != policyTargetID {
		t.Fatalf("event=%+v", ev)
	}
	if ev.Enabled == nil || *ev.Enabled || !slices.Equal(ev.Scopes, mcpBoth) {
		t.Fatalf("event terms=%v %v", ev.Enabled, ev.Scopes)
	}
	if !slices.Equal(got.AdminMaxScopes, mcpBoth) || got.AdminEnabled == nil || *got.AdminEnabled {
		t.Fatalf("view=%+v", got)
	}
}

// TestMCPPolicyAdminUpdateNullTermsStoreNil: nil terms return to the default
// and are recorded as nil in the event.
func TestMCPPolicyAdminUpdateNullTermsStoreNil(t *testing.T) {
	repo := newPolicyRepo()
	repo.rows[policyTargetID] = policyRow(2, mcpBool(false), mcpReadOnly, true, mcpBoth)
	if _, err := newPolicyService(t, repo, true).UpdateAccountPolicy(context.Background(), policyAdminID, policyTargetID, MCPAccountPolicyChange{}, 2); err != nil {
		t.Fatal(err)
	}
	stored := repo.rows[policyTargetID]
	if stored.AdminEnabled != nil || stored.AdminMaxScopes != nil || stored.Version != 3 {
		t.Fatalf("stored=%+v", stored)
	}
	ev := repo.events[0]
	if ev.Enabled != nil || ev.Scopes != nil {
		t.Fatalf("event terms=%v %#v", ev.Enabled, ev.Scopes)
	}
}

func TestMCPPolicyAdminUpdateInvalidMaxScopesBeforeRepository(t *testing.T) {
	for _, tc := range []struct {
		name   string
		scopes []string
	}{
		{"empty", []string{}},
		{"duplicate", []string{MCPScopeRead, MCPScopeRead}},
		{"unknown", []string{"tendo:admin"}},
		{"three", []string{MCPScopeRead, MCPScopeWrite, "tendo:x"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo := newPolicyRepo()
			_, err := newPolicyService(t, repo, true).UpdateAccountPolicy(context.Background(), policyAdminID, policyTargetID, MCPAccountPolicyChange{MaxScopes: tc.scopes}, 1)
			policyAssertValidation(t, err, "maxScopes")
			if len(repo.log) != 0 {
				t.Fatalf("repository reached: %v", repo.log)
			}
		})
	}
}

func TestMCPPolicyAdminUpdateNilMaxScopesAccepted(t *testing.T) {
	repo := newPolicyRepo()
	if _, err := newPolicyService(t, repo, true).UpdateAccountPolicy(context.Background(), policyAdminID, policyTargetID, MCPAccountPolicyChange{Enabled: mcpBool(true)}, 1); err != nil {
		t.Fatalf("nil maxScopes: %v", err)
	}
}

// TestMCPPolicyAdminUpdateRepairWritesEvenAtDefaults: a missing row is always
// written and audited once, even when the values equal the defaults.
func TestMCPPolicyAdminUpdateRepairWritesEvenAtDefaults(t *testing.T) {
	repo := newPolicyRepo()
	delete(repo.rows, policyTargetID)
	got, err := newPolicyService(t, repo, true).UpdateAccountPolicy(context.Background(), policyAdminID, policyTargetID, MCPAccountPolicyChange{}, 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(repo.events) != 1 || !slices.Contains(repo.log, "update") {
		t.Fatalf("repair: log=%v events=%d", repo.log, len(repo.events))
	}
	if got.Version != 2 {
		t.Fatalf("version=%d want 2", got.Version)
	}
}

func TestMCPPolicyAdminUpdateNotAdminWritesNothing(t *testing.T) {
	repo := newPolicyRepo()
	_, err := newPolicyService(t, repo, true).UpdateAccountPolicy(context.Background(), policyPeerID, policyTargetID, MCPAccountPolicyChange{Enabled: mcpBool(false)}, 1)
	if !errors.Is(err, ErrInstanceAdminRequired) {
		t.Fatalf("err=%v", err)
	}
	policyAssertLog(t, repo.log, "tx", "admin")
}

func TestMCPPolicyAdminUpdateRepositoryErrorAppendsNoEvent(t *testing.T) {
	repo := newPolicyRepo()
	repo.fail = "update"
	_, err := newPolicyService(t, repo, true).UpdateAccountPolicy(context.Background(), policyAdminID, policyTargetID, MCPAccountPolicyChange{Enabled: mcpBool(false)}, 1)
	if !errors.Is(err, errPolicyInjected) {
		t.Fatalf("err=%v want the injected error", err)
	}
	if len(repo.events) != 0 {
		t.Fatal("event appended after a failed update")
	}
}

// policyAssertValidation requires the 422 validation error on field.
func policyAssertValidation(t *testing.T, err error, field string) {
	t.Helper()
	var v *ValidationError
	if !errors.As(err, &v) || v.Field != field || v.Code != "invalid_value" {
		t.Fatalf("err=%v want ValidationError{%s, invalid_value}", err, field)
	}
}

func TestMCPPolicySettingsDeletedIsUnauthenticated(t *testing.T) {
	repo := newPolicyRepo()
	_, err := newPolicyService(t, repo, true).Settings(context.Background(), policyGoneID)
	if !errors.Is(err, ErrUnauthenticated) {
		t.Fatalf("err=%v want ErrUnauthenticated", err)
	}
}

// TestMCPPolicySettingsMaximumIgnoresOwnTerms: a user who switched themselves
// off still sees the maximum the operator and administrator allow.
func TestMCPPolicySettingsMaximumIgnoresOwnTerms(t *testing.T) {
	repo := newPolicyRepo()
	repo.rows[policyTargetID] = policyRow(5, nil, nil, false, mcpReadOnly)
	got, err := newPolicyService(t, repo, true).Settings(context.Background(), policyTargetID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Enabled || got.Version != 5 {
		t.Fatalf("view=%+v", got)
	}
	policyAssertScopes(t, "scopes", got.Scopes, mcpReadOnly)
	policyAssertScopes(t, "maximum", got.Maximum, mcpBoth)
	policyAssertScopes(t, "effective", got.Effective, []string{})
}

func TestMCPPolicySettingsEffectiveIsMaximumIntersectUser(t *testing.T) {
	repo := newPolicyRepo()
	repo.rows[policyTargetID] = policyRow(2, mcpBool(true), mcpBoth, true, mcpReadOnly)
	got, err := newPolicyService(t, repo, true).Settings(context.Background(), policyTargetID)
	if err != nil {
		t.Fatal(err)
	}
	policyAssertScopes(t, "maximum", got.Maximum, mcpBoth)
	policyAssertScopes(t, "effective", got.Effective, mcpReadOnly)
}

func TestMCPPolicySettingsAdminDisabledIsEmptyEffective(t *testing.T) {
	repo := newPolicyRepo()
	repo.rows[policyTargetID] = policyRow(2, mcpBool(false), mcpBoth, true, mcpBoth)
	got, err := newPolicyService(t, repo, true).Settings(context.Background(), policyTargetID)
	if err != nil {
		t.Fatal(err)
	}
	policyAssertScopes(t, "maximum", got.Maximum, []string{})
	policyAssertScopes(t, "effective", got.Effective, []string{})
}

func TestMCPPolicySettingsMCPOffIsEmptyBoth(t *testing.T) {
	repo := newPolicyRepo()
	got, err := newPolicyService(t, repo, false).Settings(context.Background(), policyTargetID)
	if err != nil {
		t.Fatal(err)
	}
	policyAssertScopes(t, "maximum", got.Maximum, []string{})
	policyAssertScopes(t, "effective", got.Effective, []string{})
}

func TestMCPPolicySettingsUpdateDeletedIsUnauthenticated(t *testing.T) {
	repo := newPolicyRepo()
	change := MCPSettingsChange{Enabled: true, Scopes: mcpReadOnly}
	_, err := newPolicyService(t, repo, true).UpdateSettings(context.Background(), policyGoneID, change, 1)
	if !errors.Is(err, ErrUnauthenticated) {
		t.Fatalf("err=%v want ErrUnauthenticated", err)
	}
	policyAssertLog(t, repo.log, "tx", "lockAccount")
}

func TestMCPPolicySettingsUpdateInvalidScopesBeforeRepository(t *testing.T) {
	for _, scopes := range [][]string{nil, {}, {MCPScopeRead, MCPScopeRead}, {"tendo:admin"}, {MCPScopeRead, MCPScopeWrite, MCPScopeRead}} {
		repo := newPolicyRepo()
		_, err := newPolicyService(t, repo, true).UpdateSettings(context.Background(), policyTargetID, MCPSettingsChange{Enabled: true, Scopes: scopes}, 1)
		policyAssertValidation(t, err, "scopes")
		if len(repo.log) != 0 {
			t.Fatalf("scopes %v reached the repository: %v", scopes, repo.log)
		}
	}
}

func TestMCPPolicySettingsUpdateNoOpWritesNoEvent(t *testing.T) {
	repo := newPolicyRepo()
	repo.rows[policyTargetID] = policyRow(3, nil, nil, true, []string{MCPScopeWrite, MCPScopeRead})
	got, err := newPolicyService(t, repo, true).UpdateSettings(context.Background(), policyTargetID, MCPSettingsChange{Enabled: true, Scopes: mcpBoth}, 3)
	if err != nil {
		t.Fatal(err)
	}
	if slices.Contains(repo.log, "update") || len(repo.events) != 0 || got.Version != 3 {
		t.Fatalf("no-op: log=%v events=%d version=%d", repo.log, len(repo.events), got.Version)
	}
}

func TestMCPPolicySettingsUpdateChangeAuditsUserEvent(t *testing.T) {
	repo := newPolicyRepo()
	got, err := newPolicyService(t, repo, true).UpdateSettings(context.Background(), policyTargetID, MCPSettingsChange{Enabled: false, Scopes: []string{MCPScopeWrite, MCPScopeRead}}, 1)
	if err != nil {
		t.Fatal(err)
	}
	policyAssertLog(t, repo.log, "tx", "lockAccount", "lockPolicy", "update", "event", "read")
	if len(repo.events) != 1 {
		t.Fatalf("events=%d want 1", len(repo.events))
	}
	ev := repo.events[0]
	if ev.Kind != MCPPolicyEventUser || ev.ActorUserID != policyTargetID || ev.TargetUserID != policyTargetID {
		t.Fatalf("event=%+v", ev)
	}
	if ev.Enabled == nil || *ev.Enabled || !slices.Equal(ev.Scopes, mcpBoth) {
		t.Fatalf("event terms=%v %v", ev.Enabled, ev.Scopes)
	}
	if got.Version != 2 || got.Enabled || !slices.Equal(got.Scopes, mcpBoth) {
		t.Fatalf("view=%+v", got)
	}
}

// TestMCPPolicySettingsUpdateAuditsResultingAllowAndDeny checks finding 3: the
// legacy settings event names the allow and deny the resulting row holds, the
// same derivation the personal write uses. An opt-out (the owner switches off)
// is denied for both scopes; a surviving allow is listed as allowed.
func TestMCPPolicySettingsUpdateAuditsResultingAllowAndDeny(t *testing.T) {
	t.Run("opt-out denies both scopes", func(t *testing.T) {
		repo := newPolicyRepo()
		row := policyRow(1, nil, nil, true, mcpBoth)
		row.UserAllowedScopes = []string{MCPScopeRead}
		repo.rows[policyTargetID] = row
		if _, err := newPolicyService(t, repo, true).UpdateSettings(context.Background(), policyTargetID, MCPSettingsChange{Enabled: false, Scopes: mcpBoth}, 1); err != nil {
			t.Fatal(err)
		}
		ev := repo.events[len(repo.events)-1]
		if !slices.Equal(ev.AllowedScopes, []string{}) || !slices.Equal(ev.DeniedScopes, mcpBoth) {
			t.Fatalf("opt-out audit allowed=%v denied=%v, want [] and %v", ev.AllowedScopes, ev.DeniedScopes, mcpBoth)
		}
	})
	t.Run("surviving allow is audited as allowed", func(t *testing.T) {
		// Read is allowed and stays in scope; the write scope is removed, so it is
		// denied by the scope list. The change itself is the audited write.
		repo := newPolicyRepo()
		row := policyRow(1, nil, nil, true, mcpBoth)
		row.UserAllowedScopes = []string{MCPScopeRead}
		repo.rows[policyTargetID] = row
		if _, err := newPolicyService(t, repo, true).UpdateSettings(context.Background(), policyTargetID, MCPSettingsChange{Enabled: true, Scopes: mcpReadOnly}, 1); err != nil {
			t.Fatal(err)
		}
		if len(repo.events) != 1 {
			t.Fatalf("events=%d want 1", len(repo.events))
		}
		ev := repo.events[0]
		if !slices.Equal(ev.AllowedScopes, []string{MCPScopeRead}) || !slices.Equal(ev.DeniedScopes, []string{MCPScopeWrite}) {
			t.Fatalf("surviving allow audit allowed=%v denied=%v, want [read] and [write]", ev.AllowedScopes, ev.DeniedScopes)
		}
	})
}

func TestMCPPolicySettingsUpdateStaleVersionWritesNothing(t *testing.T) {
	repo := newPolicyRepo()
	_, err := newPolicyService(t, repo, true).UpdateSettings(context.Background(), policyTargetID, MCPSettingsChange{Enabled: false, Scopes: mcpReadOnly}, 9)
	if !errors.Is(err, ErrMCPPolicyPreconditionFailed) {
		t.Fatalf("err=%v want precondition failed", err)
	}
	if slices.Contains(repo.log, "update") || len(repo.events) != 0 {
		t.Fatalf("stale write: log=%v", repo.log)
	}
}

// TestMCPPolicySettingsUserCannotWiden: the owner's write stores both scopes,
// but the effective set stays inside the administrator's read-only maximum.
func TestMCPPolicySettingsUserCannotWiden(t *testing.T) {
	repo := newPolicyRepo()
	repo.rows[policyTargetID] = policyRow(1, nil, mcpReadOnly, true, mcpReadOnly)
	got, err := newPolicyService(t, repo, true).UpdateSettings(context.Background(), policyTargetID, MCPSettingsChange{Enabled: true, Scopes: mcpBoth}, 1)
	if err != nil {
		t.Fatal(err)
	}
	policyAssertScopes(t, "scopes", got.Scopes, mcpBoth)
	policyAssertScopes(t, "maximum", got.Maximum, mcpReadOnly)
	policyAssertScopes(t, "effective", got.Effective, mcpReadOnly)
}

func TestMCPPolicySettingsUpdateRepositoryErrorAppendsNoEvent(t *testing.T) {
	repo := newPolicyRepo()
	repo.fail = "update"
	_, err := newPolicyService(t, repo, true).UpdateSettings(context.Background(), policyTargetID, MCPSettingsChange{Enabled: false, Scopes: mcpReadOnly}, 1)
	if !errors.Is(err, errPolicyInjected) {
		t.Fatalf("err=%v want the injected error", err)
	}
	if len(repo.events) != 0 {
		t.Fatal("event appended after a failed update")
	}
}

// TestMCPPolicySettingsPutNeverCreatesAllowAndOnlyNarrows: the legacy PUT
// stores the owner's scopes and switch, but a personal allow it did not set
// is never created, and an existing allow survives only while the owner still
// keeps the scope and the user is on.
func TestMCPPolicySettingsPutNeverCreatesAllowAndOnlyNarrows(t *testing.T) {
	cases := []struct {
		name    string
		allowed []string // stored user_allowed_scopes before the PUT
		change  MCPSettingsChange
		want    []string // stored user_allowed_scopes after the PUT
	}{
		{"no allow stored, PUT widens scopes", nil,
			MCPSettingsChange{Enabled: true, Scopes: mcpBoth}, nil},
		{"no allow stored, PUT switches on", nil,
			MCPSettingsChange{Enabled: true, Scopes: mcpReadOnly}, nil},
		{"allow kept while scope and user stay on", []string{MCPScopeRead},
			MCPSettingsChange{Enabled: true, Scopes: mcpBoth}, []string{MCPScopeRead}},
		{"allow dropped when the PUT removes its scope", []string{MCPScopeRead},
			MCPSettingsChange{Enabled: true, Scopes: mcpWriteOne}, nil},
		{"allow dropped when the PUT switches off", []string{MCPScopeRead},
			MCPSettingsChange{Enabled: false, Scopes: mcpBoth}, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			repo := newPolicyRepo()
			row := policyRow(1, nil, nil, true, mcpBoth)
			row.UserAllowedScopes = slices.Clone(tc.allowed)
			repo.rows[policyTargetID] = row
			if _, err := newPolicyService(t, repo, true).UpdateSettings(context.Background(), policyTargetID, tc.change, 1); err != nil {
				t.Fatal(err)
			}
			got := repo.rows[policyTargetID].UserAllowedScopes
			if !slices.Equal(sortedMCPScopes(got), sortedMCPScopes(tc.want)) {
				t.Fatalf("user_allowed_scopes=%v want %v", got, tc.want)
			}
		})
	}
}
