import { HOUSEHOLD_ID, emptyHome, json, session } from './fakeServer';
import type { components } from '../../../api/generated/api';

type Account = components['schemas']['Account'];
type Member = { userId: string; login: string; role: 'admin' | 'member' };

const base = `/api/v1/households/${HOUSEHOLD_ID}`;

/** A page of the household's people as the Members list reads it (no sign-in data). */
export const memberPage = (items: Member[]) => json(200, { items, nextCursor: null });

/** The accounts API carries the same people plus each one's sign-in methods; the admin view reads it. */
export const accountPage = (items: Account[], nextCursor: string | null = null) => json(200, { items, nextCursor });

/** The members list as role discovery reads it: each account's id, login and role. */
export const membersOf = (accounts: Account[]): Member[] => accounts.map(({ userId, login, role }) => ({ userId, login, role }));

const inherited = { value: 'inherit', instance: 'allow', effective: 'allow' };

/** A household that sets nothing about AI apps: both permissions follow each member's installation default. */
export const inheritedAiApps = () => json(200, { read: inherited, write: inherited }, { ETag: '"1"' });

/**
 * The routes the Members page reads for an administrator: the household, the members list (role discovery), the
 * accounts list (the admin view), an empty invitations list and the household's AI apps. Spread it into `installFakeServer`, then add the
 * account-specific routes a test needs. Any key in `overrides` replaces the default with the same key.
 */
export function adminMembersRoutes(household: unknown, accounts: Account[], overrides: Record<string, unknown> = {}) {
  return {
    'GET /api/v1/session': json(200, session()),
    'GET /api/v1/auth/registration': json(200, { enabled: false }),
    [`GET ${base}`]: json(200, household),
    ...emptyHome,
    [`GET ${base}/members`]: memberPage(membersOf(accounts)),
    [`GET ${base}/accounts`]: accountPage(accounts),
    [`GET ${base}/invitations`]: json(200, { items: [], nextCursor: null }),
    [`GET ${base}/mcp-permissions`]: inheritedAiApps(),
    ...overrides,
  };
}
