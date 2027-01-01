# Sign in with an identity provider (OIDC)

Tendo can offer sign-in through one OpenID Connect (OIDC) provider, such as Pocket ID. Signing in with a Tendo password keeps working and does not depend on the provider.

A provider sign-in never makes anyone an administrator and never adds anyone to a household. People still need an invitation link, or, while public self-registration is off, a direct add by a household administrator (ADR 0029). A directly added account is marked and cannot be used for a password reset through that membership alone.

## Before you start

You need:

- Tendo at its final address, with `TENDO_PUBLIC_URL` set. If that address uses `https://`, the provider must use `https://` too;
- a provider that the Tendo server can reach over the network;
- permission to create a client at the provider.

Run every command from the directory that holds Tendo's `compose.yaml` and `.env`.

## Pocket ID setup

The example uses Pocket ID at `https://id.example.com` and Tendo at `https://tendo.example.com`. Menu names can differ between Pocket ID versions.

1. In Pocket ID, open **OIDC Clients** and add a client named `Tendo`.
2. Set the callback URL to exactly `https://tendo.example.com/api/v1/auth/oidc/callback`. Leave the client confidential, not public. PKCE may stay on.
3. Save, and copy the client ID and the client secret.
4. In Pocket ID, require verified email addresses. Tendo ignores an address that is not verified.
5. Add these lines to Tendo's `.env`. All four are needed:

   ```text
   TENDO_OIDC_ISSUER=https://id.example.com
   TENDO_OIDC_CLIENT_ID=<client ID>
   TENDO_OIDC_CLIENT_SECRET=<client secret>
   TENDO_OIDC_DISPLAY_NAME=Pocket ID
   ```

