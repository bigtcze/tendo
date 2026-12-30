# Frontend development

The web UI is a React 19, TypeScript, Vite and Tailwind CSS single-page app in `frontend/`. In production the built files are embedded in the Go binary. See [ADR 0003](../adr/0003-ui-foundation.md) for the reasoning.

The UI covers first-run onboarding, sign-in and the signed-in household screens. The feature folders under `frontend/src/features` are `admin`, `auth`, `home`, `installation`, `items`, `mcp`, `members`, `notifications` and `subjects`.

## Prerequisites

- Node.js and npm, at the versions in `frontend/package.json` and `mise.toml`. See [install the pinned toolchain](testing.md#install-the-pinned-toolchain).
- Docker Engine with the Compose plugin, for the backend.
- For the browser suite, the Playwright browsers for the locked `@playwright/test` version. See [complete pre-PR gate](testing.md#complete-pre-pr-gate).

## Run locally

1. Start the backend from the repository root, with `TENDO_PUBLIC_URL=http://localhost:8080` in `.env`. See [runtime development](runtime.md).

   ```sh
   docker compose -f compose.yaml -f deploy/compose.build.yaml up -d --build
   ```

2. To try onboarding, set `TENDO_SETUP_TOKEN` as described in [install](../admin/install.md).
3. Start the dev server:

   ```sh
   cd frontend
   npm ci
   npm run dev
   ```

Vite proxies `/api` and `/health` to `http://localhost:8080`. It rewrites the `Origin` header to that address, because the backend requires `Origin` to equal `TENDO_PUBLIC_URL`. If the backend runs elsewhere, change `backend` in `frontend/vite.config.ts` and set `TENDO_PUBLIC_URL` to match.

## Structure

- `src/app`: shell, layout and top-level status screens.
- `src/features/<feature>`: one folder per feature, with its screens and API calls.
- `src/components/ui`: shared primitives copied from shadcn/ui (MIT). Every select goes through `Select`. It keeps the native `<select>` but draws the app's stroke chevron in place of the platform arrow. `selectUsage.test.ts` rejects a raw `<select>` elsewhere, and visual captures assert the chevron.
- `src/fonts.css`: self-hosted Inter Variable faces. The version is in `frontend/package.json`. Licence: SIL OFL 1.1. Latin and latin-ext subsets only, no CDN.
- `public/fonts/INTER-OFL-LICENSE.txt`: the canonical OFL text. It is copied into the production build at `/fonts/INTER-OFL-LICENSE.txt`.
- `public/favicon.svg`, `public/favicon.ico`, `public/apple-touch-icon.png`, `public/icon-192.png`, `public/icon-512.png`, `public/manifest.webmanifest`: the brand tile and app icons linked from `index.html`.
- `src/i18n`: i18next setup, the language provider and the bundled catalogs in `locales/` (`en.json`, `cs.json`).
- `src/lib`: the API client and small helpers.
- `src/test`: test setup and the fake server used by tests.

## Server state

Server reads use TanStack Query. The version is in `frontend/package.json`.

### Query client scope

- `SignedInQueryProvider` in `src/lib/queryClient.tsx` creates the client once per signed-in account and default household. `SignedInApp` keys it by `userId:householdId`.
- When that scope ends, the provider clears the client. That removes every query and cancels its in-flight fetch, so no response read for one account or household reaches the next.
- Nothing is persisted.
- Query keys include the account (`userId`) and the household, or `'installation'` for installation-wide reads. Examples: `householdReadKey` in `HouseholdData.tsx`, `householdsQueryKey` in `useHouseholdList.ts`, and `['account', userId, 'household', householdId, 'items', 'members']` for Home's members.
- Account-only reads, such as `['account', viewerId, 'own-grants', 'connected-apps']`, carry no household. They are safe because the client is scoped per account and household.

### Defaults and why

- `retry: false` for queries and mutations. Each screen shows its own explicit error and "Try again". A mutation is never retried automatically, because the server may already have applied it. ETags, `If-Match` and idempotency keys guard writes.
- `staleTime: 0`, with no refetch on window focus or reconnect. A read happens when a screen or panel asks for it.
- A signed-out response (`401`) throws `SignedOutError`. The query keeps its last data. The owning hook ends the session once through `useSignedOutOnError` in `queryClient.tsx`, so the shell does not blank before sign-out.
- Reads take the request's `AbortSignal` where the client supports it (`api.GET(..., { signal })`). A query aborts its fetch when its last observer goes away or its key changes. Leaving a screen or switching household drops the answer without a manual cancel.

### Which primitive to use

Prefer the native TanStack primitives:

- **`useQuery`** for the data a screen or panel shows: the household read, Home's and the subject editor's members, the All items facets, and an installation household's record.
  - Data, loading and error come from the query. A reload is `refetch()`. A write that returns the new resource adopts it with `setQueryData`.
  - A key that names its parameters reads again when they change. For example, the subject editor's members carry the editor's subject and version. `keepPreviousData` keeps labels on screen meanwhile, and `isPlaceholderData` says the answer is not the current one yet.
- **`useInfiniteQuery`** for append-style "Show more" lists: the top-bar household list and `useShowMoreList` (Connected apps, the AI apps change log).
  - A reload re-reads only the first page (`FIRST_PAGE_ONLY`, `pages: 1`) and replaces the appended pages with it. The refetch cancels a Show more on its way.
  - A local removal cancels and reverts a fetch on its way before it edits the pages.

### `useScopedReads` for multi-step flows

`useScopedReads` (`src/app/useScopedReads.ts`) is for imperative multi-step flows. Each step is driven by an event handler or a walk, and its answer must be dropped on its own. It covers:

- the Previous and Next pagers, with step-back recovery (`useCursorList`, subjects, members, invitations, item history, the account directory);
- Home and All items, with their stale-cursor restart and request budget;
- the members discovery walk;
- Add item and item detail, with their write gates;
- subject label batching;
- the versioned settings forms (`useVersionedForm`), whose draft and version are read and saved together.

It is a thin wrapper over TanStack's `fetchQuery` and `cancelQueries`. It is not a separate cache. Each read is one `fetchQuery` under `[...scope, part, sequence]`, and `cancel(part)` is one `cancelQueries` on `[...scope, part]`. Each read gets its own sequence number, so a cancelled read always rejects and a later read is always a new request. Callers read the answer through `answerUnlessCancelled`, which resolves to `undefined` for a cancelled read.

A part can carry the parameters it was read for, such as `['page', query]` for All items or `['page', needle]` for the account directory. A result for one filter or search is never taken for another.

Move a flow to `useQuery` when its reads become "the data for this screen". Do not wrap one-shot or write-driven flows in a query only to use the library.

### Writes and login

- A save is a write. It is never retried automatically, is never given a read's signal, and keeps the version it was read at (`If-Match`).
- An administrator's pre-write read feeds the following `If-Match`. Examples: the membership read before a role change or removal, and the household read before an update or deletion. That read stays uncancelled and passes no signal, so the write it precedes always has its version.
- Login, OIDC, onboarding, password reset, invite accept, connect consent and session fetch stay outside the query layer. Their state is one-time or pre-session, so a cache would only replay it.

## Localization

Every user-visible string lives in `src/i18n/locales`. Add each new key to both `en.json` and `cs.json`. Read it with `useTranslation()` and `t('key', { name })`. Placeholders use the i18next form `{{name}}`.

- **Plurals** use the base name with i18next suffixes (`_one`, `_few`, `_many`, `_other`). Czech uses all four. English uses `_one` and `_other`.
- **Language** comes from the saved choice, otherwise from the browser language. Users switch it in the footer.
- **Keys** are flat. `keySeparator` and `nsSeparator` are off, so dots are part of the key name.

### What the checks catch

`npm run i18n:check` (run by `npm run check`) runs `i18next-cli lint`, then `status` for `en` and `cs`, then `i18next-cli types --ci`.

- `status` (`en` and `cs`) reports a key read in code with a literal name that a catalog lacks, and the plural categories such a key lacks. It only sees keys read literally, so it does not report a catalog-wide gap, such as a key that a locale lacks and no code reads.
- `lint` reports a literal `t()` call whose params do not match the placeholders of its key (`checkInterpolationParams`). For literal keys, it also reports a value whose `{{placeholders}}` differ from English (`checkTranslationPlaceholders`).
- `tsc` rejects a `t()` key that is not in the English catalog. It checks the params of literal keys and of keys chosen at runtime (`KeyedMessage` for notices, `Fill` for markers), per key. A wrong or missing value name is a compile error.
- `i18next-cli types --ci` fails when `src/i18n/resources.d.ts` is out of date with the English catalog.
- Vitest (`src/i18n/i18n.test.ts`) checks catalog-wide base-key parity between `en` and `cs`, and that no value is empty. It also checks that each locale's per-form `{{placeholders}}` match English. Its CLDR test requires every plural form each locale's categories need, for every plural family, whether or not code reads it literally.

`status` and `lint` check only keys resolved statically. Catalog-wide gaps are caught by the Vitest tests, not by `status`. A dynamic key (`t(variable)`, `` t(`prefix.${x}`) ``) is not linted. Keep call sites literal, or pass a runtime key through `translateKey` or `<Fill>` so `tsc` checks it. Configuration lives in `frontend/i18next.config.ts`. There is no ignore list, so fix a gap in the catalog or the code.

### Typed keys

- `src/i18n/resources.d.ts` is a literal type of the English catalog, written by `i18next-cli types`. Do not edit it by hand. After any change to `src/i18n/locales/en.json`, run `npx i18next-cli types` from `frontend/` and commit the result.
- `src/i18n/i18next.d.ts` is the one hand-written `CustomTypeOptions` source. Keep it minimal.
- `src/i18n/index.tsx` defines two key types:
  - `PlainKey` is a key with no placeholder, for labels, statuses and failure maps.
  - `KeyedMessage` is a key with its params, checked per key.
  - A key with placeholders takes `KeyedMessage` or a narrower literal union, not `PlainKey`. A placeholder key in a `PlainKey` position fails `tsc`.
- i18next-cli also reads keys from comments. A comment must not contain a literal `t('…')` example. Write the key name without the call form, or describe it in prose.

## API types

The client in `src/lib/api.ts` is typed from `api/generated/api.d.ts`. Do not write API types by hand. After changing `api/openapi.yaml`, run `npm run generate` in `api/` and commit the generated output. The Docker build copies `api/generated/` into the frontend stage.

## Brand assets

`public/favicon.svg` is the only drawn source. It is the accent rounded-square tile with the house glyph from `src/app/BrandMark.tsx`.

- It has a `prefers-color-scheme: dark` rule, so the tab icon follows the browser theme.
- It uses the accent and on-accent values from `src/designTokens.ts`. A test fails if the drawn colours and the tokens drift apart.
- `index.html` links it with the Apple touch icon and the web app manifest. The manifest link carries `crossorigin="use-credentials"`, so the browser's manifest fetch includes same-origin cookies behind authenticating reverse proxies.
- The manifest declares `display: browser`. Tendo is an ordinary web app, not an installable standalone app. It registers no service worker.

### PNG icons

Export the PNG icons from the SVG with `rsvg-convert` (librsvg), from `frontend/`. It is a host tool that `mise` does not pin, so you need it only when you regenerate the PNGs.

```sh
rsvg-convert -w 180 -h 180 -b '#245BB5' -o public/apple-touch-icon.png public/favicon.svg
rsvg-convert -w 192 -h 192 -b '#245BB5' -o public/icon-192.png public/favicon.svg
rsvg-convert -w 512 -h 512 -b '#245BB5' -o public/icon-512.png public/favicon.svg
```

`-b` paints the light tile colour behind the rounded corners. Apple touch icons and the manifest icons must be opaque, and `rsvg-convert` ignores the dark media rule.

### `favicon.ico`

`public/favicon.ico` is the raster fallback. It is for browsers without SVG favicon support, and for the browser's own `/favicon.ico` request. It holds 16, 32 and 48 px PNG exports of the same SVG, with transparent corners and the light variant.

`index.html` links it first, with `sizes="32x32"`, and the typed SVG last. Browsers that support SVG favicons choose the SVG.

```sh
tmp=$(mktemp -d)
for n in 16 32 48; do rsvg-convert -w $n -h $n -o "$tmp/favicon-$n.png" public/favicon.svg; done
TMP_DIR="$tmp" python3 - <<'PY'
import os, struct
tmp = os.environ['TMP_DIR']
sizes = [16, 32, 48]
images = [open(os.path.join(tmp, f'favicon-{n}.png'), 'rb').read() for n in sizes]
out, offset = struct.pack('<HHH', 0, 1, len(images)), 6 + 16 * len(images)
for n, data in zip(sizes, images):
    out += struct.pack('<BBBBHHII', n, n, 0, 0, 1, 32, len(data), offset)
    offset += len(data)
open('public/favicon.ico', 'wb').write(out + b''.join(images))
PY
```

### Browser chrome colour

The `theme-color` tint comes from two tagged `<meta>` tags in `index.html`, with `data-scheme="light"` and `data-scheme="dark"`. They use the paper token colours.

- With System, the tint follows the device through `prefers-color-scheme`.
- An explicit Light or Dark choice keeps only its own meta. It uses `media="all"` and the other is `"not all"`.
- `public/theme-boot.js` applies this before first paint. `src/theme/theme.ts` applies it on every Appearance change.

## Checks

From `frontend/`:

```sh
npm run check
```

The moderate-level `npm audit` runs as part of `mise run audit` (see [testing](testing.md)), not here.

`npm run check` runs these steps in order:

1. `lint`
2. `typecheck`
3. `i18n:check` (see [localization](#localization))
4. `test`: unit tests only; `npm run check` does not measure coverage (see [test coverage](testing.md#test-coverage))
5. `build`

To run one step while debugging, use `lint`, `typecheck`, `i18n:check`, `test`, `test:coverage` or `build`.

## End-to-end tests

From the repository root, after `npm ci` in `frontend/`, run:

```sh
bash scripts/e2e-smoke.sh
```

What the run does:

- It builds the production frontend assets and the native Go app and provider binaries.
- It runs Playwright against the embedded production UI and real PostgreSQL, with the locally installed browser.
- It does not use Docker or Vite's dev server.

Time handling:

- The clock is a fixed test clock. Midnight-boundary checks use test-clock dates, so they do not wait for real midnight.
- The app is stopped and restarted across a midnight boundary on the same database. A one-off item is checked before and after.
- Specs do wait in real time. They wait out the sign-in and invitation throttles, which admit a limited number of attempts per minute. See [native suite rules](testing.md#native-suite-invocations).

Coverage:

- onboarding, sign-in, households and members;
- items and recurrence;
- OIDC;
- accessibility and authorization boundaries.

Artifacts go to a unique `frontend/test-results/native-*` directory. For the group layout, the browser install and the failure artifacts, see [native suite invocations](testing.md#native-suite-invocations) and [CI E2E failure artifacts](testing.md#ci-e2e-failure-artifacts).

## Production build

`npm run build` writes to `backend/internal/platform/webui/dist`, which the Go binary embeds with `//go:embed`. A committed placeholder keeps `go build` working without a frontend build.

The `Dockerfile` has a Node stage that runs the build and a Go stage that copies the output in. `docker compose -f compose.yaml -f deploy/compose.build.yaml up --build` produces one image.

### Serving rules

- Go serves `index.html` for app routes with a strict same-origin Content-Security-Policy: no inline scripts or styles. It also sends `X-Frame-Options: DENY`.
- Hashed files under `/assets/` are served with immutable caching.
- Self-hosted woff2 fonts are served as `font/woff2`, so browsers accept them under `font-src 'self'`.
- Unknown `/api` and `/health` paths still return `application/problem+json`.
- App routes whose last path segment contains a dot are treated as files and return 404 instead of `index.html`. Client routes must not end in a file-like segment.

## Client routing

Routing uses React Router in declarative mode.

- `App` mounts one `BrowserRouter`.
- The routes are declared in `frontend/src/app/routes.ts`. `routeForPath` matches the address with `matchRoutes`.
- Screens read the current address with `useLocation`.
- In-app links and programmatic moves go through the router: `Link`, `NavLink` and `useNavigate`. Browser Back, Forward and reloads work without the app writing `history` entries or listening for `popstate`.

### Full-page loads

Some moves are full-page loads outside the router. Each one resets all state.

- Signed-out Home: `window.location.assign('/')` in `SignedOutApp.tsx`.
- Plain links on the invitation screen (Home): `frontend/src/features/members/InviteScreen.tsx`.
- Invalid reset-link screen (Home or Sign in): `frontend/src/features/auth/ResetPasswordScreen.tsx`.
- OIDC continue screen (reload): `frontend/src/features/auth/OidcContinueScreen.tsx`.
- Redirects to another origin, such as the identity provider or an MCP client's redirect URI: `browserNavigation` in `frontend/src/features/auth/oidcApi.ts`.

### Address and history

- Item Back goes to the list address the item was opened from. If no list entry sits behind the item, as in a fresh tab, it uses `history.length` (read-only) to decide.
- The All items filters, search, page and previous-page cursor stack live in the address (`search`) and in the entry's router state (`allItemsCursors`).
- Filter and page changes replace the current entry. Opening All items or an item adds one.

### One-time secrets in the address

The password-reset token and the invitation token are in the URL fragment, so they never reach the server. The app does three things with them:

- It keeps the token in memory, from `usePasswordResetVisit` and `useInviteVisit`.
- It removes the fragment from the address bar, so the token is no longer shown.
- A history entry for an invitation carries only a per-visit id, never the token.

A reload of a password-reset link therefore shows the missing-link state. It does not retry a secret that was already read.

The OIDC callback is different. The server handles it, keeps the pending and session tokens in HttpOnly cookies, and redirects to a fixed route. Any fragment on that route is a fixed code, never a secret:

- `/login#oidcError=…`: `useOidcOutcome` reads the error code. An unknown code shows a generic message.
- `/login#oidc=continue`: `useOidcEntry` opens the step that finishes the sign-in.
- `/#oidcNotice=…`: `useOidcEntry` shows the invitation notice and removes the fragment.

`useOidcOutcome` removes any fragment from `/login` and `/account`. On `/account` it does not read the fragment: only the deprecated linking API still redirects there.
