package household

import (
	"context"
	"testing"
)

type fakePhotoAccess struct {
	access PhotoViewAccess
	err    error
}

func (f fakePhotoAccess) PhotoViewAccess(context.Context, string, string) (PhotoViewAccess, error) {
	return f.access, f.err
}

const (
	actorUUID  = "11111111-1111-4111-8111-111111111111"
	targetUUID = "22222222-2222-4222-8222-222222222222"
)

func TestMayViewPhotoFollowsHouseholdRule(t *testing.T) {
	cases := []struct {
		name   string
		access PhotoViewAccess
		want   bool
	}{
		{"shares a household", PhotoViewAccess{SharesHousehold: true}, true},
		{"stranger", PhotoViewAccess{}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := NewPhotoViewers(fakePhotoAccess{access: tc.access}).MayViewPhoto(context.Background(), actorUUID, targetUUID)
			if err != nil || got != tc.want {
				t.Fatalf("MayViewPhoto = %v, %v; want %v", got, err, tc.want)
			}
		})
	}
}

// TestMayViewPhotoAllowsSelfWithEmptyFacts checks that an account may see its own
// photo even when the lookup reports no shared household.
func TestMayViewPhotoAllowsSelfWithEmptyFacts(t *testing.T) {
	got, err := NewPhotoViewers(fakePhotoAccess{}).MayViewPhoto(context.Background(), actorUUID, actorUUID)
	if err != nil || !got {
		t.Fatalf("self must see own photo: %v, %v", got, err)
	}
}

func TestMayViewPhotoRefusesMalformedIDs(t *testing.T) {
	got, err := NewPhotoViewers(fakePhotoAccess{access: PhotoViewAccess{SharesHousehold: true}}).MayViewPhoto(context.Background(), "not-a-uuid", targetUUID)
	if err != nil || got {
		t.Fatalf("malformed actor must be refused: %v, %v", got, err)
	}
}