6. Continue with [Apply and check](#apply-and-check).

## Set up any provider

Create a client at the provider with these properties:

| Property | Value |
| --- | --- |
| Client type | Confidential, with a client secret |
| Flow | Authorization code |
| Callback (redirect) URL | `TENDO_PUBLIC_URL` followed by `/api/v1/auth/oidc/callback`, exactly, including the port if there is one |
| Scopes | `openid`, `profile` and `email` |
| ID token signature | RS, PS or ES with 256, 384 or 512, or EdDSA. RSA keys need at least 2048 bits. `HS*` and `none` are refused. |

Then set the four `TENDO_OIDC_*` lines shown above. `TENDO_OIDC_ISSUER` must be identical to the `issuer` value in the provider's `/.well-known/openid-configuration`: if that value ends with `/`, yours must too, and if it does not, leave it out. Do not add the `/.well-known/…` part itself.

Tendo reads the email address from the ID token, and only if `email_verified` is the JSON value `true`. It does not ask the userinfo endpoint. Without a verified address people can still sign in, but Tendo cannot recognize their existing account by itself.

## Apply and check

1. Recreate the app:

   ```sh
   docker compose up -d --wait
   ```

   If it does not become healthy, `docker compose logs --tail 20 app` names the wrong setting.

2. Check that OIDC is on:

   ```sh
   curl -sS https://tendo.example.com/api/v1/auth/oidc
   ```

   It prints `"enabled":true` and your display name. Tendo contacts the provider only at the first sign-in, so this does not prove that the provider works.

3. Open Tendo in a private browser window and select **Sign in with Pocket ID**. After you approve the request, Tendo signs you in or shows **Finish signing in**.
4. If you already have a Tendo account, select **Use my existing account** and enter your Tendo username and password. Everyone with a password does this once.

To turn OIDC off, clear **all** `TENDO_OIDC_*` lines and recreate the app. People without a Tendo password then cannot sign in.

## Keep the client secret in a file

To keep the client secret out of `.env`:

1. Write it to a file. `read` does not show what you paste:

   ```sh
   mkdir -p -m 700 secrets
   read -rs OIDC_SECRET
   printf '%s' "$OIDC_SECRET" > secrets/oidc_client_secret
   chmod 444 secrets/oidc_client_secret
   unset OIDC_SECRET
   ```

   Use `printf '%s'`, not `echo`: a line break at the end becomes part of the secret, and the provider refuses it.

2. Mount the file in `compose.override.yaml`. If you already have that file, add only the volume line to its `app` service:

   ```yaml
   services:
     app:
       volumes:
         - ./secrets/oidc_client_secret:/run/secrets/oidc_client_secret:ro
   ```

   If `.env` sets `COMPOSE_FILE`, that line must [include `compose.override.yaml`](configuration.md#combine-overlays).

3. In `.env`, set the path and leave the other line empty:

   ```text
   TENDO_OIDC_CLIENT_SECRET=
   TENDO_OIDC_CLIENT_SECRET_FILE=/run/secrets/oidc_client_secret
   ```

4. Recreate the app and test a sign-in as in [Apply and check](#apply-and-check).

## How accounts are matched

Tendo remembers the provider's permanent ID for each person, not the email address.

| At sign-in | Result |
| --- | --- |
| The provider sign-in is already connected | Signs in to that account, even if the email address has changed. |
| New sign-in; exactly one account has this verified address from the same provider, and no other sign-in from this provider | Connects to that account and signs in. |
| The same, but that account already has another sign-in from this provider | Refused. Nothing is connected or created. This protects an account when an address is given to a new person. |
| Anything else | Shows **Finish signing in**: confirm an existing account with its Tendo password, or create a new one. |

- An address is stored only after the provider verified it. Administrators cannot enter or change it.
- If you change to another provider, everyone confirms their account with their Tendo password once. People without a password cannot do that, so plan the change with them.
- **Finish signing in** lasts 10 minutes, works only in the same browser, and ends after 5 wrong passwords.
- The client must allow the `profile` scope. Tendo reads the profile claims (`given_name`, `family_name`, `name`, `preferred_username`) from the verified ID token only; it makes no userinfo call. A new account's username is derived from them, in this order: `given_name` and `family_name` together, else `name`, else a non-email `preferred_username`. If a source is missing or unusable, Tendo tries the next one. When no source gives a usable name, Tendo generates one (`member-xxxxxxxx`). If the derived username is already taken, Tendo adds a number (`anna.novak2`). The username is chosen once, when the account is created, and later sign-ins never change it. An instance administrator can change a generated username that is unclear under **Accounts** in the Admin center, **Change username**, if the account has no Tendo password. The account keeps its sign-in and memberships.
- **Profile photo.** If the provider puts an `https` URL in the `picture` claim of the ID token, Tendo shows that photo as the account's avatar. An `http` URL is used only when `TENDO_PUBLIC_URL` is itself `http`. Tendo stores only the URL and fetches the image on demand, so sign-in never waits for the provider's image host. The server connects to the host named in the picture URL, which may differ from the provider's host. A missing, invalid or oversize claim, or an image that cannot be fetched, shows initials instead and never blocks sign-in. Fetches have a 5 s timeout and a 1 MiB limit, send no credentials, and refuse non-public addresses, except the configured issuer origin, which may be any address. The photo is visible to the account and its household co-members only; instance administrators get no extra access to it.
- A new account has no password and no household. Its owner signs in only through the provider.
- Someone who created a new account by mistake can select **Connect to my existing account**, as long as the new account has no household.

The steps for people are in [Your account and sign-in](../user/account.md#sign-in-with-an-identity-provider). To give someone new access, [send an invitation link](../user/household-members.md); on it they can select **Continue with Pocket ID**. For scripts, see the [API conventions](../development/api.md) and `api/openapi.yaml`.

## Troubleshooting

After changing a setting, run `docker compose up -d --wait`.

### The app does not start

`docker compose logs --tail 20 app` shows one of these messages:

| Message | Fix |
| --- | --- |
| `TENDO_OIDC_DISPLAY_NAME must be printable and at most 80 bytes` | Set a name, for example `Pocket ID`. The published `compose.yaml` passes an empty value when the line is missing, and Tendo refuses it. |
| `OIDC settings require TENDO_OIDC_ISSUER` | Set the issuer, or clear all other `TENDO_OIDC_*` lines. |
| `TENDO_OIDC_ISSUER must be an absolute HTTP(S) URL…` | Use the plain issuer address, without user name, query or fragment. |
| `TENDO_OIDC_ISSUER scheme is incompatible with TENDO_PUBLIC_URL` | With an `https://` public address, the issuer must use `https://` too. |
| `TENDO_OIDC_CLIENT_ID is required…` or `OIDC client secret is required…` | Set the missing value. |
| `set only one of TENDO_OIDC_CLIENT_SECRET and TENDO_OIDC_CLIENT_SECRET_FILE` | Clear one of them. |
| `TENDO_OIDC_CLIENT_SECRET_FILE must be readable and nonempty` | Check the mount in `compose.override.yaml`, that `COMPOSE_FILE` includes it, and that the file has mode `444`. |

### Sign-in does not work

| What you see | Check and fix |
| --- | --- |
| No **Sign in with …** button | `/api/v1/auth/oidc` reports `"enabled":false`. Set `TENDO_OIDC_ISSUER` and recreate the app. |
| Tendo says the provider can't be reached (`oidc_unavailable`) | Open `<issuer>/.well-known/openid-configuration` from the Tendo server with `curl`. Its `issuer` value must equal `TENDO_OIDC_ISSUER` exactly, including a final `/`. Check DNS and firewall, and that the certificate is publicly trusted. |
| The provider reports a wrong redirect URI | Register `TENDO_PUBLIC_URL` followed by `/api/v1/auth/oidc/callback`, with the same scheme, host and port. |
| "The sign-in couldn’t be confirmed" (`authentication_failed`) | Check the client ID and secret, that a secret file has no line break at the end, that the clocks of both servers are right, and that the provider signs with a supported key. RSA keys below 2048 bits are refused. |
| **Finish signing in** appears although the person has an account | Expected the first time. They select **Use my existing account** and enter their Tendo username and password. |
| "That username or password isn’t right." on **Finish signing in** | Enter the Tendo password, not the provider's. |
| **Finish signing in** says the attempt expired | Start again with **Sign in with …**. |
| The sign-in can't be connected automatically (`identity_conflict`) | The address belongs to an account that already has another sign-in from this provider. The owner signs in with their Tendo password. If the address was given to a new person, correct it at the provider or send that person an invitation link. A connected sign-in cannot be disconnected. |
| No email address is ever stored | The provider must send `email` with `email_verified` as `true`, not as the text `"true"`. |

### Someone joined a household with the wrong new account

Tendo does not merge accounts. An instance administrator can also delete the unwanted account under **Accounts** in the Admin center. That frees the provider sign-in: at the next sign-in the person selects **Use my existing account**. If their older account is not in the household, invite it. Only [removing the membership](../user/household-members.md#remove-someone-or-leave-the-household) is not enough, because the provider sign-in still opens the unwanted account.
