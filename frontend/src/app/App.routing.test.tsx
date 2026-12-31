import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../i18n/locales/en.json' with { type: 'json' };
import { App } from './App';
import { getLoginNotice, type Props as SignedOutProps } from './SignedOutApp';
import { I18nProvider, createI18n } from '../i18n';
import { HOUSEHOLD_ID, household, installFakeServer, instanceAdminSession, json, session } from '../test/fakeServer';
import { itemRoutes } from '../test/fakeItems';
import { findSignOut, openAccountMenu } from '../test/accountMenu';

const base = `/api/v1/households/${HOUSEHOLD_ID}`;
function renderApp() { return render(<I18nProvider><App /></I18nProvider>); }
/**
 * Where the history stands: the address, how many entries the session holds and the router's position in them. A replace
 * keeps both counts and changes the position's key; a push adds one entry; Back moves the position down by one.
 */
function entryOf() {
  return { pathname: window.location.pathname, length: window.history.length, idx: window.history.state?.idx as number };
}
beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
  window.history.replaceState(null, '', '/');
  sessionStorage.clear();
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const validId = '0198a2f0-0000-7000-8000-000000000002';
const item = {
  id: validId, subjectId: 's-1', responsibleUserId: null, title: 'Routing item', notes: null,
  attentionOn: null, recurrence: null, workflowState: 'open' as const,
  attention: 'needs_attention' as const, archived: false, done: false, lastCompletedOn: null,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};
const signedInRoutes = (extra: Record<string, unknown> = {}) => ({
  'GET /api/v1/session': json(200, session()), [`GET ${base}`]: json(200, household),
  ...itemRoutes(base, [item]),
  [`GET ${base}/items/${validId}`]: json(200, item, { ETag: '"1"' }),
  [`GET ${base}/subjects`]: json(200, { items: [], nextCursor: null }),
  [`GET ${base}/subjects/s-1`]: json(200, { id: 's-1', name: 'Test', type: 'person', linkedUserId: null, archived: false }, { ETag: '"subject"' }),
  [`GET ${base}/items/${validId}/completions`]: json(200, { items: [], nextCursor: null }),
  [`GET ${base}/members`]: json(200, { items: [], nextCursor: null }),
  'GET /api/v1/auth/oidc': json(200, { enabled: false }),
  'GET /api/v1/auth/setup': json(200, { required: false }), ...extra,
});

