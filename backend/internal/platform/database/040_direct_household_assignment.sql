-- +goose Up
-- #943 slice 2: a household administrator adds an existing account directly
-- (ADR 0029). The target does not consent, so the membership is marked. A
-- marked membership is the only fact that tells a password reset the target
-- did not join this household itself.
--
-- Existing rows are consented memberships: false. Production insert paths
-- write the column explicitly; the default only keeps fixtures that predate
-- the column valid.
ALTER TABLE household_memberships ADD COLUMN added_directly boolean NOT NULL DEFAULT false;

-- Household-admin assignments join the instance-admin audit table. The CHECK
-- is widened by name; the original was created inline in migration 025.
ALTER TABLE household_member_assignments DROP CONSTRAINT household_member_assignments_actor_authority_check;
ALTER TABLE household_member_assignments ADD CONSTRAINT household_member_assignments_actor_authority_check
 CHECK (actor_authority IN ('instance_admin','household_admin'));

-- +goose Down
-- Refuses once the feature has been used: a marked membership or a
-- household-admin assignment row cannot be represented by the earlier schema,
-- so a rollback would silently drop the consent facts. Restore a backup instead.
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM household_memberships WHERE added_directly)
    OR EXISTS (SELECT 1 FROM household_member_assignments WHERE actor_authority = 'household_admin')
 THEN
  RAISE EXCEPTION 'migration 040 cannot be reversed after a household administrator added an account directly; restore a backup instead';
 END IF;
END $$;
ALTER TABLE household_member_assignments DROP CONSTRAINT household_member_assignments_actor_authority_check;
ALTER TABLE household_member_assignments ADD CONSTRAINT household_member_assignments_actor_authority_check
 CHECK (actor_authority IN ('instance_admin'));
ALTER TABLE household_memberships DROP COLUMN added_directly;
