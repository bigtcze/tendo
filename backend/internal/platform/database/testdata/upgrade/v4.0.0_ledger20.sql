-- Historical schema fixture for the migration tests in package database (upgrade_fixture_test.go).
-- Source release: Tendo v4.0.0 (published GitHub release, image ghcr.io/bigtcze/tendo:v4.0.0).
-- Ledger: tendo_schema_migrations holds versions 1-20, all clean.
-- Compose: the v4.0.0 release compose.yaml, with PostgreSQL postgres:18.6-bookworm, run as a uniquely
--   named disposable Compose project on loopback. Data came from its public API (setup, invitations and
--   acceptance, a co-administrator promoted through the account role API, a password-reset link, items,
--   completions and an undo, OIDC link through the test-only provider overlay). The project and its volume
--   were removed afterwards.
-- Produced with: pg_dump --inserts --no-owner --no-comments; psql meta-commands (\restrict) removed.
-- Sanitized: password hashes, session and invitation token digests are synthetic (not derived from real secrets).
-- Time-adjusted (not a live capture): the fixture-pending invitation expires_at was set to 9999-12-31 23:59:59+00
--   so migration 031 (expires_at <= now()) can never clear its digest; the fixture-expired invitation is
--   backdated to 2026-12-22 and stays expired. Session and reset-token times are not compared with now() by any migration.
-- Restored only to the PostgreSQL 19 test server. Contains no production data.
--
-- PostgreSQL database dump
--


-- Dumped from database version 18.6 (Debian 18.6-1.pgdg12+2)
-- Dumped by pg_dump version 18.6 (Debian 18.6-1.pgdg12+2)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: pg_trgm; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;


--
-- Name: unaccent; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;


