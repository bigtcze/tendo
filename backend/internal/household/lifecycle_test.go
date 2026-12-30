package household

import (
	"context"
	"errors"
	"testing"
	"time"
)

const (
	lifecycleActor = "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b60"
	lifecycleHouse = "0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b61"
)

type fakeLifecycle struct {
	calls        int
	renameErr    error
	deleteErr    error
	countErr     error
	count        int64
	lastName     string
	lastTimezone string
	lastAuth     string
	lastAt       time.Time
	hasTimeout   bool
}

// nameChange is a change that sets only the name.
func nameChange(name string) HouseholdChange { return HouseholdChange{Name: &name} }

func (f *fakeLifecycle) UpdateHousehold(ctx context.Context, _, _, authority string, change HouseholdChange, _ int64) (Household, error) {
	f.calls++
	f.lastAuth = authority
	f.lastName, f.lastTimezone = "", ""
	if change.Name != nil {
		f.lastName = *change.Name
	}
	if change.Timezone != nil {
		f.lastTimezone = *change.Timezone
	}
	_, f.hasTimeout = ctx.Deadline()
	return Household{Name: f.lastName}, f.renameErr
}

func (f *fakeLifecycle) DeleteHousehold(ctx context.Context, _, _, authority string, _ int64, at time.Time) error {
	f.calls++
	f.lastAuth, f.lastAt = authority, at
	_, f.hasTimeout = ctx.Deadline()
	return f.deleteErr
}

func (f *fakeLifecycle) CountHouseholds(ctx context.Context) (int64, error) {
	f.calls++
	_, f.hasTimeout = ctx.Deadline()
	return f.count, f.countErr
}

func TestLifecycleRenameValidatesBeforePersistence(t *testing.T) {
	repo := &fakeLifecycle{}
	svc := NewLifecycleService(repo, nil)
	_, err := svc.Update(context.Background(), lifecycleActor, lifecycleHouse, AuthorityHouseholdAdmin, nameChange("  \u200b  "), 1)
	var validation *ValidationError
	if !errors.As(err, &validation) || validation.Field != "name" || validation.Code != "invalid_characters" {
		t.Fatalf("err=%v", err)
	}
	if repo.calls != 0 {
		t.Fatalf("invalid name reached persistence")
	}
}

// An unknown timezone is refused with the creation rules and never persisted;
// the stored zone and version stay as they were.
func TestLifecycleUpdateValidatesTimezoneBeforePersistence(t *testing.T) {
	for _, zone := range []string{"Nowhere/Nothing", "Local", "+02:00", ""} {
		repo := &fakeLifecycle{}
		svc := NewLifecycleService(repo, nil)
		_, err := svc.Update(context.Background(), lifecycleActor, lifecycleHouse, AuthorityHouseholdAdmin, HouseholdChange{Timezone: &zone}, 1)
		var validation *ValidationError
		if !errors.As(err, &validation) || validation.Field != "timezone" || validation.Code != "invalid_iana_timezone" {
			t.Fatalf("zone %q err=%v", zone, err)
		}
		if repo.calls != 0 {
			t.Fatalf("zone %q reached persistence", zone)
		}
	}
}

// A timezone-only change passes the zone to the repository and leaves the name
// unset, so the repository keeps the stored name.
func TestLifecycleUpdateTimezoneOnly(t *testing.T) {
	repo := &fakeLifecycle{}
	svc := NewLifecycleService(repo, nil)
	zone := "Europe/Prague"
	if _, err := svc.Update(context.Background(), lifecycleActor, lifecycleHouse, AuthorityInstanceAdmin, HouseholdChange{Timezone: &zone}, 3); err != nil {
		t.Fatal(err)
	}
	if repo.lastTimezone != "Europe/Prague" || repo.lastName != "" || repo.lastAuth != AuthorityInstanceAdmin {
		t.Fatalf("timezone=%q name=%q auth=%q", repo.lastTimezone, repo.lastName, repo.lastAuth)
	}
}

