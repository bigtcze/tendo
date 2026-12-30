-- +goose Up
-- #942 slice 1: MCP permission inheritance (ADR 0023). Each permission
-- (tendo:read, tendo:write) resolves to the most specific explicit value:
--   personal (per user, all households) -> household -> instance default.
-- The instance value keeps the existing per-account administrator columns as
-- this account's default; nothing is rewritten.
--
-- No existing row changes meaning. A household with no row inherits; a user
-- with the migration-032 defaults (both scopes, enabled, no allowed scopes)
-- inherits, so every existing opt-out stays an explicit personal deny.

-- One household's explicit value per permission. NULL is inherit, true is
-- allow, false is deny. Writable by a household administrator only (service
-- level); the runtime role cannot delete it directly, the household cascade does.
CREATE TABLE mcp_household_policies (
 household_id uuid PRIMARY KEY REFERENCES households(id) ON DELETE CASCADE,
 read_allowed boolean NULL,
 write_allowed boolean NULL,
 version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
 updated_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON mcp_household_policies FROM PUBLIC;
GRANT SELECT, INSERT ON mcp_household_policies TO tendo;
GRANT UPDATE (read_allowed, write_allowed, version, updated_at) ON mcp_household_policies TO tendo;

-- The account owner's explicit allows. user_scopes and user_enabled keep their
-- meaning: a scope outside user_scopes, or a switched-off user, is a personal
-- deny. A scope in user_allowed_scopes (and not denied) is a personal allow.
-- Empty by default, so the migration grants no allow.
ALTER TABLE mcp_account_policies ADD COLUMN user_allowed_scopes text[] NOT NULL DEFAULT ARRAY[]::text[]
  CHECK (user_allowed_scopes <@ ARRAY['tendo:read','tendo:write']::text[]);
GRANT UPDATE (user_allowed_scopes) ON mcp_account_policies TO tendo;

-- The audit table gains the household level and the allowed and denied scopes
-- of a personal or household value. Every CHECK on it is dropped by catalog
-- lookup (their generated names are not stable) and re-added below by name.
DO $$
DECLARE c record;
BEGIN
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'mcp_policy_events'::regclass AND contype = 'c' LOOP
  EXECUTE format('ALTER TABLE mcp_policy_events DROP CONSTRAINT %I', c.conname);
 END LOOP;
END $$;
ALTER TABLE mcp_policy_events ADD COLUMN household_id uuid NULL;
ALTER TABLE mcp_policy_events ADD COLUMN allowed_scopes text[] NULL CHECK (
  allowed_scopes IS NULL OR allowed_scopes <@ ARRAY['tendo:read','tendo:write']::text[]
);
ALTER TABLE mcp_policy_events ADD COLUMN denied_scopes text[] NULL CHECK (
  denied_scopes IS NULL OR denied_scopes <@ ARRAY['tendo:read','tendo:write']::text[]
);
ALTER TABLE mcp_policy_events ADD CONSTRAINT mcp_policy_events_policy_check CHECK (
  policy IN ('installation','account','user','household')
);
ALTER TABLE mcp_policy_events ADD CONSTRAINT mcp_policy_events_scopes_check CHECK (
  scopes IS NULL OR (cardinality(scopes) >= 1 AND scopes <@ ARRAY['tendo:read','tendo:write']::text[])
);
ALTER TABLE mcp_policy_events ADD CONSTRAINT mcp_policy_events_shape_check CHECK (
  (policy IN ('installation','household')) = (target_user_id IS NULL)
);
ALTER TABLE mcp_policy_events ADD CONSTRAINT mcp_policy_events_default_check CHECK (
  (policy = 'installation') = (default_account_enabled IS NOT NULL)
);
ALTER TABLE mcp_policy_events ADD CONSTRAINT mcp_policy_events_account_check CHECK (
  policy IN ('account','household') OR (enabled IS NOT NULL AND scopes IS NOT NULL)
);
ALTER TABLE mcp_policy_events ADD CONSTRAINT mcp_policy_events_user_actor_check CHECK (
  policy <> 'user' OR actor_user_id = target_user_id
);
ALTER TABLE mcp_policy_events ADD CONSTRAINT mcp_policy_events_household_check CHECK (
  (policy = 'household') = (household_id IS NOT NULL)
);
ALTER TABLE mcp_policy_events ADD CONSTRAINT mcp_policy_events_household_values_check CHECK (
  policy <> 'household' OR (allowed_scopes IS NOT NULL AND denied_scopes IS NOT NULL)
);

-- +goose Down
-- Refuses once any value beyond the migration-032 shape exists: a household
-- value, a personal allow, or an audit row of the new shape. An earlier release
-- cannot represent them, so a rollback would silently change access. Restore a
-- backup taken before the first household or allow change instead.
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM mcp_household_policies)
    OR EXISTS (SELECT 1 FROM mcp_account_policies WHERE cardinality(user_allowed_scopes) > 0)
    OR EXISTS (SELECT 1 FROM mcp_policy_events WHERE household_id IS NOT NULL OR allowed_scopes IS NOT NULL OR denied_scopes IS NOT NULL)
 THEN
  RAISE EXCEPTION 'migration 039 cannot be reversed after a household or personal MCP permission was set; restore a backup instead';
 END IF;
END $$;
DROP TABLE mcp_household_policies;
ALTER TABLE mcp_account_policies DROP COLUMN user_allowed_scopes;
DO $$
DECLARE c record;
BEGIN
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'mcp_policy_events'::regclass AND contype = 'c' LOOP
  EXECUTE format('ALTER TABLE mcp_policy_events DROP CONSTRAINT %I', c.conname);
 END LOOP;
END $$;
ALTER TABLE mcp_policy_events DROP COLUMN denied_scopes, DROP COLUMN allowed_scopes, DROP COLUMN household_id;
ALTER TABLE mcp_policy_events ADD CONSTRAINT mcp_policy_events_policy_check CHECK (policy IN ('installation','account','user'));
ALTER TABLE mcp_policy_events ADD CONSTRAINT mcp_policy_events_scopes_check CHECK (
  scopes IS NULL OR (cardinality(scopes) >= 1 AND scopes <@ ARRAY['tendo:read','tendo:write']::text[])
);
ALTER TABLE mcp_policy_events ADD CONSTRAINT mcp_policy_events_shape_check CHECK ((policy = 'installation') = (target_user_id IS NULL));
ALTER TABLE mcp_policy_events ADD CONSTRAINT mcp_policy_events_default_check CHECK ((policy = 'installation') = (default_account_enabled IS NOT NULL));
ALTER TABLE mcp_policy_events ADD CONSTRAINT mcp_policy_events_account_check CHECK (policy = 'account' OR (enabled IS NOT NULL AND scopes IS NOT NULL));
ALTER TABLE mcp_policy_events ADD CONSTRAINT mcp_policy_events_user_actor_check CHECK (policy <> 'user' OR actor_user_id = target_user_id);
