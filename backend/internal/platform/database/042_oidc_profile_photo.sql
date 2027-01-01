-- +goose Up
-- #939: the SSO profile photo. The OIDC picture claim is stored as a URL only;
-- no image bytes are stored and sign-in performs no photo network I/O. The
-- server fetches the URL on demand (GET /api/v1/users/{userId}/photo).
--
-- picture_revision is an opaque value that the application generates on every
-- sign-in that carries a picture. Clients append it to the photo URL, so a
-- changed picture is never served from a stale cache entry. Both columns are
-- NULL together: no picture means neither a URL nor a revision.
ALTER TABLE oidc_identities
 ADD COLUMN picture_url text COLLATE "C" NULL
  CHECK (picture_url IS NULL OR octet_length(picture_url) BETWEEN 1 AND 2048),
 ADD COLUMN picture_revision text COLLATE "C" NULL
  CHECK (picture_revision IS NULL OR picture_revision ~ '^[0-9a-f]{32}$'),
 ADD CONSTRAINT oidc_identities_picture_pair CHECK ((picture_url IS NULL) = (picture_revision IS NULL));
-- The runtime role refreshes only these two columns; identity rows are
-- otherwise immutable after insert.
GRANT UPDATE (picture_url, picture_revision) ON oidc_identities TO tendo;

-- A first-login continuation carries the picture of the sign-in that created
-- it, so the account created or linked from it receives the same photo state.
ALTER TABLE oidc_pending_logins
 ADD COLUMN picture_url text COLLATE "C" NULL
  CHECK (picture_url IS NULL OR octet_length(picture_url) BETWEEN 1 AND 2048),
 ADD COLUMN picture_revision text COLLATE "C" NULL
  CHECK (picture_revision IS NULL OR picture_revision ~ '^[0-9a-f]{32}$'),
 ADD CONSTRAINT oidc_pending_logins_picture_pair CHECK ((picture_url IS NULL) = (picture_revision IS NULL));

-- +goose Down
-- Lossy by necessity: stored picture URLs and revisions are dropped. Clients
-- fall back to initials until the next sign-in that carries a picture.
ALTER TABLE oidc_pending_logins
 DROP CONSTRAINT oidc_pending_logins_picture_pair,
 DROP COLUMN picture_revision,
 DROP COLUMN picture_url;
REVOKE UPDATE (picture_url, picture_revision) ON oidc_identities FROM tendo;
ALTER TABLE oidc_identities
 DROP CONSTRAINT oidc_identities_picture_pair,
 DROP COLUMN picture_revision,
 DROP COLUMN picture_url;