// An update that changes no field must not reach the repository, so it cannot
// bump the version.
func TestLifecycleUpdateEmptyChangeNeverPersists(t *testing.T) {
	repo := &fakeLifecycle{}
	svc := NewLifecycleService(repo, nil)
	if _, err := svc.Update(context.Background(), lifecycleActor, lifecycleHouse, AuthorityHouseholdAdmin, HouseholdChange{}, 1); !errors.Is(err, errEmptyUpdate) {
		t.Fatalf("err=%v", err)
	}
	if repo.calls != 0 {
		t.Fatal("empty change reached persistence")
	}
}

func TestLifecycleRenameTrimsNameAndBoundsCall(t *testing.T) {
	repo := &fakeLifecycle{}
	svc := NewLifecycleService(repo, nil)
	house, err := svc.Update(context.Background(), lifecycleActor, lifecycleHouse, AuthorityInstanceAdmin, nameChange("  Home  "), 2)
	if err != nil {
		t.Fatal(err)
	}
	if house.Name != "Home" || repo.lastName != "Home" || repo.lastAuth != AuthorityInstanceAdmin {
		t.Fatalf("name=%q lastName=%q auth=%q", house.Name, repo.lastName, repo.lastAuth)
	}
	if !repo.hasTimeout {
		t.Fatal("repository call is not bounded by a deadline")
	}
}

func TestLifecycleRejectsMalformedIdentifiersWithoutPersistence(t *testing.T) {
	repo := &fakeLifecycle{}
	svc := NewLifecycleService(repo, nil)
	if _, err := svc.Update(context.Background(), lifecycleActor, "not-a-uuid", AuthorityHouseholdAdmin, nameChange("Home"), 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("rename err=%v", err)
	}
	if err := svc.Delete(context.Background(), "nope", lifecycleHouse, AuthorityHouseholdAdmin, 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("delete err=%v", err)
	}
	if repo.calls != 0 {
		t.Fatalf("malformed identifier reached persistence")
	}
}

func TestLifecycleDeleteUsesInjectedClockAndPassesRefusals(t *testing.T) {
	at := time.Date(2026, 12, 11, 9, 0, 0, 0, time.FixedZone("CET", 3600))
	repo := &fakeLifecycle{deleteErr: ErrLastHousehold}
	svc := NewLifecycleService(repo, func() time.Time { return at })
	if err := svc.Delete(context.Background(), lifecycleActor, lifecycleHouse, AuthorityHouseholdAdmin, 1); !errors.Is(err, ErrLastHousehold) {
		t.Fatalf("err=%v", err)
	}
	if !repo.lastAt.Equal(at) || repo.lastAt.Location() != time.UTC {
		t.Fatalf("deletion time=%v", repo.lastAt)
	}
}

func TestLifecycleInfrastructureFailureIsOpaque(t *testing.T) {
	secret := errors.New("pq: password authentication failed for user tendo")
	svc := NewLifecycleService(&fakeLifecycle{renameErr: secret, deleteErr: secret, countErr: secret}, nil)
	_, renameErr := svc.Update(context.Background(), lifecycleActor, lifecycleHouse, AuthorityHouseholdAdmin, nameChange("Home"), 1)
	if !errors.Is(renameErr, errUnavailable) {
		t.Fatalf("rename err=%v want errUnavailable", renameErr)
	}
	if deleteErr := svc.Delete(context.Background(), lifecycleActor, lifecycleHouse, AuthorityHouseholdAdmin, 1); !errors.Is(deleteErr, errUnavailable) {
		t.Fatalf("delete err=%v want errUnavailable", deleteErr)
	}
	if _, countErr := svc.Deletable(context.Background()); !errors.Is(countErr, errUnavailable) {
		t.Fatalf("deletable err=%v want errUnavailable", countErr)
	}
}

func TestLifecycleDeletableNeedsAnotherHousehold(t *testing.T) {
	for _, tc := range []struct {
		count int64
		want  bool
	}{{1, false}, {2, true}, {5, true}} {
		svc := NewLifecycleService(&fakeLifecycle{count: tc.count}, nil)
		got, err := svc.Deletable(context.Background())
		if err != nil || got != tc.want {
			t.Fatalf("count=%d got=%v err=%v want=%v", tc.count, got, err, tc.want)
		}
	}
}
