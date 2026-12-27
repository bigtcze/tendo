"""Database fixture setup and persisted-state checks for native E2E runs."""
from __future__ import annotations

import contextlib
import re
import subprocess
import sys
import urllib.parse
from collections.abc import Callable, Generator


UUID_PATTERN = re.compile(
    r"[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}"
)
FOREIGN_SEED_EXPECTED = "Foreign cottage|1|false|Foreign gutter check|1|false|open|null|false|0|1|1|0|0"
# The maximum household name length (100 code points, backend/internal/household/setup.go) as one unbroken token.
DIRECTORY_FOREIGN_HOUSEHOLD_NAME = (
    "DomácnostNovákovýchZDlouhéUliceČísloSedmnáctNaKonciMěstaUŘekyPodStarýmLesemKdeKončíCestaAZačínáPoleX"
)
EXISTING_ACCOUNT_PASSWORD = "G4-existing-account-test-password"
EXISTING_ACCOUNT_PASSWORD_HASH = (
    "$argon2id$v=19$m=65536,t=3,p=1$wjup57/JzmJBVZuEaGU9ag$"
    "9QaKkmlhckTJyT9jquSV3m0UvJ1TAPkPFN6NpNY+z/Y"
)


def psql_admin(inherited: dict[str, str], sql: str) -> str:
    """Run one bounded admin query without exposing connection credentials in argv."""
    value = inherited.get("TEST_DATABASE_ADMIN_URL", "")
    parsed = urllib.parse.urlsplit(value)
    if (
        parsed.scheme not in ("postgres", "postgresql")
        or not parsed.hostname
        or not parsed.username
        or not parsed.path.strip("/")
        or parsed.fragment
    ):
        raise RuntimeError(
            "TEST_DATABASE_ADMIN_URL must be a postgres URL with host/database and no fragment"
        )
    env = {
        key: val for key, val in inherited.items()
        if not key.startswith("PG")
        and key not in {"TEST_DATABASE_ADMIN_URL", "TEST_DATABASE_URL"}
    }
    env.update({
        "PGHOST": parsed.hostname,
        "PGPORT": str(parsed.port or 5432),
        "PGUSER": urllib.parse.unquote(parsed.username),
        "PGPASSWORD": urllib.parse.unquote(parsed.password or ""),
        "PGDATABASE": urllib.parse.unquote(parsed.path.lstrip("/")),
    })
    allowed = {
        "sslmode", "sslrootcert", "sslcert", "sslkey", "options",
        "application_name", "connect_timeout",
    }
    pairs = urllib.parse.parse_qsl(parsed.query, keep_blank_values=True)
    keys = [key for key, _ in pairs]
    if len(keys) != len(set(keys)) or set(keys) - allowed:
        raise RuntimeError(
            "TEST_DATABASE_ADMIN_URL has duplicate or unsupported query parameters"
        )
    for key, val in pairs:
        env["PG" + key.upper()] = val
    try:
        result = subprocess.run(
            [inherited.get("PSQL", "psql"), "-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", sql],
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            timeout=30,
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError("admin psql query exceeded 30-second deadline") from exc
    if result.returncode:
        raise RuntimeError(
            f"admin psql query failed with exit status {result.returncode}"
        )
    return result.stdout.strip()


def seed_foreign_household(inherited: dict[str, str]) -> tuple[str, str, str]:
    """Insert the foreign household fixture and return its household/subject/item IDs."""
    sql = """WITH h AS (
      INSERT INTO households(name, timezone)
      VALUES ('Foreign household', 'UTC') RETURNING id
    ), s AS (
      INSERT INTO subjects(household_id, type, name)
      SELECT id, 'home', 'Foreign cottage' FROM h
      RETURNING id, household_id
    ), i AS (
      INSERT INTO items(household_id, subject_id, title)
      SELECT household_id, id, 'Foreign gutter check' FROM s
      RETURNING household_id, subject_id, id
    )
    SELECT household_id || '|' || subject_id || '|' || id FROM i;"""
    seed = psql_admin(inherited, sql)
    identifiers = seed.split("|")
    if len(identifiers) != 3 or any(
        not UUID_PATTERN.fullmatch(value) for value in identifiers
    ):
        raise RuntimeError("foreign household seed did not return three UUIDs")
    return identifiers[0], identifiers[1], identifiers[2]


def seed_existing_invitation_accounts(
    inherited: dict[str, str],
    register: Callable[[str], None],
) -> str:
    """Create the free and conflict account fixtures and return conflict household ID."""
    register(EXISTING_ACCOUNT_PASSWORD)
    psql_admin(inherited, f"""WITH account AS (
      INSERT INTO user_accounts(login) VALUES ('existing_free_e2e') RETURNING id
    ) INSERT INTO local_credentials(user_id, password_hash)
      SELECT id, '{EXISTING_ACCOUNT_PASSWORD_HASH}' FROM account;""")
    conflict_seed = psql_admin(inherited, f"""WITH conflict_household AS (
      INSERT INTO households(name, timezone) VALUES ('Conflict household', 'UTC') RETURNING id
    ), conflict_user AS (
      INSERT INTO user_accounts(login, default_household_id)
      SELECT 'existing_conflict_e2e', id FROM conflict_household
      RETURNING id, default_household_id
    ), conflict_membership AS (
      INSERT INTO household_memberships(user_id, household_id, role)
      SELECT id, default_household_id, 'admin' FROM conflict_user
      RETURNING user_id, household_id
    ), conflict_credential AS (
      INSERT INTO local_credentials(user_id, password_hash)
      SELECT id, '{EXISTING_ACCOUNT_PASSWORD_HASH}' FROM conflict_user
    )
    SELECT household_id::text || '|' || user_id::text FROM conflict_membership""")
    identifiers = conflict_seed.split("|")
    if len(identifiers) != 2 or any(
        not UUID_PATTERN.fullmatch(value) for value in identifiers
    ):
        raise RuntimeError(
            "existing-account seed did not return conflict household and user UUIDs"
        )
    return identifiers[0]


def seed_large_paging_household(
    inherited: dict[str, str], register: Callable[[str], None]
) -> tuple[str, str]:
    """Create an isolated household with 1001 records in each G7 paging collection.

    Invitations get 100 extra expired rows (every 11th of 1101 in one statement, so their UUIDv7 IDs
    appear throughout ID order among the 1001 pending ones): the Members UI must hide them mid-page."""
    register(EXISTING_ACCOUNT_PASSWORD)
    login = "large_paging_owner_e2e"
    seed = psql_admin(inherited, f"""WITH h AS (
      INSERT INTO households(name, timezone) VALUES ('Large paging household', 'UTC') RETURNING id
    ), owner AS (
      INSERT INTO user_accounts(login, default_household_id)
      SELECT '{login}', id FROM h RETURNING id, default_household_id
    ), membership AS (
      INSERT INTO household_memberships(user_id, household_id, role)
      SELECT id, default_household_id, 'admin' FROM owner RETURNING user_id, household_id
    ), credential AS (
      INSERT INTO local_credentials(user_id, password_hash)
      SELECT id, '{EXISTING_ACCOUNT_PASSWORD_HASH}' FROM owner
    ), members AS (
      INSERT INTO user_accounts(login)
      SELECT 'large_paging_member_' || lpad(n::text, 4, '0') FROM generate_series(1, 1001) n
      RETURNING id, login
    ), member_rows AS (
      INSERT INTO household_memberships(user_id, household_id, role)
      SELECT members.id, membership.household_id, 'member'
      FROM members CROSS JOIN membership
      RETURNING user_id
    ), subjects AS (
      INSERT INTO subjects(household_id, type, name)
      SELECT membership.household_id, 'person', 'Large paging person ' || lpad(n::text, 4, '0')
      FROM generate_series(1, 1001) n CROSS JOIN membership
      RETURNING id
    ), invitations AS (
      INSERT INTO household_invitations(
        household_id, created_by_user_id, creation_key, token_hash, created_at, expires_at
      )
      SELECT membership.household_id, membership.user_id, 'large-paging-' || n,
        decode(md5('large-paging-token-' || n) || md5('large-paging-token-check-' || n), 'hex'),
        now() - n * interval '1 day',
        CASE WHEN n % 11 = 0 THEN now() - (n - 1) * interval '1 day' ELSE now() + interval '7 days' END
      FROM generate_series(1, 1101) n CROSS JOIN membership
      ORDER BY n
      RETURNING id, expires_at
    ), materialized AS (
      SELECT
        (SELECT count(*) FROM member_rows) AS member_count,
        (SELECT count(*) FROM subjects) AS subject_count,
        (SELECT count(*) FROM invitations WHERE expires_at > now()) AS invitation_count,
        (SELECT count(*) FROM invitations WHERE expires_at <= now()) AS expired_invitation_count
    )
    SELECT membership.household_id::text || '|' || membership.user_id::text || '|'
      || materialized.member_count::text || '|' || materialized.subject_count::text || '|'
      || materialized.invitation_count::text || '|' || materialized.expired_invitation_count::text
    FROM membership CROSS JOIN materialized""")
    identifiers = seed.split("|")
    if (
        len(identifiers) != 6
        or any(not UUID_PATTERN.fullmatch(value) for value in identifiers[:2])
        or identifiers[2:] != ["1001", "1001", "1001", "100"]
    ):
        raise RuntimeError("large paging seed did not return the household, owner, 1001-row and 100-expired fixture counts")
    return identifiers[0], login


def seed_isolated_owner_household(
    inherited: dict[str, str], register: Callable[[str], None], login: str, household_name: str | None = None
) -> str:
    """Create one isolated household owned by `login` with its linked person subject.

    The household is named `<login> household` unless `household_name` names it (no quotes or backslashes).

    Each self-contained browser spec gets its own household so it never depends on journey state. The seed
    inserts the linked person itself (name = login, linked to the owner's membership). Migration 018 allows at
    most one linked person per membership, and the application creates that person with the membership; the seed
    writes that one row directly so specs can file items under it."""
    name = f"{login} household" if household_name is None else household_name
    if "'" in name or "\\" in name:
        raise RuntimeError("isolated owner household name must not contain quotes or backslashes")
    register(EXISTING_ACCOUNT_PASSWORD)
    seed = psql_admin(inherited, f"""WITH h AS (
      INSERT INTO households(name, timezone) VALUES ('{name}', 'Europe/Prague') RETURNING id
    ), owner AS (
      INSERT INTO user_accounts(login, default_household_id)
      SELECT '{login}', id FROM h RETURNING id, default_household_id
    ), membership AS (
      INSERT INTO household_memberships(user_id, household_id, role)
      SELECT id, default_household_id, 'admin' FROM owner RETURNING user_id, household_id
    ), credential AS (
      INSERT INTO local_credentials(user_id, password_hash)
      SELECT id, '{EXISTING_ACCOUNT_PASSWORD_HASH}' FROM owner
    ), person AS (
      INSERT INTO subjects(household_id, type, name, linked_user_id)
      SELECT household_id, 'person', '{login}', user_id FROM membership RETURNING household_id
    )
    SELECT membership.household_id::text || '|' || membership.user_id::text FROM membership""")
    identifiers = seed.split("|")
    if len(identifiers) != 2 or any(not UUID_PATTERN.fullmatch(value) for value in identifiers):
        raise RuntimeError(f"isolated owner seed for {login} did not return household and user UUIDs")
    return identifiers[0]


def seed_ordinary_member(
    inherited: dict[str, str], household_id: str, member_login: str, with_password: bool = False
) -> None:
    """Add an ordinary member and their linked person to an isolated owner household.

    The member is passwordless unless `with_password`, which gives it the shared existing-account password as a
    local credential and this household as its default, as an accepted invitation would (the caller seeded the
    owner, so that password is already registered as sensitive). The default-membership foreign key is deferred, so
    the account can name the household before its membership row exists."""
    if not UUID_PATTERN.fullmatch(household_id):
        raise RuntimeError("isolated member fixture household ID must be a UUID")
    default_household = f"'{household_id}'" if with_password else "NULL"
    credential = f"""), credential AS (
      INSERT INTO local_credentials(user_id, password_hash)
      SELECT id, '{EXISTING_ACCOUNT_PASSWORD_HASH}' FROM account""" if with_password else ""
    seeded = psql_admin(inherited, f"""WITH account AS (
      INSERT INTO user_accounts(login, default_household_id) VALUES ('{member_login}', {default_household})
      RETURNING id, login
    {credential}), membership AS (
      INSERT INTO household_memberships(user_id, household_id, role)
      SELECT id, '{household_id}', 'member' FROM account
      RETURNING user_id, household_id
    ), person AS (
      INSERT INTO subjects(household_id, type, name, linked_user_id)
      SELECT membership.household_id, 'person', account.login, membership.user_id
      FROM membership CROSS JOIN account
      RETURNING id
    ) SELECT id::text FROM account""")
    if not UUID_PATTERN.fullmatch(seeded):
        raise RuntimeError(f"ordinary member seed for {member_login} did not return a user UUID")


def link_oidc_identity(inherited: dict[str, str], login: str, issuer: str, subject: str) -> None:
    """Link one seeded account to a test-IdP subject, as a completed Account link would, so a provider sign-in with
    that subject lands on the account without a first-login choice. The issuer is the exact configured
    TENDO_OIDC_ISSUER: the runner knows it only once the provider port is chosen, after the other fixtures."""
    if not re.fullmatch(r"http://127\.0\.0\.1:[0-9]{1,5}", issuer) or not re.fullmatch(r"[a-z][a-z-]{0,62}", subject):
        raise RuntimeError("OIDC identity fixture needs the loopback test issuer and a plain subject")
    linked = psql_admin(inherited, f"""WITH identity AS (
      INSERT INTO oidc_identities(issuer, subject, user_id, created_at)
      SELECT '{issuer}', '{subject}', id, now() FROM user_accounts WHERE login='{login}' RETURNING user_id
    ) SELECT count(*)::text FROM identity""")
    if linked != "1":
        raise RuntimeError(f"OIDC identity fixture for {login} linked {linked!r} accounts, expected 1")


def trust_sign_in_email(inherited: dict[str, str], login: str, issuer: str, address: str) -> None:
    """Record `address` as the verified email the test issuer proved for an account linked to it (link_oidc_identity),
    as a completed provider sign-in would."""
    if not re.fullmatch(r"http://127\.0\.0\.1:[0-9]{1,5}", issuer) or not re.fullmatch(r"[a-z.-]+@example\.test", address):
        raise RuntimeError("sign-in email fixture needs the loopback test issuer and an example.test address")
    trusted = psql_admin(inherited, f"""WITH account AS (
      UPDATE user_accounts u SET email='{address}', email_verified_at=now(), email_source='oidc_claim', email_issuer='{issuer}'
      WHERE u.login='{login}' AND EXISTS (SELECT 1 FROM oidc_identities o WHERE o.user_id=u.id AND o.issuer='{issuer}')
      RETURNING u.id
    ) SELECT count(*)::text FROM account""")
    if trusted != "1":
        raise RuntimeError(f"sign-in email fixture for {login} updated {trusted!r} accounts, expected 1")


def seed_account_without_household(inherited: dict[str, str], login: str) -> None:
    """Create one account with no household and no password, for specs that only act on the account as an administrator."""
    # Bare DML would also print psql's command tag, so the insert reports its id through a CTE, as the other seeds do.
    seeded = psql_admin(inherited, f"""WITH account AS (
      INSERT INTO user_accounts(login) VALUES ('{login}') RETURNING id
    ) SELECT id::text FROM account""")
    if not UUID_PATTERN.fullmatch(seeded):
        raise RuntimeError(f"account seed for {login} did not return a user UUID")


def assert_large_paging_household(
    inherited: dict[str, str], household_id: str, owner_login: str
) -> None:
    """Verify fixture isolation and exact record counts after the browser walk."""
    if not UUID_PATTERN.fullmatch(household_id) or owner_login != "large_paging_owner_e2e":
        raise RuntimeError("large paging fixture identifiers are invalid")
    actual = psql_admin(inherited, f"""SELECT concat_ws('|',
      (SELECT count(*) FROM household_memberships WHERE household_id='{household_id}'),
      (SELECT count(*) FROM household_memberships m JOIN user_accounts u ON u.id=m.user_id
        WHERE m.household_id='{household_id}' AND u.login LIKE 'large_paging_member_%'),
      (SELECT count(*) FROM subjects WHERE household_id='{household_id}'),
      (SELECT count(*) FROM household_invitations WHERE household_id='{household_id}'),
      (SELECT count(*) FROM household_invitations WHERE household_id='{household_id}' AND revoked_at IS NULL AND accepted_at IS NULL),
      (SELECT count(*) FROM household_invitations WHERE household_id='{household_id}' AND token_hash IS NULL),
      (SELECT count(*) FROM household_invitations WHERE household_id='{household_id}' AND expires_at <= now())
    )""")
    # Hidden expired invitations stay stored: 1001 pending plus 100 expired, none accepted or revoked. The
    # fixture is seeded before the app starts, so the startup retention sweep has cleared exactly the 100
    # expired token digests (ADR 0024) and every pending one is kept.
    if actual != "1002|1001|1001|1101|1101|100|100":
        raise RuntimeError(f"large paging fixture state mismatch: {actual!r}")


def cleanup_large_paging_household(inherited: dict[str, str], household_id: str) -> None:
    """Remove the isolated fixture household and exactly the accounts that are its members."""
    if not UUID_PATTERN.fullmatch(household_id):
        raise RuntimeError("large paging fixture household ID must be a UUID")
    members = psql_admin(inherited, f"""SELECT user_id::text FROM household_memberships m
      JOIN user_accounts u ON u.id=m.user_id WHERE m.household_id='{household_id}'
      AND (u.login='large_paging_owner_e2e' OR u.login ~ '^large_paging_member_[0-9]{{4}}$') ORDER BY 1""").split()
    if len(members) != 1002 or not all(UUID_PATTERN.fullmatch(value) for value in members):
        raise RuntimeError(f"large paging fixture cleanup found {len(members)} fixture accounts, expected 1002")
    ids = "ARRAY[" + ",".join(f"'{value}'" for value in members) + "]::uuid[]"
    # Bare DML would also print psql's command tag, so each statement reports its row count via a CTE.
    owner = psql_admin(inherited, f"""WITH changed AS (UPDATE user_accounts SET default_household_id=NULL
      WHERE id = ANY({ids}) AND default_household_id='{household_id}' RETURNING id) SELECT count(*) FROM changed""")
    households = psql_admin(inherited, f"""WITH removed AS (DELETE FROM households
      WHERE id='{household_id}' RETURNING id) SELECT count(*) FROM removed""")
    accounts = psql_admin(inherited, f"""WITH removed AS (DELETE FROM user_accounts
      WHERE id = ANY({ids}) RETURNING id) SELECT count(*) FROM removed""")
    if (owner, households, accounts) != ("1", "1", "1002"):
        raise RuntimeError(f"large paging fixture cleanup mismatch: owner={owner} households={households} accounts={accounts}")


@contextlib.contextmanager
def large_paging_household_cleanup(
    inherited: dict[str, str], household_id: str, cancelled: Callable[[], bool] = lambda: False
) -> Generator[None]:
    """Always remove the large fixture; a cleanup error never hides the suite's primary failure. A cancelled run
    skips it because the wrapper drops the whole isolated database within its own grace period."""
    try:
        yield
    except BaseException:
        if not cancelled():
            try:
                cleanup_large_paging_household(inherited, household_id)
            except Exception as error:  # noqa: BLE001 - reported, primary failure re-raised
                print(f"large paging fixture cleanup also failed: {error}", file=sys.stderr)
        raise
    cleanup_large_paging_household(inherited, household_id)


def assert_existing_invitation_accounts(
    inherited: dict[str, str], conflict_household_id: str, join_household_id: str, join_admin_login: str
) -> None:
    """Assert both seeded existing accounts kept exactly the memberships n25 gives them.

    n25 (invitation-existing-accounts.spec.ts) invites them into its own runner-seeded household, administered by
    `join_admin_login`. The free account only ever joins that household. The formerly conflicting account keeps its
    original admin membership in its own household and gains a plain member membership in the household it joined,
    with the joined household as its default; multi-household membership is ordinary, not a conflict."""
    if not UUID_PATTERN.fullmatch(conflict_household_id) or not UUID_PATTERN.fullmatch(join_household_id):
        raise RuntimeError("existing-account seed identifiers must be UUIDs")
    if not re.fullmatch(r"[a-z0-9_]+", join_admin_login):
        raise RuntimeError("invitation join administrator login is invalid")
    actual = psql_admin(inherited, f"""SELECT concat_ws('|',
      (SELECT count(*) FROM household_memberships m
        JOIN user_accounts u ON u.id=m.user_id WHERE u.login='existing_free_e2e'),
      (SELECT count(*) FROM household_memberships m
        JOIN user_accounts u ON u.id=m.user_id
        WHERE u.login='existing_free_e2e'
          AND m.household_id='{join_household_id}' AND m.role='member'),
      (SELECT default_household_id::text FROM user_accounts
        WHERE login='existing_free_e2e'),
      (SELECT default_household_id::text FROM user_accounts WHERE login='{join_admin_login}'),
      (SELECT count(*) FROM household_memberships m
        JOIN user_accounts u ON u.id=m.user_id
        WHERE u.login='existing_conflict_e2e'),
      (SELECT count(*) FROM household_memberships m
        JOIN user_accounts u ON u.id=m.user_id
        WHERE u.login='existing_conflict_e2e'
          AND m.household_id='{conflict_household_id}' AND m.role='admin'),
      (SELECT count(*) FROM household_memberships m
        JOIN user_accounts u ON u.id=m.user_id
        WHERE u.login='existing_conflict_e2e'
          AND m.household_id='{join_household_id}' AND m.role='member'),
      (SELECT default_household_id::text FROM user_accounts
        WHERE login='existing_conflict_e2e'),
      (SELECT count(*) FROM household_memberships
        WHERE household_id='{conflict_household_id}'))""")
    expected = f"1|1|{join_household_id}|{join_household_id}|2|1|1|{join_household_id}|1"
    if actual != expected:
        raise RuntimeError(
            "existing-account invitation state mismatch "
            f"(expected {expected!r}, got {actual!r})"
        )


def assert_foreign_seed_unchanged(
    inherited: dict[str, str], household_id: str, subject_id: str, item_id: str
) -> None:
    identifiers = (household_id, subject_id, item_id)
    if any(not UUID_PATTERN.fullmatch(value) for value in identifiers):
        raise RuntimeError("foreign seed identifiers must be UUIDs")
    h, s, i = household_id, subject_id, item_id
    sql = f"""SELECT concat_ws('|',
      (SELECT name FROM subjects WHERE household_id = '{h}' AND id = '{s}'),
      (SELECT version FROM subjects WHERE household_id = '{h}' AND id = '{s}'),
      (SELECT archived::text FROM subjects WHERE household_id = '{h}' AND id = '{s}'),
      (SELECT title FROM items WHERE household_id = '{h}' AND id = '{i}'),
      (SELECT version FROM items WHERE household_id = '{h}' AND id = '{i}'),
      (SELECT archived::text FROM items WHERE household_id = '{h}' AND id = '{i}'),
      (SELECT workflow_state FROM items WHERE household_id = '{h}' AND id = '{i}'),
      (SELECT coalesce(attention_on::text, 'null') FROM items
        WHERE household_id = '{h}' AND id = '{i}'),
      (SELECT done::text FROM items WHERE household_id = '{h}' AND id = '{i}'),
      (SELECT count(*) FROM item_completions WHERE household_id = '{h}'),
      (SELECT count(*) FROM subjects WHERE household_id = '{h}'),
      (SELECT count(*) FROM items WHERE household_id = '{h}'),
      (SELECT count(*) FROM household_memberships WHERE household_id = '{h}'),
      (SELECT count(*) FROM household_invitations WHERE household_id = '{h}'))"""
    actual = psql_admin(inherited, sql)
    if actual != FOREIGN_SEED_EXPECTED:
        raise RuntimeError(
            "foreign household seed changed during E2E "
            f"(expected {FOREIGN_SEED_EXPECTED!r}, got {actual!r}); "
            "authorization isolation assertion failed"
        )


def seed_suite_fixtures(
    inherited: dict[str, str], register: Callable[[str], None]
) -> dict[str, str]:
    """Seed every runner-owned database fixture and return the Playwright environment that names it."""
    foreign_household_id, foreign_subject_id, foreign_item_id = seed_foreign_household(inherited)
    conflict_household_id = seed_existing_invitation_accounts(inherited, register)
    large_household_id, large_owner_login = seed_large_paging_household(inherited, register)
    register(large_owner_login)
    env = {
        "E2E_FOREIGN_HOUSEHOLD_ID": foreign_household_id,
        "E2E_FOREIGN_SUBJECT_ID": foreign_subject_id,
        "E2E_FOREIGN_ITEM_ID": foreign_item_id,
        "E2E_EXISTING_PASSWORD": EXISTING_ACCOUNT_PASSWORD,
        "E2E_CONFLICT_HOUSEHOLD_ID": conflict_household_id,
        "E2E_LARGE_HOUSEHOLD_ID": large_household_id,
        "E2E_LARGE_OWNER_LOGIN": large_owner_login,
    }
    # Dedicated households and accounts for the self-contained specs, registered like the large owner. None of these
    # fixture logins may match the Admin center search for owner_e2e.
    specific_logins = {
        "responsive": "responsive_admin_e2e",
        "subject_archive": "subject_archive_e2e",
        "subject_create": "subject_create_e2e",
        "subject_edit": "subject_edit_e2e",
        "member_profile": "profile_admin_fixture",
        "connect": "connect_e2e",
        "own_ai_apps": "own_ai_apps_e2e",
        "email_settings": "email_settings_e2e",
        "email_sign_in": "email_sign_in_e2e",
        "admin_connected_apps": "admin_connected_apps_e2e",
        "mcp_done": "mcp_done_e2e",
        "mcp_consent": "mcp_consent_e2e",
        "accessibility": "accessibility_e2e",
        "residual": "residual_controls_e2e",
        "route_a11y": "route_a11y_admin_e2e",
    }
    for name in ("tenancy", "collections", "zoom", "recovery", "cadence", "history", "detail", "groups", "labels", "allitems", "shell", "signin", "focus", "loading", "keyboard", "keyboardnav", "network", "responsive", "subject_archive", "subject_create", "subject_edit", "member_profile", "connect", "own_ai_apps", "email_settings", "email_sign_in", "admin_connected_apps", "mcp_done", "mcp_consent", "accessibility", "residual", "route_a11y"):
        owner_login = specific_logins.get(name, f"{name}_owner_e2e")
        env[f"E2E_{name.upper()}_HOUSEHOLD_ID"] = seed_isolated_owner_household(inherited, register, owner_login)
        env[f"E2E_{name.upper()}_OWNER_LOGIN"] = owner_login
        register(owner_login)
    # The assignment and member-profile residents have no local credentials; only the seeded owners sign in.
    assignment_owner_login = "assignment_admin_e2e"
    assignment_member_login = "responsible_member_fixture"
    assignment_household_id = seed_isolated_owner_household(inherited, register, assignment_owner_login)
    seed_ordinary_member(inherited, assignment_household_id, assignment_member_login)
    env["E2E_ASSIGNMENT_HOUSEHOLD_ID"] = assignment_household_id
    env["E2E_ASSIGNMENT_OWNER_LOGIN"] = assignment_owner_login
    env["E2E_ASSIGNMENT_MEMBER_LOGIN"] = assignment_member_login
    register(assignment_owner_login)
    member_profile_member_login = "profile_resident_fixture"
    member_profile_household_id = env["E2E_MEMBER_PROFILE_HOUSEHOLD_ID"]
    seed_ordinary_member(inherited, member_profile_household_id, member_profile_member_login)
    env["E2E_MEMBER_PROFILE_MEMBER_LOGIN"] = member_profile_member_login
    # n29 transfers a new person to this member, so its household holds one ordinary member besides the owner.
    residual_member_login = "residual_member_fixture"
    seed_ordinary_member(inherited, env["E2E_RESIDUAL_HOUSEHOLD_ID"], residual_member_login)
    env["E2E_RESIDUAL_MEMBER_LOGIN"] = residual_member_login
    route_a11y_household = env["E2E_ROUTE_A11Y_HOUSEHOLD_ID"]
    seed_ordinary_member(inherited, route_a11y_household, "route_a11y_member_fixture")
    long_person = psql_admin(inherited, f"""WITH subject AS (
      INSERT INTO subjects(household_id, type, name)
      VALUES ('{route_a11y_household}', 'person', '{'R' * 64}') RETURNING id
    ) SELECT id::text FROM subject""")
    if not UUID_PATTERN.fullmatch(long_person):
        raise RuntimeError("route accessibility fixture did not seed its long unlinked person")
    # Route accessibility checks real Members/People content. Keep one pending invite (including its working
    # digest, so the UI exposes Revoke), plus accepted/revoked redacted history rows matching migration 031.
    route_a11y_seed = psql_admin(inherited, f"""WITH owner AS (
      SELECT u.id AS user_id FROM user_accounts u WHERE u.login='{specific_logins["route_a11y"]}'
    ), invitations AS (
      INSERT INTO household_invitations(household_id, created_by_user_id, creation_key, token_hash, created_at, expires_at, accepted_at, revoked_at)
      SELECT '{route_a11y_household}', owner.user_id, seed.key,
        CASE WHEN seed.key='route-a11y-pending' THEN decode(md5('route-a11y-pending') || md5('route-a11y-pending-check'), 'hex') ELSE NULL END,
        now() - interval '1 minute', now() + interval '7 days', seed.accepted_at, seed.revoked_at
      FROM owner CROSS JOIN (VALUES
        ('route-a11y-pending', NULL::timestamptz, NULL::timestamptz),
        ('route-a11y-accepted', now(), NULL::timestamptz),
        ('route-a11y-revoked', NULL::timestamptz, now())
      ) AS seed(key, accepted_at, revoked_at) RETURNING id
    ) SELECT count(*)::text FROM invitations""")
    if route_a11y_seed != "3":
        raise RuntimeError(f"route accessibility fixtures did not seed three invitation states: {route_a11y_seed!r}")
    # Assignment, member-profile and residual-controls residents are passwordless ordinary members; their household owners alone need credentials.
    # Both Admin center account targets are passwordless and have no household; n7f checks the new membership as admin.
    env["E2E_ACCOUNT_AI_APPS_LOGIN"] = "account_ai_apps_e2e"
    seed_account_without_household(inherited, env["E2E_ACCOUNT_AI_APPS_LOGIN"])
    register(env["E2E_ACCOUNT_AI_APPS_LOGIN"])
    env["E2E_ADMIN_HOUSEHOLD_CREATE_LOGIN"] = "admin_household_create_e2e"
    seed_account_without_household(inherited, env["E2E_ADMIN_HOUSEHOLD_CREATE_LOGIN"])
    register(env["E2E_ADMIN_HOUSEHOLD_CREATE_LOGIN"])
    # n7d has its own explicit instance administrator, separate from the bootstrap owner and every other suite grant.
    # Its foreign household carries the longest name the server accepts (100 code points) as one unbroken token with
    # Czech letters, so n7d's 320 px checks prove such a name wraps on the installation list, its detail and Account
    # (#680).
    directory_admin_login = "directory_admin_e2e"
    directory_household_id = seed_isolated_owner_household(inherited, register, directory_admin_login)
    directory_admin_id = psql_admin(inherited, f"SELECT id::text FROM user_accounts WHERE login='{directory_admin_login}'")
    if not UUID_PATTERN.fullmatch(directory_admin_id):
        raise RuntimeError("admin household directory actor did not return a user UUID")
    psql_admin(inherited, f"INSERT INTO instance_admins(user_id,granted_at,grant_source) VALUES('{directory_admin_id}',now(),'cli')")
    directory_member_login = "directory_member_e2e"
    seed_ordinary_member(inherited, directory_household_id, directory_member_login, with_password=True)
    directory_foreign_admin_login = "directory_sole_admin_e2e"
    directory_foreign_household_id = seed_isolated_owner_household(
        inherited, register, directory_foreign_admin_login, DIRECTORY_FOREIGN_HOUSEHOLD_NAME
    )
    env["E2E_ADMIN_HOUSEHOLD_DIRECTORY_HOUSEHOLD_ID"] = directory_household_id
    env["E2E_ADMIN_HOUSEHOLD_DIRECTORY_ADMIN_LOGIN"] = directory_admin_login
    env["E2E_ADMIN_HOUSEHOLD_DIRECTORY_MEMBER_LOGIN"] = directory_member_login
    env["E2E_ADMIN_HOUSEHOLD_DIRECTORY_FOREIGN_HOUSEHOLD_ID"] = directory_foreign_household_id
    env["E2E_ADMIN_HOUSEHOLD_DIRECTORY_FOREIGN_ADMIN_LOGIN"] = directory_foreign_admin_login
    env["E2E_ADMIN_HOUSEHOLD_DIRECTORY_FOREIGN_HOUSEHOLD_NAME"] = DIRECTORY_FOREIGN_HOUSEHOLD_NAME
    register(directory_admin_login)
    register(directory_member_login)
    register(directory_foreign_admin_login)
    # n7e uses an isolated no-household directory account and two dedicated targets. The empty household proves
    # the last-administrator refusal; the second has exactly its own administrator and is safe for add/remove.
    empty_household_id = psql_admin(inherited, """WITH h AS (
      INSERT INTO households(name, timezone) VALUES ('Admin membership empty target', 'UTC') RETURNING id
    ) SELECT id::text FROM h""")
    if not UUID_PATTERN.fullmatch(empty_household_id):
        raise RuntimeError("admin membership empty target did not return a household UUID")
    membership_login = "admin_membership_target_e2e"
    populated = seed_isolated_owner_household(inherited, register, membership_login)
    if not UUID_PATTERN.fullmatch(populated):
        raise RuntimeError("admin membership single-admin target did not return a household UUID")
    added_login = "admin_membership_add_e2e"
    seed_account_without_household(inherited, added_login)
    env["E2E_ADMIN_MEMBERSHIP_EMPTY_HOUSEHOLD_ID"] = empty_household_id
    env["E2E_ADMIN_MEMBERSHIP_SINGLE_ADMIN_HOUSEHOLD_ID"] = populated
    env["E2E_ADMIN_MEMBERSHIP_SINGLE_ADMIN_NAME"] = f"{membership_login} household"
    env["E2E_ADMIN_MEMBERSHIP_ADMIN_LOGIN"] = membership_login
    env["E2E_ADMIN_MEMBERSHIP_ADD_LOGIN"] = added_login
    register(membership_login)
    register(added_login)
    deletion_owner_login = "account_deletion_seed_e2e"
    deletion_member_login = "account_deletion_second_admin_fixture"
    deletion_household_id = seed_isolated_owner_household(inherited, register, deletion_owner_login)
    seed_ordinary_member(inherited, deletion_household_id, deletion_member_login)
    env["E2E_ADMIN_ACCOUNT_DELETION_HOUSEHOLD_ID"] = deletion_household_id
    env["E2E_ADMIN_ACCOUNT_DELETION_OWNER_LOGIN"] = deletion_owner_login
    env["E2E_ADMIN_ACCOUNT_DELETION_MEMBER_LOGIN"] = deletion_member_login
    register(deletion_owner_login)
    # n7c: a household administrator resets an ordinary member's local password. The member signs in, so it alone of
    # the seeded members has a local credential; the reset leaves it on a new password nothing else reads.
    reset_admin_login = "password_reset_admin_e2e"
    reset_member_login = "password_reset_member_fixture"
    reset_household_id = seed_isolated_owner_household(inherited, register, reset_admin_login)
    seed_ordinary_member(inherited, reset_household_id, reset_member_login, with_password=True)
    env["E2E_PASSWORD_RESET_HOUSEHOLD_ID"] = reset_household_id
    env["E2E_PASSWORD_RESET_ADMIN_LOGIN"] = reset_admin_login
    env["E2E_PASSWORD_RESET_MEMBER_LOGIN"] = reset_member_login
    register(reset_admin_login)
    register(reset_member_login)
    # n7b: a household administrator promotes and demotes an ordinary member who signs in, then is refused as the last
    # administrator. The member ends as a member again. The short logins also name the household.
    roles_admin_login = "roles_admin_e2e"
    roles_member_login = "roles_member_e2e"
    roles_household_id = seed_isolated_owner_household(inherited, register, roles_admin_login)
    seed_ordinary_member(inherited, roles_household_id, roles_member_login, with_password=True)
    env["E2E_ADMIN_ROLES_HOUSEHOLD_ID"] = roles_household_id
    env["E2E_ADMIN_ROLES_ADMIN_LOGIN"] = roles_admin_login
    env["E2E_ADMIN_ROLES_MEMBER_LOGIN"] = roles_member_login
    register(roles_admin_login)
    register(roles_member_login)
    # n7: a household administrator invites a new person who joins as a member through /invite. The invited accounts
    # are created by the test itself; the short login also names the household.
    invite_admin_login = "invite_admin_e2e"
    env["E2E_MEMBER_INVITE_HOUSEHOLD_ID"] = seed_isolated_owner_household(inherited, register, invite_admin_login)
    env["E2E_MEMBER_INVITE_ADMIN_LOGIN"] = invite_admin_login
    register(invite_admin_login)
    # n7i: a household administrator with its own installation grant removes one invited account, sees another leave
    # and deletes it. The test invites both accounts itself and creates one more household ("D1 admin household"); the
    # short login also names the seeded household.
    removal_owner_login = "removal_admin_e2e"
    removal_household_id = seed_isolated_owner_household(inherited, register, removal_owner_login)
    removal_owner_id = psql_admin(inherited, f"SELECT id::text FROM user_accounts WHERE login='{removal_owner_login}'")
    if not UUID_PATTERN.fullmatch(removal_owner_id):
        raise RuntimeError("membership removal owner did not return a user UUID")
    psql_admin(inherited, f"INSERT INTO instance_admins(user_id,granted_at,grant_source) VALUES('{removal_owner_id}',now(),'cli')")
    env["E2E_MEMBERSHIP_REMOVAL_HOUSEHOLD_ID"] = removal_household_id
    env["E2E_MEMBERSHIP_REMOVAL_OWNER_LOGIN"] = removal_owner_login
    register(removal_owner_login)
    # n25: a household administrator invites a new account, the two seeded existing accounts and an OIDC first login
    # into this household; verify_suite_fixtures checks the existing accounts' memberships against it. The short login
    # also names the household.
    join_admin_login = "join_admin_e2e"
    env["E2E_INVITATION_JOIN_HOUSEHOLD_ID"] = seed_isolated_owner_household(inherited, register, join_admin_login)
    env["E2E_INVITATION_JOIN_ADMIN_LOGIN"] = join_admin_login
    register(join_admin_login)
    # n32 (journey 17): an owner whose account the runner links to its own test-IdP subject (link_oidc_identity, once
    # the issuer is known), so the consent page's provider sign-in needs no journey step to have linked it. The short
    # login also names the household.
    mcp_journey_login = "mcp_journey_e2e"
    env["E2E_MCP_JOURNEY_HOUSEHOLD_ID"] = seed_isolated_owner_household(inherited, register, mcp_journey_login)
    env["E2E_MCP_JOURNEY_OWNER_LOGIN"] = mcp_journey_login
    env["E2E_MCP_JOURNEY_OIDC_SUBJECT"] = "mcp-journey-subject"
    register(mcp_journey_login)
    # n34b: the runner links this account to the test issuer with a verified email once the issuer is known.
    env["E2E_EMAIL_SIGN_IN_ADDRESS"] = "sign-in.reader@example.test"
    return env


def verify_suite_fixtures(inherited: dict[str, str], fixture_env: dict[str, str], checks: tuple[str, ...]) -> None:
    """Assert persisted fixture state after a group's suite. The foreign-household and large-paging checks run in every
    group, because every group seeds both fixtures. `existing` runs only in the group whose specs write that fixture
    state (see GROUPS in e2e-native-runner.py). Cleanup is owned by large_paging_household_cleanup."""
    assert_foreign_seed_unchanged(
        inherited, fixture_env["E2E_FOREIGN_HOUSEHOLD_ID"],
        fixture_env["E2E_FOREIGN_SUBJECT_ID"], fixture_env["E2E_FOREIGN_ITEM_ID"],
    )
    assert_large_paging_household(
        inherited, fixture_env["E2E_LARGE_HOUSEHOLD_ID"], fixture_env["E2E_LARGE_OWNER_LOGIN"]
    )
    if "existing" in checks:
        assert_existing_invitation_accounts(
            inherited, fixture_env["E2E_CONFLICT_HOUSEHOLD_ID"],
            fixture_env["E2E_INVITATION_JOIN_HOUSEHOLD_ID"], fixture_env["E2E_INVITATION_JOIN_ADMIN_LOGIN"],
        )
