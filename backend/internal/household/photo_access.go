package household

import (
	"context"

	"github.com/bigtcze/tendo/backend/internal/platform/ids"
)

// PhotoViewAccess is the fact set behind one profile photo visibility decision.
// Membership comes from household_memberships; the administrator grant and the
// deleted-account check come from instance_admins and user_accounts. None of
// these facts is identity data such as an OIDC identity or a session.
type PhotoViewAccess struct {
	// SharesHousehold reports a household in which both accounts are current members.
	SharesHousehold bool
	// InstanceAdmin reports a live instance-admin grant held by the actor.
	InstanceAdmin bool
	// TargetLive reports that the photo's account is not deleted.
	TargetLive bool
}

// PhotoAccessLookup reads PhotoViewAccess from the household repository.
type PhotoAccessLookup interface {
	PhotoViewAccess(ctx context.Context, actorID, targetID string) (PhotoViewAccess, error)
}

// PhotoViewers decides who may see an account's SSO profile photo (ADR 0031).
// The rule is household-owned: the account itself, any account that shares a
// household with it, and an instance administrator for a live account (the
// same accounts the administrator directory lists).
type PhotoViewers struct {
	lookup PhotoAccessLookup
}

// NewPhotoViewers wires the visibility rule to the household repository.
func NewPhotoViewers(lookup PhotoAccessLookup) *PhotoViewers {
	return &PhotoViewers{lookup: lookup}
}

// MayViewPhoto reports whether actorID may see targetID's photo. Malformed IDs
// are refused, not errors.
func (v *PhotoViewers) MayViewPhoto(ctx context.Context, actorID, targetID string) (bool, error) {
	if !ids.IsCanonicalUUID(actorID) || !ids.IsCanonicalUUID(targetID) {
		return false, nil
	}
	if actorID == targetID {
		return true, nil
	}
	access, err := v.lookup.PhotoViewAccess(ctx, actorID, targetID)
	if err != nil {
		return false, err
	}
	return access.SharesHousehold || (access.InstanceAdmin && access.TargetLive), nil
}
