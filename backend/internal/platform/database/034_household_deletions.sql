-- +goose Up
-- #717 A1: permanent household deletion by a household administrator or an
-- instance administrator. The runtime role never deletes households directly
-- (033): the only path is public.delete_household, which runs as the migrator
-- (SECURITY DEFINER) so the ON DELETE CASCADE history removal is allowed
-- there and nowhere else.
--
-- Append-only record of who deleted which household. No name, timezone or
-- content is copied, and there is deliberately no foreign key to households:
-- the row must survive the household it describes.
CREATE TABLE household_deletions (
 household_id uuid PRIMARY KEY,
 actor_user_id uuid NOT NULL REFERENCES user_accounts(id),
 actor_authority text NOT NULL CHECK (actor_authority IN ('household_admin','instance_admin')),
 deleted_at timestamptz NOT NULL
);
REVOKE ALL ON household_deletions FROM PUBLIC;
GRANT SELECT, INSERT ON household_deletions TO tendo;

-- Lock order (ADR 0019): installation_state FOR UPDATE first, so deletions
-- serialize with each other and with instance-administrator grants; then the
-- household row FOR NO KEY UPDATE (ADR 0019 step 2; FOR UPDATE would block the
-- KEY SHARE an acceptance's membership insert takes), with the version,
-- authority and last-household checks under it; then the household's
-- invitations FOR UPDATE, so an
-- acceptance in flight (which locks its invitation before the account and
-- before its KEY SHARE on the household) finishes or waits here first; then the
-- member accounts FOR NO KEY UPDATE in ascending id order, collected after the
-- invitation lock so a member who just accepted is included.
CREATE FUNCTION public.delete_household(p_household uuid, p_actor uuid, p_authority text, p_expected_version bigint, p_at timestamptz)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
 v_version bigint;
 v_role text;
 v_setup_required boolean;
 v_members uuid[];
 v_member uuid;
BEGIN
 SELECT s.setup_required INTO v_setup_required FROM public.installation_state s WHERE s.singleton FOR UPDATE;

 SELECT h.version INTO v_version FROM public.households h WHERE h.id = p_household FOR NO KEY UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION 'household not found' USING ERRCODE = 'TD404';
 END IF;

 IF p_authority = 'household_admin' THEN
  SELECT m.role INTO v_role FROM public.household_memberships m
  WHERE m.household_id = p_household AND m.user_id = p_actor;
  IF NOT FOUND THEN
   RAISE EXCEPTION 'household not found' USING ERRCODE = 'TD404';
  END IF;
  IF v_role <> 'admin' THEN
   RAISE EXCEPTION 'household administrator required' USING ERRCODE = 'TD403';
  END IF;
 ELSIF p_authority = 'instance_admin' THEN
  IF v_setup_required OR NOT EXISTS (SELECT 1 FROM public.instance_admins g WHERE g.user_id = p_actor) THEN
   RAISE EXCEPTION 'instance administrator required' USING ERRCODE = 'TD403';
  END IF;
 ELSE
  RAISE EXCEPTION 'unknown deletion authority' USING ERRCODE = '22023';
 END IF;

 IF v_version <> p_expected_version THEN
  RAISE EXCEPTION 'household version changed' USING ERRCODE = 'TD412';
 END IF;

 IF (SELECT count(*) FROM public.households) <= 1 THEN
  RAISE EXCEPTION 'last household cannot be deleted' USING ERRCODE = 'TD409';
 END IF;

 PERFORM 1 FROM public.household_invitations i
 WHERE i.household_id = p_household ORDER BY i.id FOR UPDATE;

 SELECT coalesce(array_agg(m.user_id ORDER BY m.user_id), ARRAY[]::uuid[]) INTO v_members
 FROM public.household_memberships m WHERE m.household_id = p_household;
 PERFORM 1 FROM public.user_accounts u WHERE u.id = ANY (v_members) ORDER BY u.id FOR NO KEY UPDATE;

 INSERT INTO public.household_deletions(household_id, actor_user_id, actor_authority, deleted_at)
 VALUES (p_household, p_actor, p_authority, p_at);

 -- Capture the members whose default is this household before the cascade
 -- removes it; each gets its lowest-id remaining membership or NULL.
 FOREACH v_member IN ARRAY v_members LOOP
  UPDATE public.user_accounts u
  SET default_household_id = (
   SELECT m.household_id FROM public.household_memberships m
   WHERE m.user_id = v_member AND m.household_id <> p_household
   ORDER BY m.household_id LIMIT 1
  )
  WHERE u.id = v_member AND u.default_household_id = p_household;
 END LOOP;

 DELETE FROM public.households WHERE id = p_household;
END
$$;
REVOKE ALL ON FUNCTION public.delete_household(uuid, uuid, text, bigint, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_household(uuid, uuid, text, bigint, timestamptz) TO tendo;

-- +goose Down
-- Refuses once any household was deleted: the removed household's history is
-- gone and an earlier release cannot represent the deletion record.
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM household_deletions) THEN
  RAISE EXCEPTION 'migration 034 cannot be reversed after a household was deleted; restore a backup instead';
 END IF;
END $$;
DROP FUNCTION public.delete_household(uuid, uuid, text, bigint, timestamptz);
DROP TABLE household_deletions;
