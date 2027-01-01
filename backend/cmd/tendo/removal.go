package main

import (
	"time"

	"github.com/bigtcze/tendo/backend/internal/household"
	householdpostgres "github.com/bigtcze/tendo/backend/internal/household/postgres"
	householddb "github.com/bigtcze/tendo/backend/internal/household/postgres/dbgen"
	identityhttp "github.com/bigtcze/tendo/backend/internal/identity/httpapi"
	identitypostgres "github.com/bigtcze/tendo/backend/internal/identity/postgres"
	itempostgres "github.com/bigtcze/tendo/backend/internal/item/postgres"
	subjectpostgres "github.com/bigtcze/tendo/backend/internal/subject/postgres"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Direct-add budgets per actor (ADR 0029): a short burst window and a longer
// hourly window, both from the shared limiter. Every attempt spends budget,
// including one that finds no account.
const (
	directAddBurstLimit  = 5
	directAddHourlyLimit = 20
)

// newDirectAssignmentPolicy wires the household-admin direct add: the identity
// login lock, the assignment effects of the identity and subject modules, and
// the two per-actor budgets. Registration state is passed in, so the refusal
// is decided by the same configuration as the registration route.
func newDirectAssignmentPolicy(pool *pgxpool.Pool, registrationEnabled bool) household.DirectAssignmentPolicy {
	return newDirectAssignmentPolicyAt(pool, registrationEnabled, time.Now)
}

// newDirectAssignmentPolicyAt is newDirectAssignmentPolicy with an explicit
// clock for the two budgets. Only tests pass a different clock.
func newDirectAssignmentPolicyAt(pool *pgxpool.Pool, registrationEnabled bool, now func() time.Time) household.DirectAssignmentPolicy {
	burst := identityhttp.NewAdmitFuncAt(directAddBurstLimit, time.Minute, now)
	hourly := identityhttp.NewAdmitFuncAt(directAddHourlyLimit, time.Hour, now)
	return household.DirectAssignmentPolicy{
		Repository: householdpostgres.NewDirectAssignmentRepository(pool,
			func(tx householddb.DBTX) household.DirectAccountLocker {
				return identitypostgres.NewAssignmentEffects(tx)
			},
			householdpostgres.AssignmentEffectFactories{
				Accounts: func(tx householddb.DBTX) household.AssignableAccountLocker {
					return identitypostgres.NewAssignmentEffects(tx)
				},
				Defaults: func(tx householddb.DBTX) household.AssignmentDefaultSetter {
					return identitypostgres.NewAssignmentEffects(tx)
				},
				Persons: func(tx householddb.DBTX) household.AssignmentPersonProvisioner {
					return subjectpostgres.NewMemberPersonProvisioner(tx)
				},
			}),
		Admit: func(actorID string) bool {
			// Both windows always count the attempt, so a denied burst still
			// spends hourly budget; short-circuiting would let an actor probe
			// faster than the hourly window allows.
			inBurst := burst(actorID)
			inHour := hourly(actorID)
			return inBurst && inHour
		},
		RegistrationEnabled: registrationEnabled,
	}
}

// newInstanceAdminCenter wires the instance-admin household center (ADR 0020):
// the removal effects of ADR 0019 plus the assignment effects of the identity
// and subject modules, all on the instance-admin transaction.
func newInstanceAdminCenter(pool *pgxpool.Pool, logins household.LoginLookup, signIn household.SignInMethodsLookup, photos household.PhotoVersionLookup) *household.InstanceAdminCenter {
	repository := householdpostgres.NewInstanceAdminCenterRepository(pool, memberRemovalEffectFactories(), householdpostgres.AssignmentEffectFactories{
		Accounts: func(tx householddb.DBTX) household.AssignableAccountLocker {
			return identitypostgres.NewAssignmentEffects(tx)
		},
		Defaults: func(tx householddb.DBTX) household.AssignmentDefaultSetter {
			return identitypostgres.NewAssignmentEffects(tx)
		},
		Persons: func(tx householddb.DBTX) household.AssignmentPersonProvisioner {
			return subjectpostgres.NewMemberPersonProvisioner(tx)
		},
	}, func(tx householddb.DBTX) household.AccountDirectory {
		return identitypostgres.NewAccountDirectory(tx)
	}, func(tx householddb.DBTX) household.AccountLoginRenamer {
		return identitypostgres.NewAccountRenamer(tx)
	})
	// ADR 0022: the global account deletion shares the removal effects of ADR
	// 0019 and the identity-owned account eraser on its own transaction.
	deletions := household.NewAccountDeletionService(householdpostgres.NewAccountDeletionRepository(
		pool, memberRemovalEffectFactories(), func(tx householddb.DBTX) household.AccountEraser {
			return identitypostgres.NewAccountEraser(tx)
		}), time.Now)
	return household.NewInstanceAdminCenter(repository, logins, signIn, time.Now).WithAccountDeletion(deletions).WithPhotoVersions(photos)
}

// newMemberRemovalService wires each module's transactional removal effect
// (ADR 0019) into one household-owned removal transaction.
func newMemberRemovalService(pool *pgxpool.Pool) *household.MemberRemovalService {
	return household.NewMemberRemovalService(householdpostgres.NewMemberRemovalRepository(pool, memberRemovalEffectFactories()), time.Now)
}

func memberRemovalEffectFactories() householdpostgres.MemberRemovalEffectFactories {
	return householdpostgres.MemberRemovalEffectFactories{
		Invitations: func(tx householddb.DBTX) household.InvitationRevoker { return identitypostgres.NewRemovalEffects(tx) },
		Items: func(tx householddb.DBTX) household.ResponsibilityReleaser {
			return itempostgres.NewResponsibilityReleaser(tx)
		},
		Subjects: func(tx householddb.DBTX) household.MemberPersonUnlinker {
			return subjectpostgres.NewMemberPersonUnlinker(tx)
		},
		Resets: func(tx householddb.DBTX) household.PasswordResetRevoker {
			return identitypostgres.NewRemovalEffects(tx)
		},
		Accounts: func(tx householddb.DBTX) household.DefaultHouseholdReassigner {
			return identitypostgres.NewRemovalEffects(tx)
		},
	}
}
