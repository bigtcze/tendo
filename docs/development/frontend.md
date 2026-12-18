# Frontend development

The web UI is a React 19, TypeScript, Vite, and Tailwind CSS single-page app in `frontend/`. In production it is embedded in the Go binary. See [ADR 0003](../adr/0003-ui-foundation.md) for the reasoning.

Today the UI shows first-run onboarding when setup has not been completed (setup code, household name, login, password, and a time zone pre-filled from the browser), a sign-in page, and, after sign-in, a home screen with the household name and an empty state. A "People and things" screen lets members add, rename, archive, and restore subjects through the subjects API. Household members can view members and owners can manage invitation links.

## Prerequisites

- Node.js 26.13.0 (22.22.2+ also supported) with npm
- Docker Engine with the Compose plugin (for the backend)
- Playwright 1.65.2 and matching Chromium browser for native E2E (see [development testing](testing.md))

## Run locally

Start the backend from the repository root with `TENDO_PUBLIC_URL=http://localhost:8080` in `.env` (see [runtime development](runtime.md)):

```sh
docker compose -f compose.yaml -f deploy/compose.build.yaml up -d --build
```

Set `TENDO_SETUP_TOKEN` as described in [install](../admin/install.md) if you want to try onboarding, then start the dev server:

```sh
cd frontend
npm ci
npm run dev
```

Vite proxies `/api` and `/health` to `http://localhost:8080` and rewrites the `Origin` header to that address, because the backend requires `Origin` to equal `TENDO_PUBLIC_URL`. If the backend runs elsewhere, change `backend` in `frontend/vite.config.ts` and set `TENDO_PUBLIC_URL` to match.

## Structure

- `src/app`: shell, layout, and top-level status screens
- `src/features/<feature>`: one folder per feature (`auth`, `home`, `subjects`, `members`) with its screens and API calls
- `src/components/ui`: shared primitives copied from shadcn/ui (MIT). Every select goes through `Select`, which keeps the native `<select>` but draws the app's stroke chevron in place of the platform arrow (`selectUsage.test.ts` rejects a raw `<select>` elsewhere, and visual captures assert the chevron)
- `src/fonts.css`: self-hosted Inter Variable faces (`@fontsource-variable/inter` 5.3.1, SIL OFL 1.1; latin + latin-ext, no CDN)
- `public/fonts/INTER-OFL-LICENSE.txt`: canonical OFL text, copied into the production build at `/fonts/INTER-OFL-LICENSE.txt`
- `public/favicon.svg`, `public/favicon.ico`, `public/apple-touch-icon.png`, `public/icon-192.png`, `public/icon-512.png`, `public/manifest.webmanifest`: the brand tile and app icons linked from `index.html`
- `src/i18n`: i18next setup, the language provider, and the bundled catalogs in `locales/` (`en.json`, `cs.json`)
- `src/lib`: the API client and small helpers
- `src/test`: test setup and the fake server used by tests

## Server state

Server reads that the shell shares use TanStack Query (`@tanstack/react-query`, pinned exactly). The client is created by `SignedInQueryProvider` in `src/lib/queryClient.tsx`, once per signed-in account and default household: `SignedInApp` keys it by `userId:householdId`. When that scope ends, the provider clears the client, which removes every query and cancels its in-flight fetch, so no response read for one account or household lands in the next. Nothing is persisted.

Defaults, and why:

- `retry: false` for queries and mutations. Every screen shows its own explicit error and "Try again"; a mutation is never retried automatically because the server may already have applied it (ETags, `If-Match` and idempotency keys remain the guard).
- `staleTime: 0`, and no refetch on window focus or reconnect. A read happens when a screen or panel asks for it, as it always has.
- A signed-out response (`401`) throws `SignedOutError`. The query keeps its last data and the owning hook ends the session once through `useSignedOutOnError` (in `queryClient.tsx`), so the shell never blanks before sign-out.
- Query keys include the account (`userId`) and the household (or `'installation'` for installation-wide reads), for example `householdReadKey` in `HouseholdData.tsx`, `householdsQueryKey` in `useHouseholdList.ts` and `['account', userId, 'household', householdId, 'items', 'members']` for Home's members. Account-only reads, such as the own-grants list `['account', viewerId, 'own-grants', 'connected-apps']`, carry no household: they are safe because the client itself is scoped per account and household.
- Reads take the request's `AbortSignal` where the client supports it (`api.GET(..., { signal })`). A query aborts its fetch when its last observer goes away or its key changes, so leaving a screen or switching household drops the answer on its way without a manual cancel.

