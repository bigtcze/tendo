-- Historical schema fixture for the migration tests in package database (upgrade_fixture_test.go).
-- Source release: Tendo v1.0.0 (published GitHub release, image ghcr.io/bigtcze/tendo:v1.0.0).
-- Ledger: tendo_schema_migrations holds versions 1-14, all clean.
-- Compose: the v1.0.0 release compose.yaml, with PostgreSQL postgres:18.6-bookworm, run as a uniquely
--   named disposable Compose project on loopback. Data came from its public API (setup, invitations and
--   acceptance, a person-to-member link, items, completions and an undo, OIDC link through the
--   test-only provider overlay). The project and its volume were removed afterwards.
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
    CONSTRAINT household_memberships_role_check CHECK ((role = ANY (ARRAY['owner'::text, 'member'::text])))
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
    created_at timestamp with time zone DEFAULT now() NOT NULL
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
    CONSTRAINT oidc_flows_browser_token_hash_check CHECK ((octet_length(browser_token_hash) = 32)),
    CONSTRAINT oidc_flows_check CHECK (((expires_at > created_at) AND (expires_at <= (created_at + '00:10:00'::interval)))),
    CONSTRAINT oidc_flows_check1 CHECK ((((purpose = 'login'::text) AND (user_id IS NULL) AND (session_id IS NULL)) OR ((purpose = 'link'::text) AND (user_id IS NOT NULL) AND (session_id IS NOT NULL)))),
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
    created_at timestamp with time zone DEFAULT now() NOT NULL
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

