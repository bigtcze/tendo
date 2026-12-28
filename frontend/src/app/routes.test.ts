import { describe, expect, it } from 'vitest';
import { adminLanding, householdNavRoute, resolveAdminRoute, routeForPath } from './routes';

const householdId = '0198a2f0-0000-7000-8000-000000000002';

describe('routeForPath', () => {
  it.each([
    ['/', { kind: 'home' }],
    ['/items', { kind: 'allItems' }],
    ['/items/0198a2f0-0000-7000-8000-000000000002', { kind: 'item', itemId: '0198a2f0-0000-7000-8000-000000000002' }],
    ['/items/0198A2F0-0000-7000-8000-000000000002', { kind: 'item', itemId: '0198A2F0-0000-7000-8000-000000000002' }],
    ['/items/not-a-uuid', { kind: 'invalidItem' }],
    // The matcher ignores a trailing slash; the parser this replaces did not. Only the empty item segment is an invalid
    // item; every other trailing-slash address is not a page.
    ['/items/', { kind: 'invalidItem' }],
    ['/items/a/', { kind: 'notFound' }],
    [`/items/${householdId}/`, { kind: 'notFound' }],
    ['/people/', { kind: 'notFound' }],
    ['/items/a/b', { kind: 'notFound' }],
    // Address matching is case-sensitive, as the parser was.
    ['/PEOPLE', { kind: 'notFound' }],
    ['/Items', { kind: 'notFound' }],
    [`/ITEMS/${householdId}`, { kind: 'notFound' }],
    // The matcher decodes static segments too; an encoded address names no page, as the raw-path parser had it.
    ['/%70eople', { kind: 'notFound' }],
    ['/%69tems', { kind: 'notFound' }],
    ['/%61dmin/households', { kind: 'notFound' }],
    ['/admin/%68ouseholds', { kind: 'notFound' }],
    [`/admin/accounts/${householdId}/ai%2Dapps`, { kind: 'notFound' }],
    // An encoded identifier is not the identifier the address shows: the gate reads the address as typed.
    [`/items/%30${householdId.slice(1)}`, { kind: 'invalidItem' }],
    // A UUID has no characters that encoding changes, so the plain form is the same address and stays an item.
    [`/items/${encodeURIComponent(householdId)}`, { kind: 'item', itemId: householdId }],
    ['/people', { kind: 'people' }],
    ['/members', { kind: 'members' }],
    ['/invite', { kind: 'invite' }],
    ['/reset-password', { kind: 'resetPassword' }],
    ['/login', { kind: 'login' }],
    ['/register', { kind: 'register' }],
    ['/connect', { kind: 'connect' }],
    ['/account', { kind: 'account' }],
    ['/admin', { kind: 'admin' }],
    ['/unknown', { kind: 'notFound' }],
  ] as const)('parses %s', (path, route) => {
    expect(routeForPath(path)).toEqual(route);
  });
});

describe('routeForPath for the installation Admin center', () => {
  it.each([
    ['/admin/households', { kind: 'adminHouseholds' }],
    [`/admin/households/${householdId}`, { kind: 'adminHousehold', householdId }],
    [`/admin/households/${householdId.toUpperCase()}`, { kind: 'adminHousehold', householdId: householdId.toUpperCase() }],
    // A malformed identifier and a deeper address are pages that do not exist, not partial screens.
    ['/admin/households/not-a-uuid', { kind: 'notFound' }],
    ['/admin/households/', { kind: 'notFound' }],
    [`/admin/households/${householdId}/accounts`, { kind: 'notFound' }],
    [`/admin/households/${householdId}/`, { kind: 'notFound' }],
    // An encoded identifier is not an identifier the page can be opened with, as before.
    [`/admin/households/%30${householdId.slice(1)}`, { kind: 'notFound' }],
    ['/ADMIN/HOUSEHOLDS', { kind: 'notFound' }],
    ['/admin/household', { kind: 'notFound' }],
  ] as const)('parses %s', (path, route) => {
    expect(routeForPath(path)).toEqual(route);
  });
});

describe('routeForPath for the installation account list', () => {
  it.each([
    ['/admin/accounts', { kind: 'adminAccounts' }],
    // An account has no page of its own: only its AI apps, and a malformed identifier is not a page at all.
    ['/admin/accounts/x', { kind: 'notFound' }],
    [`/admin/accounts/${householdId}`, { kind: 'notFound' }],
    [`/admin/accounts/${householdId}/ai-apps`, { kind: 'adminAccountAiApps', userId: householdId }],
    [`/admin/accounts/${householdId}/ai-apps/`, { kind: 'notFound' }],
    [`/admin/accounts/%30${householdId.slice(1)}/ai-apps`, { kind: 'notFound' }],
    [`/Admin/accounts/${householdId}/ai-apps`, { kind: 'notFound' }],
    [`/admin/accounts/${householdId}/ai-apps/x`, { kind: 'notFound' }],
    [`/admin/accounts/${householdId}/other`, { kind: 'notFound' }],
    ['/admin/accounts/not-a-uuid/ai-apps', { kind: 'notFound' }],
    ['/admin/accounts/', { kind: 'notFound' }],
    ['/admin/account', { kind: 'notFound' }],
  ] as const)('parses %s', (path, route) => {
    expect(routeForPath(path)).toEqual(route);
  });
});

