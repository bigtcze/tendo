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
	calls      int
	renameErr  error
	deleteErr  error
	countErr   error
	count      int64
	lastName   string
	lastAuth   string
	lastAt     time.Time
	hasTimeout bool
}

func (f *fakeLifecycle) RenameHousehold(ctx context.Context, _, _, authority, name string, _ int64) (Household, error) {
	f.calls++
	f.lastAuth, f.lastName = authority, name
	_, f.hasTimeout = ctx.Deadline()
	return Household{Name: name}, f.renameErr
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
	_, err := svc.Rename(context.Background(), lifecycleActor, lifecycleHouse, AuthorityHouseholdAdmin, "  \u200b  ", 1)
	var validation *ValidationError
	if !errors.As(err, &validation) || validation.Field != "name" || validation.Code != "invalid_characters" {
		t.Fatalf("err=%v", err)
	}
	if repo.calls != 0 {
		t.Fatalf("invalid name reached persistence")
	}
}

func TestLifecycleRenameTrimsNameAndBoundsCall(t *testing.T) {
	repo := &fakeLifecycle{}
	svc := NewLifecycleService(repo, nil)
	house, err := svc.Rename(context.Background(), lifecycleActor, lifecycleHouse, AuthorityInstanceAdmin, "  Home  ", 2)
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
	if _, err := svc.Rename(context.Background(), lifecycleActor, "not-a-uuid", AuthorityHouseholdAdmin, "Home", 1); !errors.Is(err, ErrNotFound) {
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
	_, renameErr := svc.Rename(context.Background(), lifecycleActor, lifecycleHouse, AuthorityHouseholdAdmin, "Home", 1)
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
