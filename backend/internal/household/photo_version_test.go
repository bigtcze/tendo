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
	got, err := photoVersions(context.Background(), nil, []string{"user-1"})
	if err != nil || len(got) != 0 {
		t.Fatalf("nil source got=%v err=%v, want empty and no error", got, err)
	}
	got, err = photoVersions(context.Background(), failingPhotoVersions{}, nil)
	if err != nil || len(got) != 0 {
		t.Fatalf("no accounts got=%v err=%v, want empty and no error, without a read", got, err)
	}
	if _, err = photoVersions(context.Background(), failingPhotoVersions{}, []string{"user-1"}); err == nil {
		t.Fatal("a failing source must surface its error to the caller")
	}
}