describe('routeForPath for the installation AI apps', () => {
  it.each([
    ['/admin/ai-apps', { kind: 'adminAiApps' }],
    ['/admin/ai-apps/', { kind: 'notFound' }],
    ['/admin/ai-apps/x', { kind: 'notFound' }],
    ['/admin/ai', { kind: 'notFound' }],
  ] as const)('parses %s', (path, route) => {
    expect(routeForPath(path)).toEqual(route);
  });
});

describe('householdNavRoute', () => {
  it.each([
    [{ kind: 'home' }, true, 'home'],
    [{ kind: 'allItems' }, true, 'allItems'],
    [{ kind: 'people' }, true, 'people'],
    [{ kind: 'members' }, true, 'members'],
    [{ kind: 'account' }, true, 'account'],
    // `/admin` is resolved to a real screen before the nav is drawn; the address itself is never highlighted.
    [{ kind: 'admin' }, true, 'home'],
    [{ kind: 'login' }, true, 'home'],
    [{ kind: 'register' }, true, 'home'],
    [{ kind: 'notFound' }, true, 'home'],
    [{ kind: 'invite' }, true, 'home'],
    [{ kind: 'resetPassword' }, true, 'home'],
    [{ kind: 'connect' }, true, 'home'],
    [{ kind: 'item', itemId: 'x' }, true, 'item'],
    [{ kind: 'invalidItem' }, true, 'item'],
    [{ kind: 'allItems' }, false, 'home'],
    [{ kind: 'account' }, false, 'account'],
    [{ kind: 'admin' }, false, 'home'],
  ] as const)('maps route to current navigation page', (route, hasHousehold, expected) => {
    expect(householdNavRoute(route, hasHousehold)).toBe(expected);
  });

  it.each([
    [{ kind: 'adminHouseholds' }, true, 'admin'],
    [{ kind: 'adminHouseholds' }, false, 'admin'],
    [{ kind: 'adminAccounts' }, true, 'admin'],
    [{ kind: 'adminAccounts' }, false, 'admin'],
    [{ kind: 'adminAiApps' }, true, 'admin'],
    [{ kind: 'adminAiApps' }, false, 'admin'],
    [{ kind: 'adminHousehold', householdId }, true, 'admin'],
    [{ kind: 'adminHousehold', householdId }, false, 'admin'],
    [{ kind: 'adminAccountAiApps', userId: householdId }, true, 'admin'],
    [{ kind: 'adminAccountAiApps', userId: householdId }, false, 'admin'],
  ] as const)('marks the single Admin center entry current for %o', (route, hasHousehold, expected) => {
    expect(householdNavRoute(route, hasHousehold)).toBe(expected);
  });
});

describe('/admin landing', () => {
  // One routing regression test per case: where the old Admin center address lands, decided before anything renders.
  // The household role does not change the landing: a member and a household administrator both have a household.
  it('sends a household member or household administrator with a current household to Members', () => {
    expect(resolveAdminRoute({ kind: 'admin' }, { instanceAdmin: false, defaultHouseholdId: householdId })).toEqual({ kind: 'members' });
    expect(adminLanding(false, true)).toEqual({ path: '/members', route: { kind: 'members' } });
  });

  it('sends an installation administrator with a household to the installation households list, even when also a household administrator', () => {
    // The installation grant wins over the household view: the installation list is the wider Admin center.
    expect(resolveAdminRoute({ kind: 'admin' }, { instanceAdmin: true, defaultHouseholdId: householdId })).toEqual({ kind: 'adminHouseholds' });
    expect(adminLanding(true, true)).toEqual({ path: '/admin/households', route: { kind: 'adminHouseholds' } });
  });

  it('sends an installation administrator without a household to the installation households list', () => {
    expect(resolveAdminRoute({ kind: 'admin' }, { instanceAdmin: true, defaultHouseholdId: null })).toEqual({ kind: 'adminHouseholds' });
    expect(adminLanding(true, false)).toEqual({ path: '/admin/households', route: { kind: 'adminHouseholds' } });
  });

  it('sends an account with no household and no grant to Home', () => {
    expect(resolveAdminRoute({ kind: 'admin' }, { instanceAdmin: false, defaultHouseholdId: null })).toEqual({ kind: 'home' });
    expect(adminLanding(false, false)).toEqual({ path: '/', route: { kind: 'home' } });
  });
});
