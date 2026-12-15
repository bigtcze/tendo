import { matchRoutes, type RouteObject } from 'react-router';
import type { HouseholdRoute } from './HouseholdNavigation';

export const PEOPLE_PATH = '/people';
export const MEMBERS_PATH = '/members';
export const INVITE_PATH = '/invite';
export const RESET_PASSWORD_PATH = '/reset-password';
export const LOGIN_PATH = '/login';
export const ACCOUNT_PATH = '/account';
export const ADMIN_PATH = '/admin';
export const ADMIN_HOUSEHOLDS_PATH = '/admin/households';
export const ADMIN_ACCOUNTS_PATH = '/admin/accounts';
export const ADMIN_AI_APPS_PATH = '/admin/ai-apps';
export const CONNECT_PATH = '/connect';

export type Route =
  | { kind: 'home' | 'people' | 'members' | 'invite' | 'resetPassword' | 'login' | 'connect' | 'account' | 'admin' | 'adminHouseholds' | 'adminAccounts' | 'adminAiApps' | 'allItems' | 'notFound' }
  | { kind: 'item'; itemId: string }
  | { kind: 'invalidItem' }
  /** The installation-wide administration screens; they belong to the account, not to a household. */
  | { kind: 'adminHousehold'; householdId: string }
  /** One account's AI apps, reached from its row in the account directory. */
  | { kind: 'adminAccountAiApps'; userId: string };

/** Identifiers are opaque to the client; the same shape gate as an item keeps a stray address out of a request. */
const UUID = /^[0-9a-f-]{36}$/i;
const isUuid = (value: string | undefined): value is string => value !== undefined && UUID.test(value);

/**
 * The address table. Each entry is a React Router pattern; the screen it shows is named by its `id`. Patterns that
 * need an identifier match any segment and let the screen decide: a malformed identifier is `invalidItem` for an item
 * and simply not a page for an installation target, exactly as before. The catch-all keeps every other address out.
 */
const APP_ROUTES: RouteObject[] = [
  { id: 'home', path: '/', caseSensitive: true },
  { id: 'people', path: PEOPLE_PATH, caseSensitive: true },
  { id: 'members', path: MEMBERS_PATH, caseSensitive: true },
  { id: 'invite', path: INVITE_PATH, caseSensitive: true },
  { id: 'resetPassword', path: RESET_PASSWORD_PATH, caseSensitive: true },
  { id: 'login', path: LOGIN_PATH, caseSensitive: true },
  { id: 'connect', path: CONNECT_PATH, caseSensitive: true },
  { id: 'account', path: ACCOUNT_PATH, caseSensitive: true },
  { id: 'admin', path: ADMIN_PATH, caseSensitive: true },
  { id: 'allItems', path: '/items', caseSensitive: true },
  { id: 'item', path: '/items/:itemId', caseSensitive: true },
  { id: 'adminHouseholds', path: ADMIN_HOUSEHOLDS_PATH, caseSensitive: true },
  { id: 'adminHousehold', path: `${ADMIN_HOUSEHOLDS_PATH}/:householdId`, caseSensitive: true },
  { id: 'adminAccounts', path: ADMIN_ACCOUNTS_PATH, caseSensitive: true },
  { id: 'adminAccountAiApps', path: `${ADMIN_ACCOUNTS_PATH}/:userId/ai-apps`, caseSensitive: true },
  { id: 'adminAiApps', path: ADMIN_AI_APPS_PATH, caseSensitive: true },
  { id: 'notFound', path: '*' },
];

/** Pages whose id is also their screen kind; the parameterised entries are mapped separately below. */
const PLAIN_KINDS = [
  'home', 'people', 'members', 'invite', 'resetPassword', 'login', 'connect', 'account', 'admin', 'allItems',
  'adminHouseholds', 'adminAccounts', 'adminAiApps',
] as const;
type PlainKind = (typeof PLAIN_KINDS)[number];
const isPlainKind = (id: string | undefined): id is PlainKind => (PLAIN_KINDS as readonly string[]).includes(id ?? '');

