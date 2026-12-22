-- +goose Up
-- #841: email notification preferences and the verified notification address.
--
-- The notification address is a separate value from the sign-in account email
-- (user_accounts.email). It is proven by a one-time code sent to that address
-- and is never written to user_accounts, oidc_identities or any sign-in path.
-- Reminder scheduling and digest sending are out of scope here (#842).
--
-- Address is deliberately NOT unique: a unique index would turn the
-- notification address into an enumeration oracle for other accounts.

-- One row per account that has saved preferences. A missing row reads as the
-- defaults (disabled, no advance reminder, English, no address) at version 1.
CREATE TABLE email_notification_settings (
 user_id uuid PRIMARY KEY REFERENCES user_accounts(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false,
 advance_reminder boolean NOT NULL DEFAULT false,
 language text NOT NULL DEFAULT 'en' CHECK (language IN ('en','cs')),
 address text COLLATE "C" NULL,
 address_verified_at timestamptz NULL,
 version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT email_notification_address_all_or_none CHECK (
   (address IS NULL AND address_verified_at IS NULL)
   OR (address IS NOT NULL AND address_verified_at IS NOT NULL)
 ),
 -- Structural invariants only: the canonical form is owned by the Go function.
 CONSTRAINT email_notification_address_canonical CHECK (
   address IS NULL OR (
     address = btrim(address)
     AND position('@' in address) > 1
     AND split_part(address,'@',2) = lower(split_part(address,'@',2))
     AND octet_length(address) <= 254
   )
 )
);

-- A pending verification challenge for one account. Only the digest of the
-- code is stored; the code itself is shown to the address owner by mail only.
-- A new challenge replaces the previous one (primary key on user_id).
CREATE TABLE email_notification_verifications (
 user_id uuid PRIMARY KEY REFERENCES user_accounts(id) ON DELETE CASCADE,
 address text COLLATE "C" NOT NULL CHECK (
   address = btrim(address)
   AND position('@' in address) > 1
   AND split_part(address,'@',2) = lower(split_part(address,'@',2))
   AND octet_length(address) <= 254
 ),
 code_hash bytea NOT NULL CHECK (octet_length(code_hash) = 32),
 created_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL CHECK (expires_at > created_at AND expires_at <= created_at + interval '15 minutes'),
 attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5)
);
CREATE INDEX email_notification_verifications_expires_at_idx ON email_notification_verifications(expires_at);

-- The runtime role reads and writes both tables, but cannot change the
-- account identity columns (those stay owned by the sign-in code paths).
REVOKE ALL ON email_notification_settings FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON email_notification_settings TO tendo;
GRANT UPDATE (enabled, advance_reminder, language, address, address_verified_at, version, updated_at) ON email_notification_settings TO tendo;

REVOKE ALL ON email_notification_verifications FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON email_notification_verifications TO tendo;
GRANT UPDATE (address, code_hash, created_at, expires_at, attempts) ON email_notification_verifications TO tendo;

-- +goose Down
-- Lossy by necessity: this drops every saved notification preference and every
-- verified notification address, plus any pending verification challenge.
-- Sign-in email addresses are unaffected. Restore a pre-downgrade backup if the
-- saved preferences matter.
REVOKE ALL ON email_notification_verifications FROM tendo;
DROP TABLE email_notification_verifications;
REVOKE ALL ON email_notification_settings FROM tendo;
DROP TABLE email_notification_settings;
