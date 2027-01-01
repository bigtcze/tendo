package household

import (
	"context"
	"errors"
	"testing"
)

// failingPhotoVersions is a photo-version source whose read always fails.
type failingPhotoVersions struct{}

func (failingPhotoVersions) PhotoRevisionsByUserIDs(context.Context, []string) (map[string]string, error) {
	return nil, errors.New("photo read failed")
}

// TestPhotoVersionsNeedNoSourceOrAccounts proves the batched photo-version read
// never reaches a source when there is none to ask: no source, or no accounts
// to ask about, both yield an empty result and no error.
func TestPhotoVersionsNeedNoSourceOrAccounts(t *testing.T) {
	if got := photoVersions(context.Background(), nil, []string{"user-1"}); len(got) != 0 {
		t.Fatalf("nil source got=%v, want empty", got)
	}
	if got := photoVersions(context.Background(), failingPhotoVersions{}, nil); len(got) != 0 {
		t.Fatalf("no accounts got=%v, want empty, without a read", got)
	}
}

// TestPhotoReadFailureOmitsPhotosAndNeverFailsAResponse is the decision in ADR
// 0031: a failed photo-version read omits the field. Every household list that
// feeds photoVersion answers, with no photo, rather than failing.
func TestPhotoReadFailureOmitsPhotosAndNeverFailsAResponse(t *testing.T) {
	got := photoVersions(context.Background(), failingPhotoVersions{}, []string{"user-1"})
	if len(got) != 0 {
		t.Fatalf("a failed photo read must omit every photo, got %v", got)
	}

	// The account list is the real consumer: it must list the accounts with no
	// photoVersion when the photo source fails.
	repository, _ := accountFixture()
	service := NewAccountService(repository, accountLoginFake{logins: map[string]string{accountActor: "alice", accountTarget: "bob"}}, accountSignInFake{methods: map[string]SignInMethods{accountActor: {Password: true}, accountTarget: {OIDC: true}}}, accountResetFake{}, nil).WithPhotoVersions(failingPhotoVersions{})
	accounts, _, err := service.ListAccounts(context.Background(), accountActor, accountHouse, "", 50)
	if err != nil || len(accounts) != 2 {
		t.Fatalf("account list with a failing photo source accounts=%d err=%v, want both accounts and no error", len(accounts), err)
	}
	for _, account := range accounts {
		if account.PhotoVersion != "" {
			t.Fatalf("account %s carries photo %q after a failed read", account.Login, account.PhotoVersion)
		}
	}
}