INSERT INTO public.household_invitations VALUES ('01a2a4be-4297-7131-acf4-9a43dfa5d708', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-member', '\xb858940c5db42694152458769015c85cb16432a6907a601b5a2531d1325ce890', '2026-12-23 21:11:02+00', '2026-12-30 21:11:02+00', '2026-12-23 21:11:02+00', NULL);
INSERT INTO public.household_invitations VALUES ('01a2a4be-42fc-7bea-8d03-a1029a53ab29', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-bob', '\x7fa98f2ee8128dde30cad3e23c4e5934fd1af09dc81e07d6ea994858be7d0bd9', '2026-12-23 21:11:02+00', '2026-12-30 21:11:02+00', '2026-12-23 21:11:02+00', NULL);
INSERT INTO public.household_invitations VALUES ('01a2a4be-44a5-7cb1-a5d5-a710a924d2e1', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-pending', '\xfbc021abf2f4467cf1a64442ad633e5cf29fa71db764bb6abac32f29874c4db2', '2026-12-23 21:11:02+00', '9999-12-31 23:59:59+00', NULL, NULL);
INSERT INTO public.household_invitations VALUES ('01a2a4be-44ab-72d8-b5b2-434b8e82004c', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-revoked', '\x1611579356789569e946648c23c06d7d40e828bb4d2a0c2650909ddb51ceb1b8', '2026-12-23 21:11:02+00', '2026-12-30 21:11:02+00', NULL, '2026-12-23 21:11:02+00');
INSERT INTO public.household_invitations VALUES ('01a2a4be-44b6-7231-98e4-9fac2a3551a9', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-expired', '\xa5298dab6a19036a99db07a478410be5ea5e8285a185553c6518d6fce38621cd', '2026-12-15 21:11:02+00', '2026-12-22 21:11:31.988697+00', NULL, NULL);


--
-- Data for Name: household_memberships; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.household_memberships VALUES ('01a2a4be-4214-7bb3-b669-22c2c90545ae', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', 'owner');
INSERT INTO public.household_memberships VALUES ('01a2a4be-42f6-78f7-82fa-e70f230c3d0d', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', 'member');
INSERT INTO public.household_memberships VALUES ('01a2a4be-4354-786b-8c02-3b934b467164', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', 'member');


--
-- Data for Name: households; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.households VALUES ('01a2a4be-4215-7b5b-aba9-6e5793cac8a2', 'Novákovi 家族', 'Europe/Prague', '2026-12-23 21:11:01.90781+00', 1);


--
-- Data for Name: installation_state; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.installation_state VALUES (true, false);


--
-- Data for Name: item_completions; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.item_completions VALUES ('01a2a4be-4442-7e65-bb1b-80bf694bf2b7', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-443d-79a4-b8de-cb97781a4aa5', '2025-01-31', '01a2a4be-4214-7bb3-b669-22c2c90545ae', '2025-01-31', 1, 'month', 'fixed', 'open', '2025-02-28', 1, 'fixture-anchor-exact', '\x8d77da7e935f506bb41fc2da981d889f0b40cf2a77d13c14e0504fc938e81ab2', '2026-12-23 21:11:02.466036+00', NULL, NULL);
INSERT INTO public.item_completions VALUES ('01a2a4be-444e-7da3-b0b4-7b6ff9ee4ccb', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4449-73eb-bf3c-5c7deab2b2f2', '2025-01-31', '01a2a4be-4214-7bb3-b669-22c2c90545ae', '2025-01-31', 1, 'month', 'fixed', 'open', '2025-02-28', 1, 'fixture-anchor-ambiguous', '\x8d77da7e935f506bb41fc2da981d889f0b40cf2a77d13c14e0504fc938e81ab2', '2026-12-23 21:11:02.478378+00', NULL, NULL);
INSERT INTO public.item_completions VALUES ('01a2a4be-4460-7530-8f96-3e6e72d2795f', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-445a-7fa1-87d1-e60372a66ec8', '2024-02-29', '01a2a4be-4214-7bb3-b669-22c2c90545ae', '2024-02-29', 1, 'year', 'fixed', 'open', '2025-02-28', 1, 'fixture-anchor-yearly', '\x9f60889d9db6ffaf3f30d7b45666ac08c0226500176528f1a3f5484a3cefbfbb', '2026-12-23 21:11:02.495789+00', NULL, NULL);
INSERT INTO public.item_completions VALUES ('01a2a4be-446c-7e8d-a138-3c69558a6dd2', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4467-78b6-b500-2cd04cc565fa', '2025-01-05', '01a2a4be-4214-7bb3-b669-22c2c90545ae', '2025-01-01', 1, 'week', 'after_completion', 'open', '2025-01-12', 1, 'fixture-fluid', '\xca36fdeba88dc983908d8f2a27ceb4eba3f7d7464b1a2d89210fa40e94ca0e4d', '2026-12-23 21:11:02.508472+00', NULL, NULL);
INSERT INTO public.item_completions VALUES ('01a2a4be-4477-7340-9005-5eed08e61829', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4472-71bf-97e5-62119b8e7eb3', '2025-02-01', '01a2a4be-4214-7bb3-b669-22c2c90545ae', '2020-03-01', 1, 'year', 'fixed', 'open', '2025-03-01', 1, 'fixture-yearly-one', '\xad07ed6692ae2d4f5544340a32751e3077d0e96a0ef16cf73fa149979362b50b', '2026-12-23 21:11:02.518797+00', NULL, NULL);
INSERT INTO public.item_completions VALUES ('01a2a4be-447c-7370-81fb-1e0e03b8f3ac', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4472-71bf-97e5-62119b8e7eb3', '2025-02-02', '01a2a4be-4214-7bb3-b669-22c2c90545ae', '2025-03-01', 1, 'year', 'fixed', 'open', '2026-03-01', 2, 'fixture-yearly-two', '\xa7bec2186562e17b0a0551fbcf1d6cba26852c04ca62c8f1bf7add8f7d5a5018', '2026-12-23 21:11:02.523874+00', '2026-12-23 21:11:02.529738+00', '01a2a4be-4214-7bb3-b669-22c2c90545ae');
INSERT INTO public.item_completions VALUES ('01a2a4be-4496-7ca3-ac45-32a259936b9f', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4491-74b7-bdfc-d398354374ab', '2025-02-03', '01a2a4be-4214-7bb3-b669-22c2c90545ae', NULL, NULL, NULL, NULL, 'open', NULL, 1, 'fixture-done', '\x1902e91f462602ff987271a19c0d609ccf600eeda24eda8fcd5826803fd845c4', '2026-12-23 21:11:02.55053+00', NULL, NULL);


--
-- Data for Name: items; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.items VALUES ('01a2a4be-442d-769e-9a37-3de50fc5cff1', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4277-7274-8272-d91831c1f358', 'Výměna filtru Škoda 100%_', 'Ask Běla: ů, ř, ñ', NULL, 'open', false, '2026-12-23 21:11:02.445279+00', '2026-12-23 21:11:02.445279+00', 1, NULL, NULL, NULL, false, '01a2a4be-42f6-78f7-82fa-e70f230c3d0d', '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-item-unicode', '\x2273f2d71f8249f2a0f7374b21ef6cfbb30b2501a9130ad232bbe9993f11767f');
INSERT INTO public.items VALUES ('01a2a4be-4433-73be-b40b-328d3e8f00b6', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4277-7274-8272-d91831c1f358', 'Plain 1000 tasks', NULL, NULL, 'open', false, '2026-12-23 21:11:02.451131+00', '2026-12-23 21:11:02.451131+00', 1, NULL, NULL, NULL, false, NULL, '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-item-decoy', '\x9e039d5813312f20251aee600ce1c1b8664b90fb7bed2f8ee3cf327cc3c1e835');
INSERT INTO public.items VALUES ('01a2a4be-4438-7bb3-82d2-90916bb76b73', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4277-7274-8272-d91831c1f358', 'Book dental check', 'Ask about winter slot', '2025-03-01', 'open', false, '2026-12-23 21:11:02.456661+00', '2026-12-23 21:11:02.456661+00', 1, NULL, NULL, NULL, false, '01a2a4be-42f6-78f7-82fa-e70f230c3d0d', '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-item-oneoff', '\x22c5d91de35f0b3497f5e931a971ace80213a42829f6bebf91c976d9d1725521');
INSERT INTO public.items VALUES ('01a2a4be-443d-79a4-b8de-cb97781a4aa5', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4277-7274-8272-d91831c1f358', 'Anchor exact monthly', NULL, '2025-02-28', 'open', false, '2026-12-23 21:11:02.461508+00', '2026-12-23 21:11:02.466036+00', 2, 1, 'month', 'fixed', false, NULL, '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-item-anchor_exact', '\x75477b74c440d4b13cf8ea48ef3ab0be9a192887b26dfeffe6a725a4895a6e9c');
INSERT INTO public.items VALUES ('01a2a4be-4449-73eb-bf3c-5c7deab2b2f2', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4277-7274-8272-d91831c1f358', 'Anchor ambiguous monthly', 'Edited after completion: receipt chain is discontinuous.', '2025-02-28', 'open', false, '2026-12-23 21:11:02.473139+00', '2026-12-23 21:11:02.485304+00', 3, 1, 'month', 'fixed', false, NULL, '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-item-anchor_ambiguous', '\x6484a28eb1744827781599096e2f3e3a70ac85e04792af0d6cc03b2da55a6dc4');
INSERT INTO public.items VALUES ('01a2a4be-445a-7fa1-87d1-e60372a66ec8', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4281-7350-b91f-db8f330caf8a', 'Anchor yearly leap day', NULL, '2025-02-28', 'open', false, '2026-12-23 21:11:02.490873+00', '2026-12-23 21:11:02.495789+00', 2, 1, 'year', 'fixed', false, NULL, '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-item-anchor_yearly', '\x99ac0e3dce64650ed6da9f6e64cacf41072108d87f3d73ac83de7ea7ea15ed7c');
INSERT INTO public.items VALUES ('01a2a4be-4467-78b6-b500-2cd04cc565fa', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4277-7274-8272-d91831c1f358', 'Water the plants', NULL, '2025-01-12', 'open', false, '2026-12-23 21:11:02.503517+00', '2026-12-23 21:11:02.508472+00', 2, 1, 'week', 'after_completion', false, NULL, '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-item-fluid', '\x100dd4609efe83b91d929b960a001cc747ef4ddbf7c70e716d5afebb99ea8b04');
INSERT INTO public.items VALUES ('01a2a4be-4472-71bf-97e5-62119b8e7eb3', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4281-7350-b91f-db8f330caf8a', 'Car inspection', NULL, '2025-03-01', 'open', false, '2026-12-23 21:11:02.514083+00', '2026-12-23 21:11:02.529174+00', 4, 1, 'year', 'fixed', false, NULL, '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-item-yearly', '\x8bde5f40d4c27f41d24f810aedef74f1da71ff9a60e0564e186981ad362775bb');
INSERT INTO public.items VALUES ('01a2a4be-4491-74b7-bdfc-d398354374ab', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4281-7350-b91f-db8f330caf8a', 'Buy winter tyres', NULL, NULL, 'open', false, '2026-12-23 21:11:02.545265+00', '2026-12-23 21:11:02.55053+00', 2, NULL, NULL, NULL, true, NULL, '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-item-done_oneoff', '\xba367a33479e1731fd9f6c856154ac1cf12e81604bebeba4f9206f8ceab15ed3');
INSERT INTO public.items VALUES ('01a2a4be-449b-7ab8-9b2a-97fe39f403ab', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '01a2a4be-4277-7274-8272-d91831c1f358', 'Paint the fence', NULL, '2031-05-01', 'open', true, '2026-12-23 21:11:02.555642+00', '2026-12-23 21:11:02.560588+00', 2, NULL, NULL, NULL, false, NULL, '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-item-archived_item', '\x00dfc708a8018081966857caad07c504762db6a43715da517ff8fe2d972684b7');


--
-- Data for Name: local_credentials; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.local_credentials VALUES ('01a2a4be-4214-7bb3-b669-22c2c90545ae', '$synthetic-fixture$01a2a4be-4214-7bb3-b669-22c2c90545ae', '2026-12-23 21:11:01.90781+00');
INSERT INTO public.local_credentials VALUES ('01a2a4be-42f6-78f7-82fa-e70f230c3d0d', '$synthetic-fixture$01a2a4be-42f6-78f7-82fa-e70f230c3d0d', '2026-12-23 21:11:02.133598+00');
INSERT INTO public.local_credentials VALUES ('01a2a4be-4354-786b-8c02-3b934b467164', '$synthetic-fixture$01a2a4be-4354-786b-8c02-3b934b467164', '2026-12-23 21:11:02.228051+00');


--
-- Data for Name: oidc_flows; Type: TABLE DATA; Schema: public; Owner: -
--



--
-- Data for Name: oidc_identities; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.oidc_identities VALUES ('http://oidc.test:8089', 'owner-subject', '01a2a4be-42f6-78f7-82fa-e70f230c3d0d', '2026-12-23 21:11:02+00');


--
-- Data for Name: subjects; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.subjects VALUES ('01a2a4be-4281-7350-b91f-db8f330caf8a', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', 'vehicle', 'Octavia', false, '2026-12-23 21:11:02.017163+00', '2026-12-23 21:11:02.017163+00', 1, '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-car', '\x8051c557c11ce1eae8e19e1463ccefb9256633555d93b70499bcae14ea817a0e', NULL);
INSERT INTO public.subjects VALUES ('01a2a4be-4289-7720-86fd-967cb62be6ec', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', 'home', 'Archived subject', true, '2026-12-23 21:11:02.025382+00', '2026-12-23 21:11:02.033276+00', 2, '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-archived-subject', '\xa42e57a711ad2d8547497b2a10710ebc5cc26ea6f6e2d4f1fedff82b1f9a857c', NULL);
INSERT INTO public.subjects VALUES ('01a2a4be-4277-7274-8272-d91831c1f358', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', 'person', 'Výměna filtru Škoda', false, '2026-12-23 21:11:02.007091+00', '2026-12-23 21:11:02.241273+00', 2, '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-person', '\x9bbb7e1cc8bf6e39f7464f1f7a5e42f446d1c398054108278848173f6fcd54b0', '01a2a4be-42f6-78f7-82fa-e70f230c3d0d');
INSERT INTO public.subjects VALUES ('01a2a4be-435b-7dcd-acea-a73fb9a3a8d9', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', 'person', 'Member duplicate person', false, '2026-12-23 21:11:02.235819+00', '2026-12-23 21:11:02.247932+00', 2, '01a2a4be-4214-7bb3-b669-22c2c90545ae', 'fixture-duplicate', '\x01af89c225340bf64b0cf5eb46500cf91251984019e98d1ec9c393adcb502279', '01a2a4be-42f6-78f7-82fa-e70f230c3d0d');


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


--
-- Data for Name: user_accounts; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.user_accounts VALUES ('01a2a4be-4214-7bb3-b669-22c2c90545ae', 'owner_fixture', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '2026-12-23 21:11:01.90781+00');
INSERT INTO public.user_accounts VALUES ('01a2a4be-42f6-78f7-82fa-e70f230c3d0d', 'member_fixture', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '2026-12-23 21:11:02.133598+00');
INSERT INTO public.user_accounts VALUES ('01a2a4be-4354-786b-8c02-3b934b467164', 'bob_fixture', '01a2a4be-4215-7b5b-aba9-6e5793cac8a2', '2026-12-23 21:11:02.228051+00');


--
-- Data for Name: user_sessions; Type: TABLE DATA; Schema: public; Owner: -
--

INSERT INTO public.user_sessions VALUES ('01a2a4be-426c-7512-bba6-d6e2725ae697', '01a2a4be-4214-7bb3-b669-22c2c90545ae', '\x8c7fb3896788236d766ab564fa155e26dd3a06fa45ac9076186f43962e9c5682', '2026-12-23 21:11:01+00', '2027-01-22 21:11:01+00');
INSERT INTO public.user_sessions VALUES ('01a2a4be-4427-7218-8847-3c3b5c507bb9', '01a2a4be-42f6-78f7-82fa-e70f230c3d0d', '\x8a9d1149624e8b35091bcb31ec08c40be9e6dce6f275b1be7dc38ec1c09bf1b3', '2026-12-23 21:11:02+00', '2027-01-22 21:11:02+00');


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
-- Name: item_completions_household_item_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX item_completions_household_item_id_idx ON public.item_completions USING btree (household_id, item_id, id);


--
-- Name: items_household_archived_done_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX items_household_archived_done_id_idx ON public.items USING btree (household_id, archived, done, id);


--
-- Name: items_responsible_membership_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX items_responsible_membership_idx ON public.items USING btree (responsible_user_id, household_id) WHERE (responsible_user_id IS NOT NULL);


--
-- Name: oidc_flows_expires_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX oidc_flows_expires_at_idx ON public.oidc_flows USING btree (expires_at);


--
-- Name: subjects_household_archived_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX subjects_household_archived_id_idx ON public.subjects USING btree (household_id, archived, id);


--
-- Name: subjects_linked_membership_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX subjects_linked_membership_idx ON public.subjects USING btree (linked_user_id, household_id) WHERE (linked_user_id IS NOT NULL);


--
-- Name: user_sessions_expires_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_sessions_expires_at_idx ON public.user_sessions USING btree (expires_at);


--
-- Name: user_sessions_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX user_sessions_user_id_idx ON public.user_sessions USING btree (user_id);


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