Prefer the native primitives:

- `useQuery` for the data a screen or panel shows: the household read, Home's and the subject editor's members, the All items facets and an installation household's record. Data, loading and error come from the query; a reload is `refetch()`, and a write that returns the new resource adopts it with `setQueryData`. A key that names its parameters (the subject editor's members carry the editor's subject and version) reads again when they change; `keepPreviousData` keeps labels on screen meanwhile, and `isPlaceholderData` says the answer is not the current one yet.
- `useInfiniteQuery` for append-style "Show more" lists: the top-bar household list and `useShowMoreList` (Connected apps, the AI apps change log). A reload re-reads only the first page (`FIRST_PAGE_ONLY`, `pages: 1`) and replaces the appended pages with it; the refetch cancels a Show more on its way, and a local removal cancels and reverts a fetch on its way before it edits the pages.

`useScopedReads` (`src/app/useScopedReads.ts`) is kept for imperative multi-step flows, where each step is driven by an event handler or a walk and its answer must be dropped on its own: the Previous/Next pagers with step-back recovery (`useCursorList`, subjects, members, invitations, item history, the account directory), Home and All items with their stale-cursor restart and request budget, the members discovery walk, Add item, item detail with its write gates, subject labels batching and the versioned settings forms (`useVersionedForm`, whose draft and version are read and saved together). It is a thin wrapper over TanStack's `fetchQuery` and `cancelQueries`, not a separate cache: each read is one `fetchQuery` under `[...scope, part, sequence]`, and `cancel(part)` is one `cancelQueries` on `[...scope, part]`. Every read gets its own sequence number, so a cancelled read always rejects and a later read is always a new request. Callers read the answer through `answerUnlessCancelled`, which resolves to `undefined` for a cancelled read. A part can carry the parameters it was read for, for example `['page', query]` for All items and `['page', needle]` for the account directory, so a result for one filter or search is never taken for another. Move a flow to `useQuery` when its reads become "the data for this screen"; do not wrap one-shot or write-driven flows in a query only to use the library.

A save is a write: it is never retried automatically, is never given a read's signal, and keeps the version it was read at (`If-Match`). An administrator's pre-write read, the one whose ETag feeds the following `If-Match` (the membership read before a role change or removal, and the household read before a rename or deletion), stays uncancelled and passes no signal, so the write it precedes always has its version. Login, OIDC, onboarding, password reset, invite accept, connect consent, and session fetch stay outside the query layer. Their state is one-time or pre-session, so a cache would only replay it.

## Localization

Every user-visible string lives in `src/i18n/locales`. Add each new key to both `en.json` and `cs.json`, and read it with `useTranslation()` and `t('key', { name })`; placeholders use the i18next form `{{name}}`. Plurals are keyed by their base name with i18next suffixes (`_one`, `_few`, `_many`, `_other`); Czech uses all four, English uses `_one` and `_other`. The language comes from the saved choice, otherwise from the browser language, and can be switched in the footer. Keys are flat (`keySeparator` and `nsSeparator` are off), so dots are part of the key name.

`npm run i18n:check` (run by `npm run check`) runs `i18next-cli lint`, then `status` for `en` and `cs`, then `i18next-cli types --ci`. Together they catch:

Each check covers a different part of the catalogs:

- `status` (`en` and `cs`) reports a key read in code with a literal name that a catalog lacks, plus the plural categories that such a key lacks. It only sees keys read literally, so it does not report a catalog-wide gap, for example a key a locale lacks that no code reads.
- `lint` reports a literal `t()` call whose params do not match the placeholders of its key (`checkInterpolationParams`), and, for literal keys, a value whose `{{placeholders}}` differ from English (`checkTranslationPlaceholders`).
- `tsc` rejects a `t()` key that is not in the English catalog, and checks the params of literal keys and of keys chosen at runtime (`KeyedMessage` for notices, `Fill` for markers), per key. `tsc` checks each key's params against its generated type, so a wrong or missing value name is a compile error.
- `i18next-cli types --ci` fails when `src/i18n/resources.d.ts` is out of date with the English catalog.
- Vitest (`src/i18n/i18n.test.ts`) checks catalog-wide base-key parity between `en` and `cs`, that no value is empty, and that each locale's per-form `{{placeholders}}` match English. Its CLDR test requires every plural form each locale's categories need, for every plural family, whether or not code reads it literally.

`status` and `lint` check only keys resolved statically. A dynamic key (`t(variable)`, `` t(`prefix.${x}`) ``) is not linted; keep call sites literal, or pass a runtime key through `translateKey` or `<Fill>` so `tsc` checks it. Catalog-wide gaps are caught by the Vitest tests above, not by `status`. All of these run inside `npm run check`. Configuration lives in `frontend/i18next.config.ts`; there is no ignore list, so a gap is fixed in the catalog or the code.

Typed keys come from a generated type. `src/i18n/resources.d.ts` is a literal type of the English catalog, written by `i18next-cli types`; do not edit it by hand. After any change to `src/i18n/locales/en.json`, regenerate it with `npx i18next-cli types` (from `frontend/`) and commit the result; `types --ci` in `npm run i18n:check` fails until you do. `src/i18n/i18next.d.ts` is the one hand-written `CustomTypeOptions` source. It is not generated, so keep it minimal.

Two types in `src/i18n/index.tsx` name keys. `PlainKey` is a key with no placeholder, for labels, statuses and failure maps. `KeyedMessage` is a key with its params, checked per key. A key with placeholders takes `KeyedMessage` or a narrower literal union, not `PlainKey`, so a placeholder key in a `PlainKey` position fails `tsc`.

i18next-cli also reads keys from comments, so a comment must not contain a literal `t('…')` example; write the key name without the call form, or describe it in prose.

## API types

The client in `src/lib/api.ts` is typed from `api/generated/api.d.ts`. Do not write API types by hand. After changing `api/openapi.yaml`, run `npm run generate` in `api/` and commit the generated output. The Docker build copies `api/generated/` into the frontend stage.

## Brand assets

`public/favicon.svg` is the only drawn source: the accent rounded-square tile with the house glyph from `src/app/BrandMark.tsx`. It carries a `prefers-color-scheme: dark` rule so the tab icon follows the browser theme, and it uses the accent/on-accent values from `src/designTokens.ts` (a test fails if the drawn colours and the tokens drift apart). `index.html` links it together with the Apple touch icon and the web app manifest. The manifest link carries `crossorigin="use-credentials"`, so the browser's manifest fetch includes same-origin cookies behind authenticating reverse proxies.

The PNG icons are exported from that SVG with `rsvg-convert`; regenerate them from `frontend/` after changing the SVG or the tokens. `rsvg-convert` (librsvg) is a host tool, not pinned by `mise`, so it is only needed when the PNGs are regenerated:

```sh
rsvg-convert -w 180 -h 180 -b '#245BB5' -o public/apple-touch-icon.png public/favicon.svg
rsvg-convert -w 192 -h 192 -b '#245BB5' -o public/icon-192.png public/favicon.svg
rsvg-convert -w 512 -h 512 -b '#245BB5' -o public/icon-512.png public/favicon.svg
```

`-b` paints the light tile colour behind the rounded corners, because Apple touch icons and the manifest icons must be opaque (`rsvg-convert` ignores the dark media rule and always exports the light variant). The manifest declares `display: browser`: Tendo is an ordinary web app, not an installable standalone app, and it registers no service worker.

`public/favicon.ico` is the raster fallback for browsers without SVG favicon support and for the browser's own `/favicon.ico` request. It holds 16, 32 and 48 px PNG exports of the same SVG (transparent corners, light variant). `index.html` links it first with `sizes="32x32"` and the typed SVG last, so browsers that support SVG favicons choose the SVG. Regenerate it with the PNGs:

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