describe('App route characterization', () => {
  it.each([
    ['/', 'Home'], ['/items', 'All items'], ['/items/a/b', 'We couldn’t find that page.'],
    ['/people', 'People and things'],
    ['/members', 'Household members'], ['/account', 'Account settings'], ['/unknown', 'We couldn’t find that page.'],
  ])('routes %s as expected', async (path, heading) => {
    window.history.replaceState(null, '', path);
    installFakeServer(signedInRoutes({
      [`GET ${base}/items/not-a-uuid`]: json(404, { type: 'about:blank', title: 'x', status: 404 }),
      [`GET ${base}/items/${validId.toUpperCase()}`]: json(200, item, { ETag: '"1"' }),
    }));
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeVisible();
  });

  it.each([`/items/${validId}`, '/items/not-a-uuid'])(
    'marks All items current on detail route %s', async (path) => {
      window.history.replaceState(null, '', path);
      installFakeServer(signedInRoutes({
        [`GET ${base}/items/not-a-uuid`]: json(404, { type: 'about:blank', title: 'x', status: 404 }),
      }));
      renderApp();
      const navigation = await screen.findByRole('navigation', { name: 'Household navigation' });
      expect(within(navigation).getByRole('link', { name: 'All items' })).toHaveAttribute('aria-current', 'page');
    },
  );

  it('prioritizes account-ready over OIDC error and OIDC error over session-ended at App level', async () => {
    const noticeProps = {
      state: { kind: 'signedOut' as const }, retry: vi.fn(), signedIn: vi.fn(), signedOut: vi.fn(),
      accountReadyNotice: true,
      oidcOutcome: 'identity_conflict' as const,
      sessionEndedNotice: true,
      passwordResetNotice: false,
      loginPrefill: null,
      oidcContinue: false,
      oidcContinueExpired: false,
      continueCancelled: vi.fn(),
      continueExpired: vi.fn(),
      connectOutcome: { kind: 'none' },
    } satisfies SignedOutProps;
    const translate = createI18n('en').t;
    expect(getLoginNotice(noticeProps, translate)).toBe(en['invite.error.accountReady']);
    expect(getLoginNotice({ ...noticeProps, accountReadyNotice: false }, translate)).toBe(en['oidc.error.identity_conflict']);
    expect(getLoginNotice({ ...noticeProps, accountReadyNotice: false, oidcOutcome: null }, translate)).toBe(en['login.sessionEnded']);
    expect(getLoginNotice({
      ...noticeProps, accountReadyNotice: false, oidcOutcome: null, oidcContinueExpired: true,
    }, translate)).toBe(en['oidc.continue.expired']);

    window.history.replaceState(null, '', '/login#oidcError=identity_conflict');
    installFakeServer({
      'GET /api/v1/session': json(401, { type: 'about:blank', title: 'x', status: 401 }),
      'GET /api/v1/auth/setup': json(200, { required: false }),
      'GET /api/v1/auth/oidc': json(200, { enabled: false }),
    });
    renderApp();
    expect(await screen.findByText(en['oidc.error.identity_conflict'])).toBeVisible();
  });

  it('signed-out boot clears pending completion, subject-create, and item-create storage', async () => {
    seedPendingStores();
    installFakeServer({
      'GET /api/v1/session': json(401, { type: 'about:blank', title: 'x', status: 401 }),
      'GET /api/v1/auth/setup': json(200, { required: false }),
    });
    renderApp();
    expect(await screen.findByLabelText('Username')).toBeVisible();
    assertPendingStoresCleared();
  });

  it('deliberate sign out clears all pending stores', async () => {
    seedPendingStores();
    installFakeServer(signedInRoutes({ 'DELETE /api/v1/session': json(204) }));
    renderApp();
    await userEvent.click(await findSignOut());
    expect(await screen.findByLabelText('Password')).toBeVisible();
    assertPendingStoresCleared();
  });

  it('session-ended 401 clears all pending stores', async () => {
    seedPendingStores();
    installFakeServer(signedInRoutes({
      [`GET ${base}`]: json(401, { type: 'about:blank', title: 'x', status: 401 }),
      [`GET ${base}/subjects`]: json(401, { type: 'about:blank', title: 'x', status: 401 }),
    }));
    renderApp();
    expect(await screen.findByLabelText('Password')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('You were signed out. Sign in again to continue. Saved changes are kept.');
    assertPendingStoresCleared();
  });

  it('signed-in visitor at /login replaces URL with home', async () => {
    window.history.replaceState(null, '', '/login');
    const lengthBefore = window.history.length;
    installFakeServer(signedInRoutes());
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    await waitFor(() => expect(window.location.pathname).toBe('/'));
    // A replace: the redirect adds no history entry, so Back does not return to the sign-in address.
    expect(window.history.length).toBe(lengthBefore);
    expect(entryOf().idx).toBe(0);
  });

  it('shows an explicit not-found screen for signed-in visitors and gives a working home link', async () => {
    window.history.replaceState(null, '', '/unknown');
    installFakeServer(signedInRoutes());
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: 'We couldn’t find that page.' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Go to your household' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('navigation', { name: 'Household navigation' })).toBeInTheDocument();
    expect(within(await openAccountMenu()).getByText('Signed in as anna')).toBeVisible();
    expect(await findSignOut()).toBeEnabled();
    expect(window.location.pathname).toBe('/unknown');
  });

  it('moves focus to the not-found heading after a signed-in popstate route transition', async () => {
    window.history.replaceState(null, '', '/');
    installFakeServer(signedInRoutes());
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();

    act(() => {
      window.history.pushState(null, '', '/unknown');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    expect(await screen.findByRole('heading', { level: 1, name: 'We couldn’t find that page.' })).toHaveFocus();
  });

  it('shows a not-found recovery screen for signed-out visitors with a working sign-in link', async () => {
    window.history.replaceState(null, '', '/unknown');
    installFakeServer({
      'GET /api/v1/session': json(401, { type: 'about:blank', title: 'Unauthorized', status: 401 }),
      'GET /api/v1/auth/setup': json(200, { required: false }),
    });
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: 'We couldn’t find that page.' })).toBeVisible();
    const signIn = screen.getByRole('link', { name: 'Sign in' });
    expect(signIn).toHaveAttribute('href', '/login');
    const lengthBefore = window.history.length;
    await userEvent.click(signIn);
    // The in-app sign-in move takes focus on the login heading, as every other move does.
    expect(await screen.findByRole('heading', { level: 1, name: 'Welcome back' })).toHaveFocus();
    expect(await screen.findByLabelText('Username')).toBeVisible();
    expect(window.location.pathname).toBe('/login');
    // The move replaces the not-found entry: no history entry is added, so Back does not return to the unknown address.
    expect(window.history.length).toBe(lengthBefore);
  });

  it('signed-in visitor at /people without household replaces URL with home', async () => {
    window.history.replaceState(null, '', '/people');
    const lengthBefore = window.history.length;
    installFakeServer({ 'GET /api/v1/session': json(200, session(false)) });
    renderApp();
    expect(await screen.findByText('Join a household by invitation')).toBeVisible();
    await waitFor(() => expect(window.location.pathname).toBe('/'));
    // A replace: the redirect adds no history entry, so Back does not return to the People address.
    expect(window.history.length).toBe(lengthBefore);
    expect(entryOf().idx).toBe(0);
  });

  it('item detail Back uses history.back for All items returnTo and Home push for deep links', async () => {
    installFakeServer(signedInRoutes());
    renderApp();
    await userEvent.click(await screen.findByRole('link', { name: 'All items' }));
    const listVisit = screen.getByRole('heading', { level: 1, name: 'All items' });
    await userEvent.click(await screen.findByRole('link', { name: 'Routing item' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Routing item' })).toBeVisible();
    const itemEntry = entryOf();
    await userEvent.click(screen.getByRole('link', { name: 'Back to all items' }));
    expect(await screen.findByRole('heading', { name: 'All items' })).not.toBe(listVisit);
    expect(window.location.pathname).toBe('/items');
    // Back, not a new entry: the list is the entry the item was opened from, one step back.
    expect(entryOf().idx).toBe(itemEntry.idx - 1);
    expect(entryOf().length).toBe(itemEntry.length);

    // A deep link has no list entry behind it: Back to all items is not used, and Home is a push. The entry carries the
    // router's index, because the test reads `idx` back with entryOf(); a bare pushState has none, so it would read NaN.
    window.history.pushState({ key: 'deepLink', idx: entryOf().idx + 1 }, '', `/items/${validId}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    await screen.findByRole('heading', { level: 1, name: 'Routing item' });
    const deepLinkEntry = entryOf();
    await userEvent.click(screen.getByRole('link', { name: 'Home' }));
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    expect(window.location.pathname).toBe('/');
    expect(entryOf().idx).toBe(deepLinkEntry.idx + 1);
    expect(entryOf().length).toBe(deepLinkEntry.length + 1);
  });

  it('highlights the Home, All items or Archive entry an item was opened from', async () => {
    const archivedId = '0198a2f0-0000-7000-8000-000000000003';
    const archivedItem = { ...item, id: archivedId, title: 'Archived routing item', archived: true };
    installFakeServer(signedInRoutes({
      ...itemRoutes(base, [item, archivedItem]),
      [`GET ${base}/items/${archivedId}`]: json(200, archivedItem, { ETag: '"1"' }),
      [`GET ${base}/items/${archivedId}/completions`]: json(200, { items: [], nextCursor: null }),
    }));
    renderApp();
    // Archive has two copies (rail and phone tab); both carry the same highlight, so the first one speaks for it.
    const navLink = (name: string) => within(screen.getByRole('navigation', { name: 'Household navigation' })).getAllByRole('link', { name })[0]!;
    await userEvent.click(await screen.findByRole('link', { name: 'Open item Routing item' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Routing item' })).toBeVisible();
    expect(navLink('Home')).toHaveAttribute('aria-current', 'page');

    await userEvent.click(navLink('All items'));
    await userEvent.click(await screen.findByRole('link', { name: 'Routing item' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Routing item' })).toBeVisible();
    expect(navLink('All items')).toHaveAttribute('aria-current', 'page');

    await userEvent.click(navLink('Archive'));
    await userEvent.click(await screen.findByRole('link', { name: 'Archived routing item' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Archived routing item' })).toBeVisible();
    expect(navLink('Archive')).toHaveAttribute('aria-current', 'page');
    // Opening a detail page from any of the three lists highlights that one list, never a second entry.
    const marked = within(screen.getByRole('navigation', { name: 'Household navigation' }))
      .getAllByRole('link').filter((link) => link.getAttribute('aria-current') === 'page').map((link) => link.getAttribute('href'));
    expect(new Set(marked)).toEqual(new Set(['/items?status=archived']));
  });

  it.each([['/members', 'true'], ['/account', 'true'], ['/items?status=archived', null], ['/', null], ['/items', null], ['/people', null]])(
    'More aria-current on %s is %s: set only while the open screen lives in its sheet', async (path, current) => {
      window.history.replaceState(null, '', path);
      installFakeServer(signedInRoutes({ [`GET ${base}/accounts`]: json(200, { items: [], nextCursor: null }) }));
      renderApp();
      const navigation = await screen.findByRole('navigation', { name: 'Household navigation' });
      // The links and More read one navigation context in one render, so a marked link means More is settled too.
      await waitFor(() => expect(within(navigation).getAllByRole('link').some((link) => link.getAttribute('aria-current') === 'page')).toBe(true));
      const more = within(navigation).getByRole('button', { name: 'More' });
      if (current) expect(more).toHaveAttribute('aria-current', current);
      else expect(more).not.toHaveAttribute('aria-current');
    });

  // `/admin` is an old address that lands on a real screen before anything renders; one regression per landing.
  it('lands a household member with a current household on Members, with the URL replaced and Members highlighted', async () => {
    window.history.replaceState(null, '', '/admin');
    installFakeServer(signedInRoutes({ 'GET /api/v1/session': json(200, session()) }));
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: 'Household members' })).toBeVisible();
    await waitFor(() => expect(window.location.pathname).toBe('/members'));
    expect(within(screen.getByRole('navigation', { name: 'Household navigation' })).getByRole('link', { name: 'Household members' })).toHaveAttribute('aria-current', 'page');
  });

  it('lands a household administrator with a current household on Members, not on an Admin center', async () => {
    window.history.replaceState(null, '', '/admin');
    installFakeServer(signedInRoutes({ 'GET /api/v1/session': json(200, session()) }));
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: 'Household members' })).toBeVisible();
    await waitFor(() => expect(window.location.pathname).toBe('/members'));
    expect(screen.queryByRole('heading', { name: 'Admin center' })).not.toBeInTheDocument();
  });

  it('lands an installation administrator on the installation households list, with a household', async () => {
    window.history.replaceState(null, '', '/admin');
    installFakeServer(signedInRoutes({
      'GET /api/v1/session': json(200, instanceAdminSession()),
      'GET /api/v1/admin/households': json(200, { items: [], nextCursor: null }),
    }));
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: 'Admin center' })).toBeVisible();
    await waitFor(() => expect(window.location.pathname).toBe('/admin/households'));
  });

  it('lands an installation administrator without a household on the installation households list', async () => {
    window.history.replaceState(null, '', '/admin');
    installFakeServer({
      'GET /api/v1/session': json(200, instanceAdminSession(false)),
      'GET /api/v1/admin/households': json(200, { items: [], nextCursor: null }),
    });
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: 'Admin center' })).toBeVisible();
    await waitFor(() => expect(window.location.pathname).toBe('/admin/households'));
  });

  it('lands an account with no household and no grant on Home, with the URL replaced', async () => {
    window.history.replaceState(null, '', '/admin');
    installFakeServer({
      'GET /api/v1/session': json(200, session(false)),
      'GET /api/v1/auth/oidc': json(200, { enabled: false }),
      'GET /api/v1/auth/setup': json(200, { required: false }),
    });
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: 'Join a household by invitation' })).toBeVisible();
    await waitFor(() => expect(window.location.pathname).toBe('/'));
  });

  it('an archive deep link never marks All items as the current page, not even on the first render', async () => {
    window.history.replaceState(null, '', '/items?status=archived');
    installFakeServer(signedInRoutes());
    const marked: string[] = [];
    const record = () => {
      const nav = document.querySelector('nav[aria-label="Household navigation"]');
      if (!nav) return;
      for (const link of nav.querySelectorAll('a[aria-current="page"]')) marked.push(link.textContent ?? '');
    };
    const observer = new MutationObserver(record);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-current'] });
    try {
      renderApp();
      const navigation = await screen.findByRole('navigation', { name: 'Household navigation' });
      // Archive is a phone tab now, so the settled state is its own tab marked as the page, with More unmarked.
      await waitFor(() => expect(within(navigation).getAllByRole('link', { name: 'Archive' }).some((link) => link.getAttribute('aria-current') === 'page')).toBe(true));
      expect(within(navigation).getByRole('button', { name: 'More' })).not.toHaveAttribute('aria-current');
      record();
    } finally { observer.disconnect(); }
    expect(marked.length).toBeGreaterThan(0);
    expect(marked.filter((name) => name !== 'Archive')).toEqual([]);
  });

  it('late 401 cannot navigate away from a later signed-out invite visit', async () => {
    let releaseSubject!: (response: Response) => void;
    let releaseHistory!: (response: Response) => void;
    const subjectResponse = new Promise<Response>((resolve) => { releaseSubject = resolve; });
    const historyResponse = new Promise<Response>((resolve) => { releaseHistory = resolve; });
    installFakeServer(signedInRoutes({
      [`GET ${base}/subjects/s-1`]: () => subjectResponse,
      [`GET ${base}/items/${validId}/completions`]: () => historyResponse,
    }));
    window.history.replaceState(null, '', `/items/${validId}`);
    renderApp();
    await screen.findByRole('heading', { level: 1, name: 'Routing item' });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await act(async () => { releaseSubject(json(401, { type: 'about:blank', title: 'x', status: 401 })); });
    expect(await screen.findByLabelText('Password')).toBeVisible();
    window.history.pushState(null, '', '/invite');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await screen.findByRole('heading', { level: 1, name: 'This invitation link is incomplete' });
    await act(async () => { releaseHistory(json(401, { type: 'about:blank', title: 'x', status: 401 })); });
    expect(await screen.findByRole('heading', { level: 1, name: 'This invitation link is incomplete' })).toBeVisible();
    expect(window.location.pathname).toBe('/invite');
  });
});

function seedPendingStores(): void {
  sessionStorage.setItem('tendo.pendingCompletion:user:household:item', 'receipt');
  sessionStorage.setItem('tendo.pendingSubjectCreate.v1:user:household', 'subject');
  sessionStorage.setItem('tendo.pendingItemCreate.v1:user:household', 'item');
}
function assertPendingStoresCleared(): void {
  expect(sessionStorage.getItem('tendo.pendingCompletion:user:household:item')).toBeNull();
  expect(sessionStorage.getItem('tendo.pendingSubjectCreate.v1:user:household')).toBeNull();
  expect(sessionStorage.getItem('tendo.pendingItemCreate.v1:user:household')).toBeNull();
}