--
-- Name: tendo_item_search_normalize(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.tendo_item_search_normalize(value text) RETURNS text
    LANGUAGE sql STABLE STRICT
    SET search_path TO 'pg_catalog', 'pg_temp'
    RETURN "normalize"(public.unaccent('public.unaccent'::regdictionary, casefold(("normalize"(value, 'NFC'::text) COLLATE pg_unicode_fast))), 'NFC'::text);


--
-- Name: tendo_item_search_pattern(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.tendo_item_search_pattern(value text) RETURNS text
    LANGUAGE sql STABLE STRICT
    SET search_path TO 'pg_catalog', 'pg_temp'
    RETURN CASE WHEN (public.tendo_item_search_normalize(value) = ''::text) THEN NULL::text ELSE (('%'::text || replace(replace(replace(public.tendo_item_search_normalize(value), '\'::text, '\\'::text), '%'::text, '\%'::text), '_'::text, '\_'::text)) || '%'::text) END;


--
-- Name: tendo_items_search_text(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.tendo_items_search_text() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'pg_temp'
    AS $$
BEGIN
 NEW.search_text := public.tendo_item_search_normalize(NEW.title || E'\n' || COALESCE(NEW.notes, ''));
 RETURN NEW;
END
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: household_invitations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.household_invitations (
    id uuid DEFAULT uuidv7() NOT NULL,
    household_id uuid NOT NULL,
    created_by_user_id uuid NOT NULL,
    creation_key text NOT NULL,
    token_hash bytea NOT NULL,
    created_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    accepted_at timestamp with time zone,
    revoked_at timestamp with time zone,
    CONSTRAINT household_invitations_check CHECK ((expires_at > created_at)),
    CONSTRAINT household_invitations_check1 CHECK (((accepted_at IS NULL) OR (revoked_at IS NULL))),
    CONSTRAINT household_invitations_check2 CHECK (((accepted_at IS NULL) OR (accepted_at >= created_at))),
    CONSTRAINT household_invitations_check3 CHECK (((revoked_at IS NULL) OR (revoked_at >= created_at))),
    CONSTRAINT household_invitations_creation_key_check CHECK ((((octet_length(creation_key) >= 1) AND (octet_length(creation_key) <= 128)) AND (creation_key !~ '[^!-~]'::text))),
    CONSTRAINT household_invitations_token_hash_check CHECK ((octet_length(token_hash) = 32))
);


--
-- Name: household_memberships; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.household_memberships (
    user_id uuid NOT NULL,
    household_id uuid NOT NULL,
    role text NOT NULL,
    version bigint DEFAULT 1 NOT NULL,
    CONSTRAINT household_memberships_role_check CHECK ((role = ANY (ARRAY['admin'::text, 'member'::text]))),
    CONSTRAINT household_memberships_version_check CHECK ((version >= 1))
);


--
-- Name: household_role_changes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.household_role_changes (
    id uuid DEFAULT uuidv7() NOT NULL,
    household_id uuid NOT NULL,
    target_user_id uuid NOT NULL,
    actor_user_id uuid NOT NULL,
    previous_role text NOT NULL,
    new_role text NOT NULL,
    changed_at timestamp with time zone NOT NULL,
    CONSTRAINT household_role_changes_check CHECK ((previous_role <> new_role)),
    CONSTRAINT household_role_changes_new_role_check CHECK ((new_role = ANY (ARRAY['admin'::text, 'member'::text]))),
    CONSTRAINT household_role_changes_previous_role_check CHECK ((previous_role = ANY (ARRAY['admin'::text, 'member'::text])))
);


--
-- Name: households; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.households (
    id uuid DEFAULT uuidv7() NOT NULL,
    name character varying(100) NOT NULL,
    timezone character varying(128) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    version bigint DEFAULT 1 NOT NULL,
    CONSTRAINT households_name_check CHECK (((length(btrim((name)::text)) >= 1) AND (length(btrim((name)::text)) <= 100))),
    CONSTRAINT households_version_check CHECK ((version >= 1))
);


--
-- Name: installation_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.installation_state (
    singleton boolean DEFAULT true NOT NULL,
    setup_required boolean DEFAULT true NOT NULL,
    CONSTRAINT installation_state_singleton_check CHECK (singleton)
);


--
-- Name: item_completions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.item_completions (
    id uuid DEFAULT uuidv7() NOT NULL,
    household_id uuid NOT NULL,
    item_id uuid NOT NULL,
    completed_on date NOT NULL,
    completed_by_user_id uuid NOT NULL,
    cycle_attention_on date,
    recurrence_interval_value integer,
    recurrence_interval_unit text,
    recurrence_mode text,
    prior_workflow_state text NOT NULL,
    next_attention_on date,
    item_version_before bigint NOT NULL,
    idempotency_key character varying(128) NOT NULL,
    request_fingerprint bytea NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    undone_at timestamp with time zone,
    undone_by_user_id uuid,
    CONSTRAINT item_completions_check CHECK ((((recurrence_interval_value IS NULL) AND (recurrence_interval_unit IS NULL) AND (recurrence_mode IS NULL)) OR ((recurrence_interval_value IS NOT NULL) AND (recurrence_interval_unit IS NOT NULL) AND (recurrence_mode IS NOT NULL)))),
    CONSTRAINT item_completions_idempotency_key_check CHECK ((((octet_length((idempotency_key)::text) >= 1) AND (octet_length((idempotency_key)::text) <= 128)) AND ((idempotency_key)::text !~ '[^!-~]'::text))),
    CONSTRAINT item_completions_item_version_before_check CHECK ((item_version_before >= 1)),
    CONSTRAINT item_completions_prior_workflow_state_check CHECK ((prior_workflow_state = ANY (ARRAY['open'::text, 'in_progress'::text, 'waiting'::text, 'paused'::text]))),
    CONSTRAINT item_completions_recurrence_interval_unit_check CHECK ((recurrence_interval_unit = ANY (ARRAY['day'::text, 'week'::text, 'month'::text, 'year'::text]))),
    CONSTRAINT item_completions_recurrence_interval_value_check CHECK (((recurrence_interval_value >= 1) AND (recurrence_interval_value <= 999))),
    CONSTRAINT item_completions_recurrence_mode_check CHECK ((recurrence_mode = ANY (ARRAY['fixed'::text, 'after_completion'::text]))),
    CONSTRAINT item_completions_request_fingerprint_check CHECK ((octet_length(request_fingerprint) = 32)),
    CONSTRAINT item_completions_undo_actor_pair_check CHECK (((undone_at IS NULL) = (undone_by_user_id IS NULL)))
);


--
-- Name: items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.items (
    id uuid DEFAULT uuidv7() NOT NULL,
    household_id uuid NOT NULL,
    subject_id uuid NOT NULL,
    title character varying(200) NOT NULL,
    notes character varying(4000),
    attention_on date,
    workflow_state text DEFAULT 'open'::text NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    version bigint DEFAULT 1 NOT NULL,
    recurrence_interval_value integer,
    recurrence_interval_unit text,
    recurrence_mode text,
    done boolean DEFAULT false NOT NULL,
    responsible_user_id uuid,
    created_by_user_id uuid,
    creation_key text,
    creation_request_fingerprint bytea,
    search_text text NOT NULL COLLATE pg_catalog."C",
    CONSTRAINT items_creation_fingerprint_length CHECK (((creation_request_fingerprint IS NULL) OR (octet_length(creation_request_fingerprint) = 32))),
    CONSTRAINT items_creation_key_valid CHECK (((creation_key IS NULL) OR (((octet_length(creation_key) >= 1) AND (octet_length(creation_key) <= 128)) AND (creation_key !~ '[^!-~]'::text)))),
    CONSTRAINT items_creation_metadata_all_or_none CHECK ((((created_by_user_id IS NULL) AND (creation_key IS NULL) AND (creation_request_fingerprint IS NULL)) OR ((created_by_user_id IS NOT NULL) AND (creation_key IS NOT NULL) AND (creation_request_fingerprint IS NOT NULL)))),
    CONSTRAINT items_notes_check CHECK (((notes IS NULL) OR ((notes)::text <> ''::text))),
    CONSTRAINT items_recurrence_all_or_none CHECK ((((recurrence_interval_value IS NULL) AND (recurrence_interval_unit IS NULL) AND (recurrence_mode IS NULL)) OR ((recurrence_interval_value IS NOT NULL) AND (recurrence_interval_unit IS NOT NULL) AND (recurrence_mode IS NOT NULL)))),
    CONSTRAINT items_recurrence_interval_unit_check CHECK ((recurrence_interval_unit = ANY (ARRAY['day'::text, 'week'::text, 'month'::text, 'year'::text]))),
    CONSTRAINT items_recurrence_interval_value_check CHECK (((recurrence_interval_value >= 1) AND (recurrence_interval_value <= 999))),
    CONSTRAINT items_recurrence_mode_check CHECK ((recurrence_mode = ANY (ARRAY['fixed'::text, 'after_completion'::text]))),
    CONSTRAINT items_title_check CHECK (((title)::text ~ '\S'::text)),
    CONSTRAINT items_version_check CHECK ((version >= 1)),
    CONSTRAINT items_workflow_state_check CHECK ((workflow_state = ANY (ARRAY['open'::text, 'in_progress'::text, 'waiting'::text, 'paused'::text])))
);


--
-- Name: local_credentials; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.local_credentials (
    user_id uuid NOT NULL,
    password_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    credential_version bigint DEFAULT 1 NOT NULL
);


--
-- Name: member_person_migration_unlinks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.member_person_migration_unlinks (
    subject_id uuid NOT NULL,
    household_id uuid NOT NULL,
    user_id uuid NOT NULL,
    unlinked_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: oidc_flows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oidc_flows (
    state_hash bytea NOT NULL,
    browser_token_hash bytea NOT NULL,
    issuer text NOT NULL COLLATE pg_catalog."C",
    client_id text NOT NULL,
    nonce text NOT NULL,
    pkce_verifier text NOT NULL,
    purpose text NOT NULL,
    user_id uuid,
    session_id uuid,
    created_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    invite_token_hash bytea,
    CONSTRAINT oidc_flows_browser_token_hash_check CHECK ((octet_length(browser_token_hash) = 32)),
    CONSTRAINT oidc_flows_check CHECK (((expires_at > created_at) AND (expires_at <= (created_at + '00:10:00'::interval)))),
    CONSTRAINT oidc_flows_check1 CHECK ((((purpose = 'login'::text) AND (user_id IS NULL) AND (session_id IS NULL)) OR ((purpose = 'link'::text) AND (user_id IS NOT NULL) AND (session_id IS NOT NULL)))),
    CONSTRAINT oidc_flows_invite_login_only CHECK (((invite_token_hash IS NULL) OR (purpose = 'login'::text))),
    CONSTRAINT oidc_flows_invite_token_hash_check CHECK ((octet_length(invite_token_hash) = 32)),
    CONSTRAINT oidc_flows_pkce_verifier_check CHECK (((octet_length(pkce_verifier) = 43) AND (pkce_verifier !~ '[^A-Za-z0-9_-]'::text))),
    CONSTRAINT oidc_flows_purpose_check CHECK ((purpose = ANY (ARRAY['login'::text, 'link'::text]))),
    CONSTRAINT oidc_flows_state_hash_check CHECK ((octet_length(state_hash) = 32))
);


--
-- Name: oidc_identities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oidc_identities (
    issuer text NOT NULL COLLATE pg_catalog."C",
    subject text NOT NULL COLLATE pg_catalog."C",
    user_id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL,
    CONSTRAINT oidc_identities_issuer_check CHECK (((octet_length(issuer) >= 1) AND (octet_length(issuer) <= 2048))),
    CONSTRAINT oidc_identities_subject_check CHECK ((((octet_length(subject) >= 1) AND (octet_length(subject) <= 255)) AND (subject !~ '[^!-~]'::text)))
);


--
-- Name: oidc_pending_logins; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oidc_pending_logins (
    handle_hash bytea NOT NULL,
    issuer text NOT NULL COLLATE pg_catalog."C",
    subject text NOT NULL COLLATE pg_catalog."C",
    email text COLLATE pg_catalog."C",
    email_verified boolean DEFAULT false NOT NULL,
    client_id text NOT NULL,
    invite_token_hash bytea,
    created_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    CONSTRAINT oidc_pending_logins_attempts_check CHECK (((attempts >= 0) AND (attempts <= 5))),
    CONSTRAINT oidc_pending_logins_check CHECK (((expires_at > created_at) AND (expires_at <= (created_at + '00:10:00'::interval)))),
    CONSTRAINT oidc_pending_logins_check1 CHECK (((NOT email_verified) OR (email IS NOT NULL))),
    CONSTRAINT oidc_pending_logins_email_check CHECK (((email IS NULL) OR ((email = btrim(email)) AND (POSITION(('@'::text) IN (email)) > 1) AND (split_part(email, '@'::text, 2) = lower(split_part(email, '@'::text, 2))) AND (octet_length(email) <= 254)))),
    CONSTRAINT oidc_pending_logins_handle_hash_check CHECK ((octet_length(handle_hash) = 32)),
    CONSTRAINT oidc_pending_logins_invite_token_hash_check CHECK ((octet_length(invite_token_hash) = 32)),
    CONSTRAINT oidc_pending_logins_issuer_check CHECK (((octet_length(issuer) >= 1) AND (octet_length(issuer) <= 2048))),
    CONSTRAINT oidc_pending_logins_subject_check CHECK ((((octet_length(subject) >= 1) AND (octet_length(subject) <= 255)) AND (subject !~ '[^!-~]'::text)))
);


--
-- Name: password_reset_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.password_reset_tokens (
    id uuid DEFAULT uuidv7() NOT NULL,
    household_id uuid NOT NULL,
    target_user_id uuid NOT NULL,
    created_by_user_id uuid NOT NULL,
    token_hash bytea NOT NULL,
    created_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    revoked_at timestamp with time zone,
    CONSTRAINT password_reset_tokens_check CHECK (((expires_at > created_at) AND (expires_at <= (created_at + '24:00:00'::interval)))),
    CONSTRAINT password_reset_tokens_check1 CHECK (((used_at IS NULL) OR (revoked_at IS NULL))),
    CONSTRAINT password_reset_tokens_check2 CHECK (((used_at IS NULL) OR (used_at >= created_at))),
    CONSTRAINT password_reset_tokens_check3 CHECK (((revoked_at IS NULL) OR (revoked_at >= created_at))),
    CONSTRAINT password_reset_tokens_check4 CHECK ((target_user_id <> created_by_user_id)),
    CONSTRAINT password_reset_tokens_token_hash_check CHECK ((octet_length(token_hash) = 32))
);


--
-- Name: subjects; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.subjects (
    id uuid DEFAULT uuidv7() NOT NULL,
    household_id uuid NOT NULL,
    type text NOT NULL,
    name character varying(100) NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    version bigint DEFAULT 1 NOT NULL,
    created_by_user_id uuid,
    creation_key text,
    creation_request_fingerprint bytea,
    linked_user_id uuid,
    CONSTRAINT subjects_creation_fingerprint_length CHECK (((creation_request_fingerprint IS NULL) OR (octet_length(creation_request_fingerprint) = 32))),
    CONSTRAINT subjects_creation_key_valid CHECK (((creation_key IS NULL) OR (((octet_length(creation_key) >= 1) AND (octet_length(creation_key) <= 128)) AND (creation_key !~ '[^!-~]'::text)))),
    CONSTRAINT subjects_creation_metadata_all_or_none CHECK ((((created_by_user_id IS NULL) AND (creation_key IS NULL) AND (creation_request_fingerprint IS NULL)) OR ((created_by_user_id IS NOT NULL) AND (creation_key IS NOT NULL) AND (creation_request_fingerprint IS NOT NULL)))),
    CONSTRAINT subjects_linked_user_person_only CHECK (((linked_user_id IS NULL) OR (type = 'person'::text))),
    CONSTRAINT subjects_name_check CHECK (((name)::text ~ '\S'::text)),
    CONSTRAINT subjects_type_check CHECK ((type = ANY (ARRAY['person'::text, 'home'::text, 'vehicle'::text, 'pet'::text, 'custom'::text]))),
    CONSTRAINT subjects_version_check CHECK ((version >= 1))
);


--
-- Name: tendo_schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tendo_schema_migrations (
    version bigint NOT NULL,
    dirty boolean NOT NULL
);


--
-- Name: user_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_accounts (
    id uuid DEFAULT uuidv7() NOT NULL,
    login character varying(64) NOT NULL,
    default_household_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    email text COLLATE pg_catalog."C",
    email_verified_at timestamp with time zone,
    email_source text,
    email_issuer text COLLATE pg_catalog."C",
    CONSTRAINT user_accounts_email_all_or_none CHECK ((((email IS NULL) AND (email_verified_at IS NULL) AND (email_source IS NULL) AND (email_issuer IS NULL)) OR ((email IS NOT NULL) AND (email_verified_at IS NOT NULL) AND (email_source IS NOT NULL) AND (email_issuer IS NOT NULL)))),
    CONSTRAINT user_accounts_email_canonical CHECK (((email IS NULL) OR ((email = btrim(email)) AND (POSITION(('@'::text) IN (email)) > 1) AND (split_part(email, '@'::text, 2) = lower(split_part(email, '@'::text, 2))) AND (octet_length(email) <= 254)))),
    CONSTRAINT user_accounts_email_source_check CHECK ((email_source = ANY (ARRAY['oidc_claim'::text, 'account_confirmed'::text])))
);


--
-- Name: user_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_sessions (
    id uuid DEFAULT uuidv7() NOT NULL,
    user_id uuid NOT NULL,
    token_hash bytea NOT NULL,
    created_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT user_sessions_check CHECK ((expires_at > created_at)),
    CONSTRAINT user_sessions_token_hash_check CHECK ((octet_length(token_hash) = 32))
);


--
-- Data for Name: household_invitations; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.household_invitations VALUES ('01a2a4c1-1607-79f3-aa90-e8567d66b80b', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-member', '\xf6e9915b114866183e3f062e26b15eb0dd1948a668add444335545e9874d87b1', '2026-12-23 21:14:07+00', '2026-12-30 21:14:07+00', '2026-12-23 21:14:07+00', NULL);
INSERT INTO public.household_invitations VALUES ('01a2a4c1-1664-7330-b651-d49fee8cfcd0', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-bob', '\x1e99c51ee959571b7e6420b47db758b63588d39531cf39ff9080be798f924acb', '2026-12-23 21:14:07+00', '2026-12-30 21:14:07+00', '2026-12-23 21:14:07+00', NULL);
INSERT INTO public.household_invitations VALUES ('01a2a4c1-16d9-71bc-87d8-3518b881c5c6', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-coadmin', '\x17d832b3b22fb034b830861c4bf4bcaa73cb54908c3b7dbb934e49ac8955a4a9', '2026-12-23 21:14:07+00', '2026-12-30 21:14:07+00', '2026-12-23 21:14:07+00', NULL);
INSERT INTO public.household_invitations VALUES ('01a2a4c1-186f-7fbf-9924-66fe870b3fe5', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-pending', '\x40173f9f8a83e494a1e5af8f9fd7a42e872d886303fb4c4634e0f88f53a0dc46', '2026-12-23 21:14:07+00', '9999-12-31 23:59:59+00', NULL, NULL);
INSERT INTO public.household_invitations VALUES ('01a2a4c1-1874-76e8-a834-fa390c1004d4', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-revoked', '\x16e21b7f619d95b65fc221cb1165f8884882220e86332bab3ffce2596ca44bf9', '2026-12-23 21:14:07+00', '2026-12-30 21:14:07+00', NULL, '2026-12-23 21:14:07+00');
INSERT INTO public.household_invitations VALUES ('01a2a4c1-187d-7733-9a59-1a973698a1e7', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-expired', '\x633f37746d488884a92ed04374825066b0411ad23d2c17f186ac420cbaec8f90', '2026-12-15 21:14:07+00', '2026-12-22 21:14:16.057865+00', NULL, NULL);


--
-- Data for Name: household_memberships; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.household_memberships VALUES ('01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', '01a2a4c1-1591-7433-a711-0d8c355c8c58', 'admin', 1);
INSERT INTO public.household_memberships VALUES ('01a2a4c1-165e-7004-8890-9225544579e6', '01a2a4c1-1591-7433-a711-0d8c355c8c58', 'member', 1);
INSERT INTO public.household_memberships VALUES ('01a2a4c1-16cc-73ff-97a2-27e33787126e', '01a2a4c1-1591-7433-a711-0d8c355c8c58', 'member', 1);
INSERT INTO public.household_memberships VALUES ('01a2a4c1-1733-743a-bb94-8c8a6a84f62b', '01a2a4c1-1591-7433-a711-0d8c355c8c58', 'admin', 2);


--
-- Data for Name: household_role_changes; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.household_role_changes VALUES ('01a2a4c1-1747-70f2-b1a3-aef4e6d4d868', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-1733-743a-bb94-8c8a6a84f62b', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'member', 'admin', '2026-12-23 21:14:07.558923+00');


--
-- Data for Name: households; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.households VALUES ('01a2a4c1-1591-7433-a711-0d8c355c8c58', 'Novákovi 家族', 'Europe/Prague', '2026-12-23 21:14:07.119711+00', 1);


--
-- Data for Name: installation_state; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.installation_state VALUES (true, false);


--
-- Data for Name: item_completions; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.item_completions VALUES ('01a2a4c1-181f-7ef9-9f5c-cd22d61e139d', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-181a-7c13-8ada-ad124320d82f', '2025-01-31', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', '2025-01-31', 1, 'month', 'fixed', 'open', '2025-02-28', 1, 'fixture-anchor-exact', '\x414c83fa09320829dd6ef82bce737a1043e08ec3b1c6025112a7aa81224a0edb', '2026-12-23 21:14:07.775129+00', NULL, NULL);
INSERT INTO public.item_completions VALUES ('01a2a4c1-182a-7a12-982a-890bf55a3638', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-1825-75e1-88f3-9b94c797e888', '2025-01-31', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', '2025-01-31', 1, 'month', 'fixed', 'open', '2025-02-28', 1, 'fixture-anchor-ambiguous', '\x414c83fa09320829dd6ef82bce737a1043e08ec3b1c6025112a7aa81224a0edb', '2026-12-23 21:14:07.786059+00', NULL, NULL);
INSERT INTO public.item_completions VALUES ('01a2a4c1-183a-7de9-9741-4ffc98195b88', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-1836-74a5-a2a9-ac379c2c0513', '2024-02-29', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', '2024-02-29', 1, 'year', 'fixed', 'open', '2025-02-28', 1, 'fixture-anchor-yearly', '\x7aa58bb2c1dcb360791209747200be6cb52f04630f95b2f2564f56b5e10f44bd', '2026-12-23 21:14:07.802432+00', NULL, NULL);
INSERT INTO public.item_completions VALUES ('01a2a4c1-1844-7361-ab87-514221cabbb6', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-183f-78eb-a494-3bb5e49fcd0c', '2025-01-05', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', '2025-01-01', 1, 'week', 'after_completion', 'open', '2025-01-12', 1, 'fixture-fluid', '\xe7efd299cc20d50f313a7c225015afa705280c14afd4da51dbe6f0d844281ad2', '2026-12-23 21:14:07.811719+00', NULL, NULL);
INSERT INTO public.item_completions VALUES ('01a2a4c1-184e-7109-ac39-e687478ace21', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-1849-715a-ae2f-8dd734bc1cf0', '2025-02-01', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', '2020-03-01', 1, 'year', 'fixed', 'open', '2025-03-01', 1, 'fixture-yearly-one', '\x5227d40d74429776b33fa68144180e6c0aa75f48d0991044ae3a4dc4cd88a392', '2026-12-23 21:14:07.821532+00', NULL, NULL);
INSERT INTO public.item_completions VALUES ('01a2a4c1-1853-729c-80a3-ed302772e145', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-1849-715a-ae2f-8dd734bc1cf0', '2025-02-02', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', '2025-03-01', 1, 'year', 'fixed', 'open', '2026-03-01', 2, 'fixture-yearly-two', '\x03de714f428fa53f9ce6c7c75751312e62bc8f47e863a84b04d62ec14a74445f', '2026-12-23 21:14:07.826707+00', '2026-12-23 21:14:07.832106+00', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb');
INSERT INTO public.item_completions VALUES ('01a2a4c1-1862-73ac-a82f-7cc369b8e6ba', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-185d-7682-98da-87a224577b1a', '2025-02-03', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', NULL, NULL, NULL, NULL, 'open', NULL, 1, 'fixture-done', '\x50d66e310d3fc559fc4bf967eee63ffaa5e105c9ba62914af1e726178211b6d0', '2026-12-23 21:14:07.841941+00', NULL, NULL);


--
-- Data for Name: items; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.items VALUES ('01a2a4c1-180a-72de-8432-a795f3d7d144', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-165e-77e9-9e1f-f8e64a5e1b61', 'Výměna filtru Škoda 100%_', 'Ask Běla: ů, ř, ñ', NULL, 'open', false, '2026-12-23 21:14:07.754091+00', '2026-12-23 21:14:07.754091+00', 1, NULL, NULL, NULL, false, '01a2a4c1-165e-7004-8890-9225544579e6', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-item-unicode', '\xd33b4d45bc7e91cde4f3e3893ea7ab599f9af15273d0138d7d1921e5ece59948', 'vymena filtru skoda 100%_
ask bela: u, r, n');
INSERT INTO public.items VALUES ('01a2a4c1-1811-734d-ba4f-4968e04e6c31', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-165e-77e9-9e1f-f8e64a5e1b61', 'Plain 1000 tasks', NULL, NULL, 'open', false, '2026-12-23 21:14:07.761129+00', '2026-12-23 21:14:07.761129+00', 1, NULL, NULL, NULL, false, NULL, '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-item-decoy', '\x782b51eca7a92cd5f38580ed03eee8181e0f4d92abb30d89105391f0115149c8', 'plain 1000 tasks
');
INSERT INTO public.items VALUES ('01a2a4c1-1816-70f9-acae-6b565f0733d3', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-165e-77e9-9e1f-f8e64a5e1b61', 'Book dental check', 'Ask about winter slot', '2025-03-01', 'open', false, '2026-12-23 21:14:07.765964+00', '2026-12-23 21:14:07.765964+00', 1, NULL, NULL, NULL, false, '01a2a4c1-165e-7004-8890-9225544579e6', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-item-oneoff', '\xec13525067f70b33ebf746e9ce9106ea3f327e0e4ab9e3964305d3e8e1e54e63', 'book dental check
ask about winter slot');
INSERT INTO public.items VALUES ('01a2a4c1-181a-7c13-8ada-ad124320d82f', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-165e-77e9-9e1f-f8e64a5e1b61', 'Anchor exact monthly', NULL, '2025-02-28', 'open', false, '2026-12-23 21:14:07.770681+00', '2026-12-23 21:14:07.775129+00', 2, 1, 'month', 'fixed', false, NULL, '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-item-anchor_exact', '\x3f28e1b430c82eabb2fc0aa25ac1628a9d3f816847ccf959218cae2936fcbc40', 'anchor exact monthly
');
INSERT INTO public.items VALUES ('01a2a4c1-1825-75e1-88f3-9b94c797e888', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-165e-77e9-9e1f-f8e64a5e1b61', 'Anchor ambiguous monthly', 'Edited after completion: receipt chain is discontinuous.', '2025-02-28', 'open', false, '2026-12-23 21:14:07.781255+00', '2026-12-23 21:14:07.793126+00', 3, 1, 'month', 'fixed', false, NULL, '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-item-anchor_ambiguous', '\x8cc843c651c029c54b72bc6ca989d01b44deb6e8c10bb6611f8a16a78770a426', 'anchor ambiguous monthly
edited after completion: receipt chain is discontinuous.');
INSERT INTO public.items VALUES ('01a2a4c1-1836-74a5-a2a9-ac379c2c0513', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-15f7-7300-95e0-8687f3db980e', 'Anchor yearly leap day', NULL, '2025-02-28', 'open', false, '2026-12-23 21:14:07.798185+00', '2026-12-23 21:14:07.802432+00', 2, 1, 'year', 'fixed', false, NULL, '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-item-anchor_yearly', '\x0bbb0c5d90bb5e997a3ff6268f3af9719e2c40acf49bfe5986a5c39a2adb326b', 'anchor yearly leap day
');
INSERT INTO public.items VALUES ('01a2a4c1-183f-78eb-a494-3bb5e49fcd0c', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-165e-77e9-9e1f-f8e64a5e1b61', 'Water the plants', NULL, '2025-01-12', 'open', false, '2026-12-23 21:14:07.807526+00', '2026-12-23 21:14:07.811719+00', 2, 1, 'week', 'after_completion', false, NULL, '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-item-fluid', '\x8e766dd8e5b98f2cf45d62c78051c70bdfbd2ed43add2a78f12ccc153efd44c2', 'water the plants
');
INSERT INTO public.items VALUES ('01a2a4c1-1849-715a-ae2f-8dd734bc1cf0', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-15f7-7300-95e0-8687f3db980e', 'Car inspection', NULL, '2025-03-01', 'open', false, '2026-12-23 21:14:07.817053+00', '2026-12-23 21:14:07.831548+00', 4, 1, 'year', 'fixed', false, NULL, '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-item-yearly', '\x330c7090dd4c2ebe6388858d801dfdf208e75897d1ce20a828d0aa827f9088cd', 'car inspection
');
INSERT INTO public.items VALUES ('01a2a4c1-185d-7682-98da-87a224577b1a', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-15f7-7300-95e0-8687f3db980e', 'Buy winter tyres', NULL, NULL, 'open', false, '2026-12-23 21:14:07.837369+00', '2026-12-23 21:14:07.841941+00', 2, NULL, NULL, NULL, true, NULL, '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-item-done_oneoff', '\xa80acc7b88804c9329adc8d1ad6564091a21d812adb3b7811e51080ef80981fa', 'buy winter tyres
');
INSERT INTO public.items VALUES ('01a2a4c1-1867-705d-9f01-f1099c6334bb', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-165e-77e9-9e1f-f8e64a5e1b61', 'Paint the fence', NULL, '2031-05-01', 'open', true, '2026-12-23 21:14:07.846992+00', '2026-12-23 21:14:07.851293+00', 2, NULL, NULL, NULL, false, NULL, '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-item-archived_item', '\x81957a770f502bf3c86a748bbf524508bd74a8db074396fbcca9ac9db753d396', 'paint the fence
');


--
-- Data for Name: local_credentials; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.local_credentials VALUES ('01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', '$synthetic-fixture$01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', '2026-12-23 21:14:07.119711+00', 1);
INSERT INTO public.local_credentials VALUES ('01a2a4c1-165e-7004-8890-9225544579e6', '$synthetic-fixture$01a2a4c1-165e-7004-8890-9225544579e6', '2026-12-23 21:14:07.325336+00', 1);
INSERT INTO public.local_credentials VALUES ('01a2a4c1-16cc-73ff-97a2-27e33787126e', '$synthetic-fixture$01a2a4c1-16cc-73ff-97a2-27e33787126e', '2026-12-23 21:14:07.435852+00', 1);
INSERT INTO public.local_credentials VALUES ('01a2a4c1-1733-743a-bb94-8c8a6a84f62b', '$synthetic-fixture$01a2a4c1-1733-743a-bb94-8c8a6a84f62b', '2026-12-23 21:14:07.538786+00', 1);


--
-- Data for Name: member_person_migration_unlinks; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: oidc_flows; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: oidc_identities; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.oidc_identities VALUES ('http://oidc.test:8089', 'owner-subject', '01a2a4c1-165e-7004-8890-9225544579e6', '2026-12-23 21:14:07+00');


--
-- Data for Name: oidc_pending_logins; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: password_reset_tokens; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.password_reset_tokens VALUES ('01a2a4c1-174d-776d-8cc3-f57b874c4e83', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '01a2a4c1-16cc-73ff-97a2-27e33787126e', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', '\x40c1b208f077e6981417fe9974b88d4aaf0472ca63ed92ec38c9f803adce9e08', '2026-12-23 21:14:07+00', '2026-12-24 21:14:07+00', NULL, NULL);


--
-- Data for Name: subjects; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.subjects VALUES ('01a2a4c1-1592-70dd-9c09-69100172d5ab', '01a2a4c1-1591-7433-a711-0d8c355c8c58', 'person', 'owner_fixture', false, '2026-12-23 21:14:07.119711+00', '2026-12-23 21:14:07.119711+00', 1, NULL, NULL, NULL, '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb');
INSERT INTO public.subjects VALUES ('01a2a4c1-15f2-7b6c-afa0-58b8395a5d3e', '01a2a4c1-1591-7433-a711-0d8c355c8c58', 'person', 'Výměna filtru Škoda', false, '2026-12-23 21:14:07.218683+00', '2026-12-23 21:14:07.218683+00', 1, '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-person', '\x2b0995cde2920560312cd3dedce0939d130ab6795f94fac7389fbe3d5d11f074', NULL);
INSERT INTO public.subjects VALUES ('01a2a4c1-15f7-7300-95e0-8687f3db980e', '01a2a4c1-1591-7433-a711-0d8c355c8c58', 'vehicle', 'Octavia', false, '2026-12-23 21:14:07.223155+00', '2026-12-23 21:14:07.223155+00', 1, '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-car', '\x4089e028f067d52964e2af3bb3867060f47a60ea942831ba93ea9c963379cc62', NULL);
INSERT INTO public.subjects VALUES ('01a2a4c1-15fb-734f-93f9-c3abae953f86', '01a2a4c1-1591-7433-a711-0d8c355c8c58', 'home', 'Archived subject', true, '2026-12-23 21:14:07.227144+00', '2026-12-23 21:14:07.231763+00', 2, '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'fixture-archived-subject', '\x4d4beb9a37e60a2595b7bc4bf1a42723fc02fb6573bdac5663f88651598aee4b', NULL);
INSERT INTO public.subjects VALUES ('01a2a4c1-165e-77e9-9e1f-f8e64a5e1b61', '01a2a4c1-1591-7433-a711-0d8c355c8c58', 'person', 'member_fixture', false, '2026-12-23 21:14:07.325336+00', '2026-12-23 21:14:07.325336+00', 1, NULL, NULL, NULL, '01a2a4c1-165e-7004-8890-9225544579e6');
INSERT INTO public.subjects VALUES ('01a2a4c1-16cc-7a09-b35e-6de2b6b78f3b', '01a2a4c1-1591-7433-a711-0d8c355c8c58', 'person', 'bob_fixture', false, '2026-12-23 21:14:07.435852+00', '2026-12-23 21:14:07.435852+00', 1, NULL, NULL, NULL, '01a2a4c1-16cc-73ff-97a2-27e33787126e');
INSERT INTO public.subjects VALUES ('01a2a4c1-1733-7ae1-90a2-e691fbff5f86', '01a2a4c1-1591-7433-a711-0d8c355c8c58', 'person', 'coadmin_fixture', false, '2026-12-23 21:14:07.538786+00', '2026-12-23 21:14:07.538786+00', 1, NULL, NULL, NULL, '01a2a4c1-1733-743a-bb94-8c8a6a84f62b');


--
-- Data for Name: tendo_schema_migrations; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.tendo_schema_migrations VALUES (1, false);
INSERT INTO public.tendo_schema_migrations VALUES (2, false);
INSERT INTO public.tendo_schema_migrations VALUES (3, false);
INSERT INTO public.tendo_schema_migrations VALUES (4, false);
INSERT INTO public.tendo_schema_migrations VALUES (5, false);
INSERT INTO public.tendo_schema_migrations VALUES (6, false);
INSERT INTO public.tendo_schema_migrations VALUES (7, false);
INSERT INTO public.tendo_schema_migrations VALUES (8, false);
INSERT INTO public.tendo_schema_migrations VALUES (9, false);
INSERT INTO public.tendo_schema_migrations VALUES (10, false);
INSERT INTO public.tendo_schema_migrations VALUES (11, false);
INSERT INTO public.tendo_schema_migrations VALUES (12, false);
INSERT INTO public.tendo_schema_migrations VALUES (13, false);
INSERT INTO public.tendo_schema_migrations VALUES (14, false);
INSERT INTO public.tendo_schema_migrations VALUES (15, false);
INSERT INTO public.tendo_schema_migrations VALUES (16, false);
INSERT INTO public.tendo_schema_migrations VALUES (17, false);
INSERT INTO public.tendo_schema_migrations VALUES (18, false);
INSERT INTO public.tendo_schema_migrations VALUES (19, false);
INSERT INTO public.tendo_schema_migrations VALUES (20, false);


--
-- Data for Name: user_accounts; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.user_accounts VALUES ('01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', 'owner_fixture', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '2026-12-23 21:14:07.119711+00', NULL, NULL, NULL, NULL);
INSERT INTO public.user_accounts VALUES ('01a2a4c1-165e-7004-8890-9225544579e6', 'member_fixture', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '2026-12-23 21:14:07.325336+00', NULL, NULL, NULL, NULL);
INSERT INTO public.user_accounts VALUES ('01a2a4c1-16cc-73ff-97a2-27e33787126e', 'bob_fixture', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '2026-12-23 21:14:07.435852+00', NULL, NULL, NULL, NULL);
INSERT INTO public.user_accounts VALUES ('01a2a4c1-1733-743a-bb94-8c8a6a84f62b', 'coadmin_fixture', '01a2a4c1-1591-7433-a711-0d8c355c8c58', '2026-12-23 21:14:07.538786+00', NULL, NULL, NULL, NULL);


--
-- Data for Name: user_sessions; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.user_sessions VALUES ('01a2a4c1-15ed-7824-a662-45e1047fa393', '01a2a4c1-1590-76a2-99d6-22cb43fbb5eb', '\x2c9a124621b6c6f63862d5d9aa0df79d9188c828f948bf5b227d55c7cb890d96', '2026-12-23 21:14:07+00', '2027-01-22 21:14:07+00');
INSERT INTO public.user_sessions VALUES ('01a2a4c1-1804-7af2-af2c-14ce7eae2665', '01a2a4c1-165e-7004-8890-9225544579e6', '\xdb5669ace833cb4520009064c8b4c8d3b683a4fbf743b9f34e5019d6f37f8415', '2026-12-23 21:14:07+00', '2027-01-22 21:14:07+00');


--
-- Name: household_invitations household_invitations_household_id_created_by_user_id_creat_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_invitations
    ADD CONSTRAINT household_invitations_household_id_created_by_user_id_creat_key UNIQUE (household_id, created_by_user_id, creation_key);


--
-- Name: household_invitations household_invitations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_invitations
    ADD CONSTRAINT household_invitations_pkey PRIMARY KEY (id);


--
-- Name: household_invitations household_invitations_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_invitations
    ADD CONSTRAINT household_invitations_token_hash_key UNIQUE (token_hash);


--
-- Name: household_memberships household_memberships_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_memberships
    ADD CONSTRAINT household_memberships_pkey PRIMARY KEY (user_id, household_id);


--
-- Name: household_role_changes household_role_changes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_role_changes
    ADD CONSTRAINT household_role_changes_pkey PRIMARY KEY (id);


--
-- Name: households households_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.households
    ADD CONSTRAINT households_pkey PRIMARY KEY (id);


--
-- Name: installation_state installation_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.installation_state
    ADD CONSTRAINT installation_state_pkey PRIMARY KEY (singleton);


--
-- Name: item_completions item_completions_item_id_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_completions
    ADD CONSTRAINT item_completions_item_id_idempotency_key_key UNIQUE (item_id, idempotency_key);


--
-- Name: item_completions item_completions_item_id_item_version_before_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_completions
    ADD CONSTRAINT item_completions_item_id_item_version_before_key UNIQUE (item_id, item_version_before);


--
-- Name: item_completions item_completions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_completions
    ADD CONSTRAINT item_completions_pkey PRIMARY KEY (id);


--
-- Name: items items_household_creator_creation_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.items
    ADD CONSTRAINT items_household_creator_creation_key_unique UNIQUE (household_id, created_by_user_id, creation_key);


--
-- Name: items items_household_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.items
    ADD CONSTRAINT items_household_id_id_key UNIQUE (household_id, id);


--
-- Name: items items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.items
    ADD CONSTRAINT items_pkey PRIMARY KEY (id);


--
-- Name: local_credentials local_credentials_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.local_credentials
    ADD CONSTRAINT local_credentials_pkey PRIMARY KEY (user_id);


--
-- Name: member_person_migration_unlinks member_person_migration_unlinks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_person_migration_unlinks
    ADD CONSTRAINT member_person_migration_unlinks_pkey PRIMARY KEY (subject_id);


--
-- Name: oidc_flows oidc_flows_browser_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oidc_flows
    ADD CONSTRAINT oidc_flows_browser_token_hash_key UNIQUE (browser_token_hash);


--
-- Name: oidc_flows oidc_flows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oidc_flows
    ADD CONSTRAINT oidc_flows_pkey PRIMARY KEY (state_hash);


--
-- Name: oidc_identities oidc_identities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oidc_identities
    ADD CONSTRAINT oidc_identities_pkey PRIMARY KEY (issuer, subject);


--
-- Name: oidc_identities oidc_identities_user_id_issuer_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oidc_identities
    ADD CONSTRAINT oidc_identities_user_id_issuer_key UNIQUE (user_id, issuer);


--
-- Name: oidc_pending_logins oidc_pending_logins_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oidc_pending_logins
    ADD CONSTRAINT oidc_pending_logins_pkey PRIMARY KEY (handle_hash);


--
-- Name: password_reset_tokens password_reset_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_pkey PRIMARY KEY (id);


--
-- Name: password_reset_tokens password_reset_tokens_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_token_hash_key UNIQUE (token_hash);


--
-- Name: subjects subjects_household_creator_creation_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subjects
    ADD CONSTRAINT subjects_household_creator_creation_key_unique UNIQUE (household_id, created_by_user_id, creation_key);


--
-- Name: subjects subjects_household_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subjects
    ADD CONSTRAINT subjects_household_id_id_key UNIQUE (household_id, id);


--
-- Name: subjects subjects_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subjects
    ADD CONSTRAINT subjects_pkey PRIMARY KEY (id);


--
-- Name: tendo_schema_migrations tendo_schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tendo_schema_migrations
    ADD CONSTRAINT tendo_schema_migrations_pkey PRIMARY KEY (version);


--
-- Name: user_accounts user_accounts_login_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_accounts
    ADD CONSTRAINT user_accounts_login_key UNIQUE (login);


--
-- Name: user_accounts user_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_accounts
    ADD CONSTRAINT user_accounts_pkey PRIMARY KEY (id);


--
-- Name: user_sessions user_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_sessions
    ADD CONSTRAINT user_sessions_pkey PRIMARY KEY (id);


--
-- Name: user_sessions user_sessions_token_hash_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_sessions
    ADD CONSTRAINT user_sessions_token_hash_key UNIQUE (token_hash);


--
-- Name: household_invitations_household_id_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX household_invitations_household_id_id_idx ON public.household_invitations USING btree (household_id, id);


--
-- Name: household_role_changes_household_changed_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX household_role_changes_household_changed_at_idx ON public.household_role_changes USING btree (household_id, changed_at);


--
-- Name: item_completions_household_item_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX item_completions_household_item_id_idx ON public.item_completions USING btree (household_id, item_id, id);


--
-- Name: items_household_archived_done_attention_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX items_household_archived_done_attention_id_idx ON public.items USING btree (household_id, archived, done, attention_on NULLS FIRST, id);


--
-- Name: items_household_archived_done_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX items_household_archived_done_id_idx ON public.items USING btree (household_id, archived, done, id);


--
-- Name: items_responsible_membership_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX items_responsible_membership_idx ON public.items USING btree (responsible_user_id, household_id) WHERE (responsible_user_id IS NOT NULL);


--
-- Name: items_search_text_trgm_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX items_search_text_trgm_idx ON public.items USING gin (search_text public.gin_trgm_ops);


--
-- Name: oidc_flows_expires_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oidc_flows_expires_at_idx ON public.oidc_flows USING btree (expires_at);


--
-- Name: oidc_pending_logins_expires_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oidc_pending_logins_expires_at_idx ON public.oidc_pending_logins USING btree (expires_at);


--
-- Name: password_reset_tokens_household_target_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX password_reset_tokens_household_target_idx ON public.password_reset_tokens USING btree (household_id, target_user_id);


--
-- Name: password_reset_tokens_outstanding_target_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX password_reset_tokens_outstanding_target_idx ON public.password_reset_tokens USING btree (target_user_id) WHERE ((used_at IS NULL) AND (revoked_at IS NULL));


--
-- Name: subjects_household_archived_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX subjects_household_archived_id_idx ON public.subjects USING btree (household_id, archived, id);


--
-- Name: subjects_member_person_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX subjects_member_person_unique ON public.subjects USING btree (linked_user_id, household_id) WHERE (linked_user_id IS NOT NULL);


--
-- Name: user_accounts_email_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX user_accounts_email_unique ON public.user_accounts USING btree (email) WHERE (email IS NOT NULL);


--
-- Name: user_sessions_expires_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_sessions_expires_at_idx ON public.user_sessions USING btree (expires_at);


--
-- Name: user_sessions_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_sessions_user_id_idx ON public.user_sessions USING btree (user_id);


--
-- Name: items items_search_text; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER items_search_text BEFORE INSERT OR UPDATE OF title, notes, search_text ON public.items FOR EACH ROW EXECUTE FUNCTION public.tendo_items_search_text();


--
-- Name: household_invitations household_invitations_created_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_invitations
    ADD CONSTRAINT household_invitations_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.user_accounts(id);


--
-- Name: household_invitations household_invitations_household_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_invitations
    ADD CONSTRAINT household_invitations_household_id_fkey FOREIGN KEY (household_id) REFERENCES public.households(id) ON DELETE CASCADE;


--
-- Name: household_memberships household_memberships_household_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_memberships
    ADD CONSTRAINT household_memberships_household_id_fkey FOREIGN KEY (household_id) REFERENCES public.households(id) ON DELETE CASCADE;


--
-- Name: household_memberships household_memberships_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_memberships
    ADD CONSTRAINT household_memberships_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.user_accounts(id) ON DELETE CASCADE;


--
-- Name: household_role_changes household_role_changes_actor_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_role_changes
    ADD CONSTRAINT household_role_changes_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES public.user_accounts(id);


--
-- Name: household_role_changes household_role_changes_household_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_role_changes
    ADD CONSTRAINT household_role_changes_household_id_fkey FOREIGN KEY (household_id) REFERENCES public.households(id) ON DELETE CASCADE;


--
-- Name: household_role_changes household_role_changes_target_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.household_role_changes
    ADD CONSTRAINT household_role_changes_target_user_id_fkey FOREIGN KEY (target_user_id) REFERENCES public.user_accounts(id);


--
-- Name: item_completions item_completions_completed_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_completions
    ADD CONSTRAINT item_completions_completed_by_user_id_fkey FOREIGN KEY (completed_by_user_id) REFERENCES public.user_accounts(id);


--
-- Name: item_completions item_completions_household_id_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_completions
    ADD CONSTRAINT item_completions_household_id_item_id_fkey FOREIGN KEY (household_id, item_id) REFERENCES public.items(household_id, id) ON DELETE CASCADE;


--
-- Name: item_completions item_completions_undone_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.item_completions
    ADD CONSTRAINT item_completions_undone_by_user_id_fkey FOREIGN KEY (undone_by_user_id) REFERENCES public.user_accounts(id);


--
-- Name: items items_created_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.items
    ADD CONSTRAINT items_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.user_accounts(id);


--
-- Name: items items_household_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.items
    ADD CONSTRAINT items_household_id_fkey FOREIGN KEY (household_id) REFERENCES public.households(id) ON DELETE CASCADE;


--
-- Name: items items_household_id_subject_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.items
    ADD CONSTRAINT items_household_id_subject_id_fkey FOREIGN KEY (household_id, subject_id) REFERENCES public.subjects(household_id, id);


--
-- Name: items items_responsible_membership_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.items
    ADD CONSTRAINT items_responsible_membership_fk FOREIGN KEY (responsible_user_id, household_id) REFERENCES public.household_memberships(user_id, household_id);


--
-- Name: local_credentials local_credentials_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.local_credentials
    ADD CONSTRAINT local_credentials_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.user_accounts(id) ON DELETE CASCADE;


--
-- Name: member_person_migration_unlinks member_person_migration_unlinks_subject_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_person_migration_unlinks
    ADD CONSTRAINT member_person_migration_unlinks_subject_id_fkey FOREIGN KEY (subject_id) REFERENCES public.subjects(id) ON DELETE CASCADE;


--
-- Name: oidc_flows oidc_flows_session_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oidc_flows
    ADD CONSTRAINT oidc_flows_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.user_sessions(id) ON DELETE CASCADE;


--
-- Name: oidc_flows oidc_flows_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oidc_flows
    ADD CONSTRAINT oidc_flows_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.user_accounts(id) ON DELETE CASCADE;


--
-- Name: oidc_identities oidc_identities_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oidc_identities
    ADD CONSTRAINT oidc_identities_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.user_accounts(id) ON DELETE CASCADE;


--
-- Name: password_reset_tokens password_reset_tokens_created_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.user_accounts(id);


--
-- Name: password_reset_tokens password_reset_tokens_household_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_household_id_fkey FOREIGN KEY (household_id) REFERENCES public.households(id) ON DELETE CASCADE;


--
-- Name: password_reset_tokens password_reset_tokens_target_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_target_user_id_fkey FOREIGN KEY (target_user_id) REFERENCES public.user_accounts(id) ON DELETE CASCADE;


--
-- Name: subjects subjects_created_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subjects
    ADD CONSTRAINT subjects_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES public.user_accounts(id);


--
-- Name: subjects subjects_household_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subjects
    ADD CONSTRAINT subjects_household_id_fkey FOREIGN KEY (household_id) REFERENCES public.households(id) ON DELETE CASCADE;


--
-- Name: subjects subjects_linked_membership_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.subjects
    ADD CONSTRAINT subjects_linked_membership_fk FOREIGN KEY (linked_user_id, household_id) REFERENCES public.household_memberships(user_id, household_id);


--
-- Name: user_accounts user_default_membership_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_accounts
    ADD CONSTRAINT user_default_membership_fk FOREIGN KEY (id, default_household_id) REFERENCES public.household_memberships(user_id, household_id) DEFERRABLE INITIALLY DEFERRED;


--
-- Name: user_sessions user_sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_sessions
    ADD CONSTRAINT user_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.user_accounts(id) ON DELETE CASCADE;


--
-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: -
--

GRANT USAGE ON SCHEMA public TO tendo;


--
-- Name: FUNCTION tendo_item_search_normalize(value text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.tendo_item_search_normalize(value text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.tendo_item_search_normalize(value text) TO tendo;


--
-- Name: FUNCTION tendo_item_search_pattern(value text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.tendo_item_search_pattern(value text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.tendo_item_search_pattern(value text) TO tendo;


--
-- Name: FUNCTION tendo_items_search_text(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.tendo_items_search_text() FROM PUBLIC;


--
-- Name: TABLE household_invitations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.household_invitations TO tendo;


--
-- Name: COLUMN household_invitations.accepted_at; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(accepted_at) ON TABLE public.household_invitations TO tendo;


--
-- Name: COLUMN household_invitations.revoked_at; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(revoked_at) ON TABLE public.household_invitations TO tendo;


--
-- Name: TABLE household_memberships; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.household_memberships TO tendo;


--
-- Name: TABLE household_role_changes; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.household_role_changes TO tendo;


--
-- Name: TABLE households; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.households TO tendo;


--
-- Name: TABLE installation_state; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.installation_state TO tendo;


--
-- Name: COLUMN installation_state.setup_required; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(setup_required) ON TABLE public.installation_state TO tendo;


--
-- Name: TABLE item_completions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.item_completions TO tendo;


--
-- Name: COLUMN item_completions.undone_at; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(undone_at) ON TABLE public.item_completions TO tendo;


--
-- Name: COLUMN item_completions.undone_by_user_id; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(undone_by_user_id) ON TABLE public.item_completions TO tendo;


--
-- Name: TABLE items; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.items TO tendo;


--
-- Name: COLUMN items.subject_id; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(subject_id) ON TABLE public.items TO tendo;


--
-- Name: COLUMN items.title; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(title) ON TABLE public.items TO tendo;


--
-- Name: COLUMN items.notes; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(notes) ON TABLE public.items TO tendo;


--
-- Name: COLUMN items.attention_on; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(attention_on) ON TABLE public.items TO tendo;


--
-- Name: COLUMN items.workflow_state; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(workflow_state) ON TABLE public.items TO tendo;


--
-- Name: COLUMN items.archived; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(archived) ON TABLE public.items TO tendo;


--
-- Name: COLUMN items.updated_at; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(updated_at) ON TABLE public.items TO tendo;


--
-- Name: COLUMN items.version; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(version) ON TABLE public.items TO tendo;


--
-- Name: COLUMN items.recurrence_interval_value; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(recurrence_interval_value) ON TABLE public.items TO tendo;


--
-- Name: COLUMN items.recurrence_interval_unit; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(recurrence_interval_unit) ON TABLE public.items TO tendo;


--
-- Name: COLUMN items.recurrence_mode; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(recurrence_mode) ON TABLE public.items TO tendo;


--
-- Name: COLUMN items.done; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(done) ON TABLE public.items TO tendo;


--
-- Name: COLUMN items.responsible_user_id; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(responsible_user_id) ON TABLE public.items TO tendo;


--
-- Name: TABLE local_credentials; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.local_credentials TO tendo;


--
-- Name: TABLE oidc_flows; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE ON TABLE public.oidc_flows TO tendo;


--
-- Name: TABLE oidc_identities; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.oidc_identities TO tendo;


--
-- Name: TABLE oidc_pending_logins; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE ON TABLE public.oidc_pending_logins TO tendo;


--
-- Name: COLUMN oidc_pending_logins.attempts; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(attempts) ON TABLE public.oidc_pending_logins TO tendo;


--
-- Name: TABLE password_reset_tokens; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.password_reset_tokens TO tendo;


--
-- Name: COLUMN password_reset_tokens.used_at; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(used_at) ON TABLE public.password_reset_tokens TO tendo;


--
-- Name: COLUMN password_reset_tokens.revoked_at; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(revoked_at) ON TABLE public.password_reset_tokens TO tendo;


--
-- Name: TABLE subjects; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT ON TABLE public.subjects TO tendo;


--
-- Name: COLUMN subjects.type; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(type) ON TABLE public.subjects TO tendo;


--
-- Name: COLUMN subjects.name; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(name) ON TABLE public.subjects TO tendo;


--
-- Name: COLUMN subjects.archived; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(archived) ON TABLE public.subjects TO tendo;


--
-- Name: COLUMN subjects.updated_at; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(updated_at) ON TABLE public.subjects TO tendo;


--
-- Name: COLUMN subjects.version; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(version) ON TABLE public.subjects TO tendo;


--
-- Name: COLUMN subjects.linked_user_id; Type: ACL; Schema: public; Owner: -
--

GRANT UPDATE(linked_user_id) ON TABLE public.subjects TO tendo;


--
-- Name: TABLE tendo_schema_migrations; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.tendo_schema_migrations TO tendo;


--
-- Name: TABLE user_accounts; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.user_accounts TO tendo;


--
-- Name: TABLE user_sessions; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE ON TABLE public.user_sessions TO tendo;


--
-- PostgreSQL database dump complete
--