The browser chrome tint (`theme-color`) comes from two tagged metas in `index.html` (`data-scheme="light"`/`"dark"`, paper token colours). With System they follow the device through `prefers-color-scheme`; an explicit Light or Dark choice keeps only its own meta (`media="all"`, the other `"not all"`). `public/theme-boot.js` applies this before first paint and `src/theme/theme.ts` on every Appearance change.

## Checks

From `frontend/`:

```sh
npm run check
npm audit --audit-level=moderate
```

`npm run check` runs lint, type check, unit tests without a coverage quota ([test coverage](testing.md#test-coverage)), and a production build. Run the scripts separately when debugging: `lint`, `typecheck`, `test` (no coverage), `test:coverage`, `build`.

## End-to-end tests

From the repository root, after `npm ci` in `frontend/`:

```sh
bash scripts/e2e-smoke.sh
```

It builds the production frontend assets and native Go app/provider binaries, then runs Playwright 1.65.2 against the embedded production UI and real PostgreSQL using the locally installed matching browser. It does not use Docker or Vite's dev server. The app is gracefully stopped and restarted at the controlled 2026-01-15 midnight boundary with the same database; the same future one-off item is verified before and after. These dates use the explicit isolated test clock, never sleeping. The complete serial journey covers onboarding (timezone proposal/correction, wrong setup code, persisted household name/timezone), closing setup, failed/successful sign-in, home, people/things CRUD/archive/restore and no account creation, deep links, Czech/English, narrow/wide viewports, keyboard, accessibility (axe-core WCAG A/AA scans of key screens, sampled visible focus, 200 % zoom-equivalent reflow, reduced motion), sign out, security headers, invitations/member access, item lifecycle/recurrence/history, OIDC link/login/unknown identity/cancel, and authorization boundaries. Artifacts are kept in a unique `frontend/test-results/native-*` directory for diagnosis. See [development testing](testing.md) for the complete pre-PR command and native dependencies.

## Production build

`npm run build` writes to `backend/internal/platform/webui/dist`, which the Go binary embeds with `//go:embed`. A committed placeholder keeps `go build` working without a frontend build. The `Dockerfile` has a Node stage that runs the build and a Go stage that copies the output in, so `docker compose -f compose.yaml -f deploy/compose.build.yaml up --build` produces one image.

Go serves `index.html` for app routes with a strict same-origin Content-Security-Policy (no inline scripts or styles) and `X-Frame-Options: DENY`, and serves hashed files under `/assets/` with immutable caching. Self-hosted woff2 fonts are served with `font/woff2` so browsers accept them under `font-src 'self'`. Unknown `/api` and `/health` paths still return `application/problem+json`.

App routes whose last path segment contains a dot are treated as files and return 404 instead of `index.html`. Client routes must not end in a file-like segment.

Client routing uses React Router 8.5.4 in declarative mode: `App` mounts one `BrowserRouter`, and the routes are declared in `frontend/src/app/routes.ts` (`routeForPath` matches the address with `matchRoutes`). Screens read the current address with `useLocation`, and in-app links and programmatic moves go through the router (`Link`, `NavLink`, `useNavigate`), so browser Back, Forward and reloads work without the app writing `history` entries or listening for `popstate` itself. Some moves are full-page loads outside the router, and they reset all state: signed-out Home (`window.location.assign('/')` in `SignedOutApp.tsx`), the plain links on the invitation screen (Home, `InviteScreen.tsx`), the invalid reset-link screen (Home or Sign in, `ResetPasswordScreen.tsx`), the OIDC continue screen (reload, `OidcContinueScreen.tsx`), and redirects to another origin such as the identity provider or an MCP client's redirect URI (`browserNavigation` in `oidcApi.ts`). Reading `history.length` (read-only) lets item Back go to the list address it was opened from when there is no list entry behind the item (a fresh tab). The All items filters, search, page and previous-page cursor stack are the address (`search`) and the entry's router state (`allItemsCursors`); filter and page changes replace the current entry, while opening All items or an item adds one. A visit that carries a one-time secret in its address (a password-reset token in the fragment, an invite token, an OIDC callback) is replaced with the clean path once it is read: the token is kept in memory and the address bar no longer shows it. Go serves `index.html` for every client route like any other app route.