/**
 * An encoded address is never a page: the matcher decodes every segment, static ones too, so `/%70eople` would match
 * a page the raw address never named. Its only meaning is an item id, and an encoded id is not the id the address
 * shows, so `/items/<one encoded segment>` is an invalid item and anything else encoded is not a page.
 */
function encodedAddress(pathname: string): Route {
  const isOneItemSegment = pathname.startsWith('/items/') && pathname.split('/').length === 3;
  return isOneItemSegment ? { kind: 'invalidItem' } : { kind: 'notFound' };
}

/**
 * The screen an address shows, from the first matching pattern; React Router does the segment matching.
 *
 * Identifiers are gated on the raw address segment, not the decoded one the matcher returns: an encoded identifier
 * (`%30…`) is not the identifier the address names, so it is not a page, exactly as before the router. The raw-path
 * pre-checks above exist for that same exact parity with the previous parser.
 */
export function routeForPath(pathname: string): Route {
  // Only `/items/` (an empty item segment) is an invalid item; any other trailing slash is not an address of a page.
  if (pathname === '/items/') return { kind: 'invalidItem' };
  if (pathname !== '/' && pathname.endsWith('/')) return { kind: 'notFound' };
  if (pathname.includes('%')) return encodedAddress(pathname);
  const match = matchRoutes(APP_ROUTES, pathname)?.at(-1);
  const id = match?.route.id;
  // The raw text of the identifier segment: the matcher decodes parameters, so the gate reads the address as typed.
  const raw = (position: number) => pathname.split('/')[position];
  if (id === 'item') return isUuid(raw(2)) ? { kind: 'item', itemId: raw(2) } : { kind: 'invalidItem' };
  if (id === 'adminHousehold' && isUuid(raw(3))) return { kind: 'adminHousehold', householdId: raw(3) };
  if (id === 'adminAccountAiApps' && isUuid(raw(3))) return { kind: 'adminAccountAiApps', userId: raw(3) };
  if (isPlainKind(id)) return { kind: id };
  return { kind: 'notFound' };
}

/** The address of one account's AI apps. */
export function adminAccountAiAppsPath(userId: string) {
  return `${ADMIN_ACCOUNTS_PATH}/${encodeURIComponent(userId)}/ai-apps`;
}

/** The installation-wide Admin center screens, which an account without any household still reaches. */
const INSTALLATION_KINDS: ReadonlySet<Route['kind']> = new Set([
  'adminHouseholds', 'adminAccounts', 'adminAiApps', 'adminHousehold', 'adminAccountAiApps',
]);

/**
 * Where `/admin` leads. The installation Admin center is the household list for an installation administrator, with
 * or without a household of their own. Anyone else with a household manages it on Members, where household
 * administrators and members alike see their own roles. An account with neither has nothing to show: Home.
 */
export function adminLanding(instanceAdmin: boolean, hasHousehold: boolean): { path: string; route: Route } {
  if (instanceAdmin) return { path: ADMIN_HOUSEHOLDS_PATH, route: { kind: 'adminHouseholds' } };
  if (hasHousehold) return { path: MEMBERS_PATH, route: { kind: 'members' } };
  return { path: '/', route: { kind: 'home' } };
}

/** `/admin` is only an address: the screen it lands on is known before anything renders, so no page flashes. */
export function resolveAdminRoute(route: Route, session: { instanceAdmin: boolean; defaultHouseholdId?: string | null }): Route {
  return route.kind === 'admin' ? adminLanding(session.instanceAdmin, Boolean(session.defaultHouseholdId)).route : route;
}

export function householdNavRoute(route: Route, hasHousehold: boolean): HouseholdRoute {
  if (route.kind === 'notFound') return 'home';
  if (route.kind === 'account') return 'account';
  if (route.kind === 'resetPassword' || route.kind === 'connect') return 'home';
  // The installation screens are the Admin center for an account that may hold no household at all.
  if (INSTALLATION_KINDS.has(route.kind)) return 'admin';
  if (!hasHousehold) return 'home';
  if (route.kind === 'allItems') return 'allItems';
  if (route.kind === 'people') return 'people';
  if (route.kind === 'members') return 'members';
  if (route.kind === 'item' || route.kind === 'invalidItem') return 'item';
  return 'home';
}
