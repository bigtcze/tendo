# ADR 0003: UI foundation

Status: accepted

## Context

Tendo needs a consumer-friendly, mobile-first web UI (see the UX rules). The UX rules ask for a mature, permissively licensed foundation, not a dense admin-dashboard template and not hand-built generic primitives. Self-hosters should not have to run a separate frontend container.

## Decision

- The UI is a single-page app in `frontend/`: React, TypeScript, Vite, and Tailwind CSS.
- Primitives (button, input, label) are copied from shadcn/ui (https://ui.shadcn.com, MIT license) into `frontend/src/components/ui` and adapted. shadcn/ui is source we own, not a runtime dependency. Each copied file names its origin in a header comment. Add further primitives the same way when a screen needs them.
- The production image builds the frontend in a Node stage and embeds the result in the Go binary (`backend/internal/platform/webui`, `//go:embed`). There is no separate frontend container or web server.
- The API client is `openapi-fetch`, typed from `api/generated/api.d.ts`, which is generated from `api/openapi.yaml`. API types are never written by hand.
- Signed-in server reads use TanStack Query (`@tanstack/react-query`, pinned exactly) over that client, with one client per signed-in account and household, no persisted cache and no automatic retries; writes stay imperative. See [frontend development](../development/frontend.md#server-state).
- Localization (Czech and English) uses i18next and react-i18next with bundled JSON catalogs in `frontend/src/i18n/locales`, plus the i18next-cli `i18n:check` gate, which also checks the generated `resources.d.ts` type file. This supersedes the earlier in-house module, which was retired once Czech plural forms (one, few, many, other) and the plural rules needed for them outgrew it. Both locales must define the same base keys and the plural forms their CLDR categories require; the gate and tests enforce this.
- The UI font is **Inter Variable**, self-hosted from the pinned `@fontsource-variable/inter` package (SIL Open Font License 1.1) and bundled as same-origin `woff2` assets; no external font CDN or tracking. The font is pinned in [dependencies](../development/dependencies.md).

## Consequences

- One image and one origin: no CORS configuration, and the session cookie stays same-origin.
- Building the image needs Node. Local frontend work needs Node.js 22.22.2+ (or 24+).
- Copied primitives do not receive upstream updates automatically; upgrades are manual.
- Changing the API contract requires regenerating `api/generated/api.d.ts`; frontend type checks then show what broke.
- Adding a locale or a string means editing both JSON catalogs. `npm run i18n:check` reports a literal key used in code that a catalog lacks (and its missing plural categories), and, for literal keys, placeholder mismatches in `t()` calls and across locales. It does not report a catalog-wide gap a locale has that no code reads. `npm test` covers those: base-key parity between `en` and `cs`, and every plural form each locale's categories need (the CLDR test in `src/i18n/i18n.test.ts`).
