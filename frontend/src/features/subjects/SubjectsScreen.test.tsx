import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { I18nProvider } from '../../i18n';
import {
  HOUSEHOLD_ID,
  household,
  emptyHome,
  installFakeServer,
  json,
  session,
  type RecordedRequest,
} from '../../test/fakeServer';
import type { Subject } from './subjectsApi';
import { SubjectsScreen } from './SubjectsScreen';
import { clearPendingSubjectCreates } from './pendingSubjectCreate';
import cs from '../../i18n/locales/cs.json' with { type: 'json' };
import { LocaleProbe, type LocaleSetterRef } from '../../test/localeProbe';
import { findSignOut, openAccountMenu } from '../../test/accountMenu';
import { SignedInQueryProvider } from '../../lib/queryClient';

function renderApp() {
  return render(
    <I18nProvider>
      <App />
    </I18nProvider>,
  );
}

function renderAppWithLocale(setterRef: LocaleSetterRef) {
  return render(
    <I18nProvider>
      <LocaleProbe setterRef={setterRef} />
      <App />
    </I18nProvider>,
  );
}

const problem = (status: number, extra: Record<string, unknown> = {}) =>
  json(status, { type: 'about:blank', title: 'x', status, ...extra });

const base = `/api/v1/households/${HOUSEHOLD_ID}`;
const listKey = `GET ${base}/subjects`;
const createKey = `POST ${base}/subjects`;
const membersKey = `GET ${base}/members`;
const memberId = '0198a2f0-0000-7000-8000-000000000099';
const membersResponse = () => json(200, { items: [{ userId: memberId, login: 'member_one', role: 'member' }], nextCursor: null });
const itemKey = (id: string, method = 'GET') => `${method} ${base}/subjects/${id}`;
/** Archive starts from the edit dialog: the first GET opens the editor, later GETs are archive's fresh read. */
const editorThen = (opened: Response | (() => Response), later: () => Response | Promise<Response>) => {
  let reads = 0;
  return () => { reads += 1; return reads === 1 ? (typeof opened === 'function' ? opened() : opened) : later(); };
};

const subject = (id: string, name: string, type: Subject['type'] = 'person', archived = false): Subject => ({
  id,
  name,
  type,
  linkedUserId: null,
  archived,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});

const anna = subject('s-1', 'Anna', 'person');
const octavia = subject('s-2', 'Octavia', 'vehicle');
/** A member's canonical person: an ordinary person subject whose link makes it locked. */
const memberPerson = (id: string, name: string, userId = memberId): Subject => ({ ...subject(id, name, 'person'), linkedUserId: userId });
const memberPersonPath = (userId: string) => `${base}/members/${userId}/person`;

const page = (items: Subject[], nextCursor: string | null = null) => json(200, { items, nextCursor });
const etagged = (s: Subject, etag: string) => json(200, s, { ETag: etag });

const signedIn = {
  'GET /api/v1/session': json(200, session()),
  [`GET ${base}`]: json(200, household),
  ...emptyHome,
};

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  clearPendingSubjectCreates();
  sessionStorage.clear();
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openPeople() {
  await userEvent.click(await screen.findByRole('link', { name: 'People and things' }));
  return screen.findByRole('heading', { level: 1, name: 'People and things' });
}

/** A row's actions menu: its compact trigger is named for the row, and its panel is the group of the same name. */
const rowMenuName = (name: string) => `Actions for ${name}`;

type RowScope = Pick<typeof screen, 'findByRole' | 'getByRole'>;

/** Opens a row's menu and chooses Edit (English by default; pass the Czech row menu's own names for Czech tests). */
async function openRowEdit(main: RowScope, name: string, actions = { trigger: rowMenuName(name), edit: 'Edit' }) {
  await userEvent.click(await main.findByRole('button', { name: actions.trigger }));
  await userEvent.click(within(main.getByRole('group', { name: actions.trigger })).getByRole('button', { name: actions.edit }));
}

/** Opens a row's menu and chooses Archive, as a reader does. */
async function archiveSubject(main: ReturnType<typeof within>, name: string) {
  await userEvent.click(await main.findByRole('button', { name: rowMenuName(name) }));
  await userEvent.click(within(main.getByRole('group', { name: rowMenuName(name) })).getByRole('button', { name: 'Archive' }));
}

async function openAddForm() {
  await openPeople();
  await userEvent.click(await screen.findByRole('button', { name: 'Add' }));
  return screen.getByRole('form', { name: 'Add a person or thing' });
}

const sent = (requests: RecordedRequest[], method: string) => requests.filter((r) => r.method === method);

describe('navigation', () => {
  it('opens from home, focuses the heading, and goes back home with the Back button too', async () => {
    const fake = installFakeServer({ ...signedIn, [listKey]: page([anna]) });
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'People and things' })).toHaveAttribute('href', '/people');

    const heading = await openPeople();
    expect(heading).toHaveFocus();
    expect(window.location.pathname).toBe('/people');
    expect(await screen.findByText('Anna')).toBeVisible();
    expect(screen.queryByText(HOUSEHOLD_ID)).not.toBeInTheDocument();
    expect(fake.requests.find((r) => r.path === `${base}/subjects`)!.query.get('archived')).toBe('false');

    await userEvent.click(screen.getByRole('link', { name: /^Home$/ }));
    const home = await screen.findByRole('heading', { level: 1, name: 'Home' });
    expect(home).toHaveFocus();
    expect(window.location.pathname).toBe('/');

    window.history.back();
    expect(await screen.findByRole('heading', { level: 1, name: 'People and things' })).toBeVisible();
    window.history.back();
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  });

  it('opens straight on /people', async () => {
    window.history.replaceState(null, '', '/people');
    installFakeServer({ ...signedIn, [listKey]: page([anna]) });
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: 'People and things' })).toBeVisible();
    expect(await screen.findByText('Anna')).toBeVisible();
  });

  it('keeps Home calm with one obvious Add item action and one People and things link', async () => {
    installFakeServer(signedIn);
    renderApp();
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Add item' })).toHaveLength(1));
    expect(screen.getByRole('link', { name: 'People and things' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /^add$/i })).not.toBeInTheDocument();
  });
});

describe('list', () => {
  it('marks a household member’s person on a fresh visit without opening an editor', async () => {
    installFakeServer({
      ...signedIn,
      [listKey]: page([memberPerson('s-1', 'Anna')]),
      [membersKey]: membersResponse(),
    });
    renderApp();
    await openPeople();
    expect(await screen.findByText('Household member · member_one')).toBeVisible();
    expect(screen.getByText('Person')).toBeVisible();
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
  });

  it('shows a friendly empty state with an obvious add action', async () => {
    installFakeServer({ ...signedIn, [listKey]: page([]) });
    renderApp();
    await openPeople();
    expect(await screen.findByText('Nothing here yet.')).toBeVisible();
    expect(screen.getByText(/a child, your home, the car or a pet/)).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Add' })).toHaveLength(1);
  });

  it('still shows the empty state when page one has no rows', async () => {
    installFakeServer({ ...signedIn, [listKey]: page([]) });
    renderApp(); await openPeople();
    expect(await screen.findByText('Nothing here yet.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'First page' })).not.toBeInTheDocument();
  });

  it('shows name and a human type label for every type', async () => {
    installFakeServer({
      ...signedIn,
      [listKey]: page([
        anna,
        subject('a', 'Flat', 'home'),
        octavia,
        subject('b', 'Rex', 'pet'),
        subject('c', 'Piano', 'custom'),
      ]),
    });
    renderApp();
    await openPeople();
    const rows = within(await screen.findByRole('main')).getAllByRole('listitem');
    expect(rows.map((r) => r.querySelector('[data-subject-name]')!.textContent)).toEqual([
      'Anna',
      'Flat',
      'Octavia',
      'Rex',
      'Piano',
    ]);
    expect(rows.map((r) => r.querySelector('[data-subject-type]')!.textContent)).toEqual([
      'Person',
      'Home',
      'Vehicle',
      'Pet',
      'Other',
    ]);
    // The row tile is the real subject type and stays decorative; the type is still written out.
    expect(rows.map((r) => r.querySelector('[data-subject-icon]')!.getAttribute('data-subject-icon'))).toEqual([
      'person',
      'home',
      'vehicle',
      'pet',
      'custom',
    ]);
    expect(rows[0]!.querySelector('[data-subject-icon]')!.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByText(/subject|custom/i)).not.toBeInTheDocument();
  });

  it('a pending Next disables Add and row actions until that page resolves', async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    installFakeServer({ ...signedIn, [listKey]: (req) => req.query.get('cursor') ? pending : page([anna], 'p2') });
    renderApp(); await openPeople();
    const main = within(screen.getByRole('main'));
    const next = await main.findByRole('button', { name: 'Next page' });
    await userEvent.click(next);
    expect(main.getByRole('button', { name: 'Add' })).toBeDisabled();
    // Locked while the page loads: the menu trigger is aria-disabled (focusable), not removed or disabled.
    expect(main.getByRole('button', { name: 'Actions for Anna' })).toHaveAttribute('aria-disabled', 'true');
    await act(async () => { release(page([octavia])); await pending; });
    expect(await main.findByText('Octavia')).toBeVisible();
  });

  it('replaces subject pages and Previous returns exactly to page one without a cursor', async () => {
    const fake = installFakeServer({ ...signedIn, [listKey]: (req) => req.query.get('cursor') === 'abc' ? page([octavia]) : page([anna], 'abc') });
    renderApp(); await openPeople(); await screen.findByText('Anna');
    const main = within(screen.getByRole('main'));
    await userEvent.click(main.getByRole('button', { name: 'Next page' }));
    expect(await main.findByText('Octavia')).toBeVisible();
    expect(main.queryByText('Anna')).not.toBeInTheDocument();
    expect(main.getAllByRole('listitem')).toHaveLength(1);
    expect(main.getByText('Page 2')).toBeVisible();
    await userEvent.click(main.getByRole('button', { name: 'First page' }));
    expect(await main.findByText('Anna')).toBeVisible();
    expect(main.queryByText('Octavia')).not.toBeInTheDocument();
    expect(main.getAllByRole('listitem')).toHaveLength(1);
    const lists = fake.requests.filter((r) => r.method === 'GET' && r.path === `${base}/subjects` && r.query.get('limit') === '50');
    expect(lists.map((r) => r.query.get('cursor'))).toEqual([null, 'abc', null]);
  });

  it('keeps page two and its rows through an in-place locale change', async () => {
    const setterRef: LocaleSetterRef = { current: null };
    const fake = installFakeServer({ ...signedIn, [listKey]: (req) => req.query.get('cursor') === 'abc' ? page([octavia]) : page([anna], 'abc') });
    renderAppWithLocale(setterRef);
    await userEvent.click(await screen.findByRole('link', { name: 'People and things' }));
    const main = within(screen.getByRole('main'));
    await userEvent.click(await main.findByRole('button', { name: 'Next page' }));
    expect(await main.findByText('Octavia')).toBeVisible();
    expect(main.getByText('Page 2')).toBeVisible();
    const listsBefore = fake.requests.filter((request) => request.method === 'GET' && request.path === `${base}/subjects` && request.query.get('limit') === '50').length;
    await act(async () => { setterRef.current?.('cs'); });
    expect(await main.findByText(cs['subjects.page.number'].replace('{{n}}', '2'), { exact: true })).toBeVisible();
    expect(main.getByText('Octavia')).toBeVisible();
    expect(main.queryByText('Anna')).not.toBeInTheDocument();
    expect(fake.requests.filter((request) => request.method === 'GET' && request.path === `${base}/subjects` && request.query.get('limit') === '50')).toHaveLength(listsBefore);
  });

  it('replaces page rows rather than appending them', async () => {
    const first = [anna, octavia];
    const second = [subject('s-3', 'Milo'), subject('s-4', 'Rex', 'pet')];
    installFakeServer({ ...signedIn, [listKey]: (req) => req.query.get('cursor') === 'next' ? page(second) : page(first, 'next') });
    renderApp(); await openPeople();
    const main = within(screen.getByRole('main'));
    await userEvent.click(await main.findByRole('button', { name: 'Next page' }));
    await main.findByText('Milo');
    expect(main.queryByText('Anna')).not.toBeInTheDocument();
    expect(main.queryByText('Octavia')).not.toBeInTheDocument();
    expect(main.getAllByRole('listitem')).toHaveLength(second.length);
  });

  it('does not sign out when the initial People request resolves 401 after unmount', async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    const onSignedOut = vi.fn();
    installFakeServer({ ...signedIn, [listKey]: () => pending });
    const view = render(<I18nProvider><SignedInQueryProvider><div><button type="button">Placeholder route</button><SubjectsScreen userId={session().userId} householdId={HOUSEHOLD_ID} login={session().login} onSignedOut={onSignedOut} /></div></SignedInQueryProvider></I18nProvider>);
    view.unmount();
    await act(async () => { release(problem(401)); await pending; });
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it('leaving the screen aborts the subject editor read still on its way', async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    const fake = installFakeServer({ ...signedIn, [listKey]: page([anna]), [itemKey('s-1')]: () => pending });
    renderApp(); await openPeople();
    await openRowEdit(screen, 'Anna');
    await waitFor(() => expect(fake.requests.some((r) => r.path === `${base}/subjects/s-1`)).toBe(true));
    const editorRead = fake.requests.find((r) => r.path === `${base}/subjects/s-1`)!;
    await userEvent.click(screen.getByRole('link', { name: 'Home' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    expect(editorRead.signal.aborted, 'the editor read is aborted when the People screen is left').toBe(true);
    await act(async () => { release(json(200, anna, { ETag: '"4"' })); await pending; });
  });

  it('does not sign out when a Next page request resolves 401 after leaving the screen', async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    installFakeServer({ ...signedIn, [listKey]: (req) => req.query.get('cursor') === 'p2' ? pending : page([anna], 'p2') });
    renderApp(); await openPeople();
    await userEvent.click(await within(screen.getByRole('main')).findByRole('button', { name: 'Next page' }));
    await userEvent.click(screen.getByRole('link', { name: 'Home' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    await act(async () => { release(problem(401)); await pending; });
    expect(screen.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: /sign in/i })).not.toBeInTheDocument();
  });

  it('retry after a page-two archive conflict resets the page and uses page-one cursor', async () => {
    let initialLists = 0;
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: (req) => {
        if (req.query.get('limit') === '100') return page([]);
        if (req.query.get('archived') === 'true') return page([]);
        if (!req.query.get('cursor')) { initialLists += 1; return page([anna], 'p2'); }
        return req.query.get('cursor') === 'p2' ? page([octavia], null) : problem(400);
      },
      [itemKey('s-2')]: etagged(octavia, '"1"'),
      [itemKey('s-2', 'PATCH')]: problem(412),
    });
    renderApp(); await openPeople();
    const main = within(screen.getByRole('main'));
    await userEvent.click(main.getByRole('button', { name: 'Next page' }));
    await main.findByText('Octavia');
    await archiveSubject(main, 'Octavia');
    expect(await main.findByText('This person or thing changed. The list has been refreshed.')).toBeVisible();
    expect(await main.findByText('Anna')).toBeVisible();
    expect(main.getByText('Page 1')).toBeVisible();
    expect(main.getByRole('button', { name: 'Next page' })).toBeVisible();
    const before = fake.requests.filter((request) => request.method === 'GET' && request.path === `${base}/subjects`).length;
    await userEvent.click(main.getByRole('button', { name: 'Next page' }));
    await main.findByText('Octavia');
    const requests = fake.requests.filter((request) => request.method === 'GET' && request.path === `${base}/subjects` && request.query.get('limit') === '50');
    expect(requests.at(-1)?.query.get('cursor')).toBe('p2');
    expect(fake.requests.filter((request) => request.method === 'GET' && request.path === `${base}/subjects`).length).toBeGreaterThan(before);
    expect(initialLists).toBe(2);
  });

  it('a failed load is retryable', async () => {
    let calls = 0;
    installFakeServer({
      ...signedIn,
      [listKey]: (req) => req.query.get('limit') === '100' ? page([]) : (++calls === 1 ? problem(503) : page([anna])),
    });
    renderApp();
    await openPeople();
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Anna')).toBeVisible();
  });

  it('announces a failed load through a persistent polite host and clears it after a successful retry', async () => {
    let calls = 0;
    installFakeServer({
      ...signedIn,
      [listKey]: (req) => req.query.get('limit') === '100' ? page([]) : (++calls === 1 ? problem(503) : page([anna])),
    });
    renderApp();
    await openPeople();
    const host = document.querySelector<HTMLElement>('main p.sr-only[aria-live="polite"][aria-atomic="true"]');
    expect(host).not.toBeNull();
    // Exactly the sentence the visible notice shows; an extra title would be heard but never seen.
    await waitFor(() => expect(host?.textContent).toBe('This couldn’t be loaded. Try again in a moment.'));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Anna')).toBeVisible();
    // Same mounted node: the host persists across states and is emptied, never remounted pre-populated.
    expect(document.querySelector('main p.sr-only[aria-live="polite"][aria-atomic="true"]')).toBe(host);
    expect(host).toHaveTextContent('');
  });

  it('401 returns to sign-in', async () => {
    installFakeServer({
      ...signedIn,
      // Home also lists subjects; only the People and things screen's own list load is refused.
      [listKey]: (req: RecordedRequest) => (req.documentPath === '/people' ? problem(401) : page([])),
      'GET /api/v1/auth/setup': json(200, { required: false }),
    });
    renderApp();
    await screen.findByRole('button', { name: 'Add item' });
    await userEvent.click(screen.getByRole('link', { name: 'People and things' }));
    expect(await screen.findByLabelText('Password')).toBeVisible();
    expect(screen.getByRole('heading', { level: 1, name: 'Welcome back' })).toHaveFocus();
    expect(window.location.pathname).toBe('/');
  });
});

/**
 * V5-07 slice: the calm list. Rows are one flat divided list (as on Home and All items), a row names the record
 * and exactly one metadata line, and the screen keeps one compact band. These assertions lock that structure.
 */
describe('calm list structure', () => {
  it('lists people and things as flat divided rows, each with one soft subject tile and no card', async () => {
    installFakeServer({ ...signedIn, [listKey]: page([anna, octavia]) });
    renderApp();
    await openPeople();
    const list = (await screen.findByText('Anna')).closest('ul')!;
    expect(list).toHaveClass('divide-y', 'divide-line');
    expect(list.className).not.toMatch(/rounded-2xl/);
    expect(list.className).not.toMatch(/bg-raised/);
    // The tile is the one decorative surface per row; the list itself stays flat.
    const tiles = list.querySelectorAll('[data-subject-icon]');
    expect(tiles).toHaveLength(2);
    tiles.forEach((tile) => expect(tile.closest('.bg-sand')).not.toBeNull());
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  });

  it('keeps the type and the household member on one quiet metadata line', async () => {
    installFakeServer({ ...signedIn, [listKey]: page([memberPerson('s-1', 'Anna')]), [membersKey]: membersResponse() });
    renderApp();
    await openPeople();
    const row = (await screen.findByText('Anna')).closest('li')!;
    const name = row.querySelector('[data-subject-name]')!;
    const meta = row.querySelector('[data-subject-type]')!.closest('p')!;
    expect(meta).not.toBe(name);
    expect(meta).toContainElement(row.querySelector('[data-subject-member]'));
    expect(meta).toHaveTextContent('Person · Household member · member_one');
    // Two text lines per row: the name and that one metadata line, nothing else.
    expect(row.querySelectorAll('p')).toHaveLength(2);
  });

  it('keeps Add on the title line instead of wrapping it below the heading', async () => {
    installFakeServer({ ...signedIn, [listKey]: page([anna]) });
    renderApp();
    const heading = await openPeople();
    const band = heading.parentElement!;
    expect(band).toContainElement(screen.getByRole('button', { name: 'Add' }));
    expect(band).toHaveClass('flex');
    // No wrapping: the title column gives way (and wraps its own words) before the action drops to its own line.
    expect(band.className).not.toMatch(/flex-wrap/);
  });

  it('offers the archived view as a quiet control rather than a filled pill', async () => {
    installFakeServer({ ...signedIn, [listKey]: page([anna]) });
    renderApp();
    await openPeople();
    const toggle = await screen.findByRole('button', { name: 'Show archived' });
    expect(toggle).toHaveClass('min-h-11');
    expect(toggle.classList.contains('bg-sand')).toBe(false);
    expect(toggle.classList.contains('rounded-full')).toBe(false);
    // A secondary control reads quieter than the list: the muted tone must survive the size override.
    expect(toggle).toHaveClass('text-muted');
    expect(toggle.classList.contains('text-ink')).toBe(false);
  });

  it('names the archived view with its heading and no decorative subtitle', async () => {
    installFakeServer({ ...signedIn, [listKey]: (req) => page(req.query.get('archived') === 'true' ? [subject('s-9', 'Old car', 'vehicle', true)] : [anna]) });
    renderApp();
    await openPeople();
    await userEvent.click(await screen.findByRole('button', { name: 'Show archived' }));
    expect(await screen.findByRole('heading', { name: 'Archived' })).toBeVisible();
    expect(screen.queryByText('Archived ones stay out of the way. You can restore them any time.')).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Restore Old car' })).toBeVisible();
  });
});

describe('add', () => {
  it('preserves a newer uncertain subject create after an obsolete successful response', async () => {
    let releaseOriginal!: (response: Response) => void;
    const originalResponse = new Promise<Response>((resolve) => { releaseOriginal = resolve; });
    let createCount = 0;
    const fake = installFakeServer({
      ...signedIn, [listKey]: page([]), [membersKey]: membersResponse(),
      [createKey]: (request) => {
        createCount++;
        if (createCount === 1) return originalResponse;
        if (createCount === 2) return json(201, subject('a', JSON.parse(request.body).name));
        if (createCount === 3) return json(503);
        return json(201, subject('b', JSON.parse(request.body).name));
      },
    });
    const firstMount = renderApp();
    let form = await openAddForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'Attempt A');
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(sent(fake.requests, 'POST')).toHaveLength(1));
    const originalPost = sent(fake.requests, 'POST')[0]!;
    const originalKey = originalPost.headers.get('Idempotency-Key')!;
    firstMount.unmount();

    renderApp();
    await userEvent.click(await screen.findByRole('link', { name: 'People and things' }));
    form = await screen.findByRole('form', { name: 'Add a person or thing' });
    await userEvent.click(within(form).getByRole('button', { name: 'Check again' }));
    await screen.findByText('Attempt A was added.');
    form = await openAddForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'Attempt B');
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(within(form).getByRole('button', { name: 'Check again' })).toBeVisible());
    const storageKey = `tendo.pendingSubjectCreate.v1:${session().userId}:${HOUSEHOLD_ID}`;
    const bStored = JSON.parse(sessionStorage.getItem(storageKey)!);
    const posts = sent(fake.requests, 'POST');
    expect(posts).toHaveLength(3);
    expect(posts[1]!.headers.get('Idempotency-Key')).toBe(originalKey);
    expect(JSON.parse(posts[1]!.body)).toEqual(JSON.parse(originalPost.body));
    expect(bStored).toEqual({ version: 1, key: posts[2]!.headers.get('Idempotency-Key'), body: { name: 'Attempt B', type: 'person' } });

    await act(async () => { releaseOriginal(json(201, subject('late-a', 'Attempt A'))); });
    expect(JSON.parse(sessionStorage.getItem(storageKey)!)).toEqual(bStored);
    expect(within(form).getByRole('button', { name: 'Check again' })).toBeVisible();
    expect(sent(fake.requests, 'POST')).toHaveLength(3);
    await userEvent.click(within(form).getByRole('button', { name: 'Check again' }));
    await screen.findByText('Attempt B was added.');
    const finalPosts = sent(fake.requests, 'POST');
    expect(finalPosts).toHaveLength(4);
    expect(finalPosts[3]!.headers.get('Idempotency-Key')).toBe(bStored.key);
    expect(JSON.parse(finalPosts[3]!.body)).toEqual(bStored.body);
  });

  it('does not let an obsolete definitive rejection clear a newer uncertain subject create', async () => {
    let releaseOriginal!: (response: Response) => void;
    const originalResponse = new Promise<Response>((resolve) => { releaseOriginal = resolve; });
    let createCount = 0;
    const fake = installFakeServer({
      ...signedIn, [listKey]: page([]), [membersKey]: membersResponse(),
      [createKey]: () => ++createCount === 1 ? originalResponse : createCount === 2
        ? json(201, subject('a', 'Attempt A'))
        : json(503),
    });
    const firstMount = renderApp();
    let form = await openAddForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'Attempt A');
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(sent(fake.requests, 'POST')).toHaveLength(1));
    firstMount.unmount();
    renderApp();
    await userEvent.click(await screen.findByRole('link', { name: 'People and things' }));
    form = await screen.findByRole('form', { name: 'Add a person or thing' });
    await userEvent.click(within(form).getByRole('button', { name: 'Check again' }));
    await screen.findByText('Attempt A was added.');
    form = await openAddForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'Attempt B');
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(within(form).getByRole('button', { name: 'Check again' })).toBeVisible());
    const storageKey = `tendo.pendingSubjectCreate.v1:${session().userId}:${HOUSEHOLD_ID}`;
    const bStored = JSON.parse(sessionStorage.getItem(storageKey)!);
    await act(async () => { releaseOriginal(json(422, { type: 'about:blank', title: 'Validation Failed', status: 422, code: 'idempotency_key_reused' })); });
    expect(JSON.parse(sessionStorage.getItem(storageKey)!)).toEqual(bStored);
    expect(within(form).getByRole('button', { name: 'Check again' })).toBeVisible();
    expect(sent(fake.requests, 'POST')).toHaveLength(3);
  });

  // A create is not a cancellable read: leaving People does not abort the POST, because the attempt is already stored
  // and the server may have committed it. Its answer settles the stored attempt, so a return does not replay it.
  it('a create still pending when People is left completes, and its stored attempt is not replayed on return', async () => {
    let releaseCreate!: (response: Response) => void;
    const pendingCreate = new Promise<Response>((resolve) => { releaseCreate = resolve; });
    const fake = installFakeServer({ ...signedIn, [listKey]: page([]), [membersKey]: membersResponse(), [createKey]: () => pendingCreate });
    renderApp();
    const form = await openAddForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'Leaving Lena');
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(sent(fake.requests, 'POST')).toHaveLength(1));
    const storageKey = `tendo.pendingSubjectCreate.v1:${session().userId}:${HOUSEHOLD_ID}`;
    expect(JSON.parse(sessionStorage.getItem(storageKey)!).body).toEqual({ name: 'Leaving Lena', type: 'person' });
    const post = sent(fake.requests, 'POST')[0]!;

    await userEvent.click(screen.getByRole('link', { name: 'Home' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    expect(post.signal.aborted, 'a pending create is not aborted by leaving the screen').toBe(false);

    await act(async () => { releaseCreate(json(201, subject('s-lena', 'Leaving Lena'), { ETag: '"1"' })); await pendingCreate; });
    expect(sessionStorage.getItem(storageKey)).toBeNull();

    await openPeople();
    expect(sent(fake.requests, 'POST')).toHaveLength(1);
    expect(await screen.findByRole('button', { name: 'Add' })).toBeVisible();
  });

  it('creates a person with the exact body and shows it in the list', async () => {
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([]),
      [membersKey]: membersResponse(),
      [createKey]: json(201, subject('s-9', 'Zuzka'), { ETag: '"1"' }),
    });
    renderApp();
    const form = await openAddForm();
    expect(within(form).getByRole('radio', { name: 'Person' })).toBeChecked();
    for (const label of ['Person', 'Home', 'Vehicle', 'Pet', 'Other']) {
      expect(within(form).getByRole('radio', { name: label })).toBeVisible();
    }
    expect(within(form).getAllByRole('textbox')).toHaveLength(1);
    // A member's person is created with the membership, so the create form never offers an account link.
    expect(within(form).queryByRole('combobox')).not.toBeInTheDocument();
    await userEvent.type(within(form).getByLabelText('Name'), '  Zuzka ');
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));

    expect(await screen.findByText('Zuzka was added.')).toBeVisible();
    const post = sent(fake.requests, 'POST')[0]!;
    expect(post.path).toBe(`${base}/subjects`);
    expect(JSON.parse(post.body)).toEqual({ name: '  Zuzka ', type: 'person' });
    expect(post.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f]{32}$/);
    await screen.findByText('Zuzka');
    const row = within(screen.getByRole('main')).getByText('Zuzka').closest('li')!;
    expect(row).toHaveTextContent('Person');
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    expect(screen.queryByText('Nothing here yet.')).not.toBeInTheDocument();
  });

  it('recovers a stored create after remount and drops a legacy account link from the replay', async () => {
    const key = 'a'.repeat(32);
    const pending = { version: 1, key, body: { name: 'Stored linked', type: 'person', linkedUserId: memberId } };
    const storedBody = { name: 'Stored linked', type: 'person' };
    sessionStorage.setItem(`tendo.pendingSubjectCreate.v1:${session().userId}:${HOUSEHOLD_ID}`, JSON.stringify(pending));
    let postCalls = 0;
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([]),
      [membersKey]: problem(503),
      [createKey]: () => {
        postCalls++;
        expect(JSON.parse(sessionStorage.getItem(`tendo.pendingSubjectCreate.v1:${session().userId}:${HOUSEHOLD_ID}`)!)).toEqual(pending);
        return postCalls === 1 ? Promise.reject(new Error('offline')) : json(201, subject('from-storage', 'Stored linked'));
      },
    });
    cleanup();
    const firstMount = renderApp();
    await userEvent.click(await screen.findByRole('link', { name: 'People and things' }));
    const firstForm = await screen.findByRole('form', { name: 'Add a person or thing' });
    await screen.findByRole('button', { name: 'Check again' });
    await userEvent.click(within(firstForm).getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(sent(fake.requests, 'POST')).toHaveLength(1));
    const first = sent(fake.requests, 'POST')[0]!;
    expect(JSON.parse(first.body)).toEqual(storedBody);
    expect(first.headers.get('Idempotency-Key')).toBe(key);
    await screen.findByRole('button', { name: 'Check again' });
    firstMount.unmount();
    clearPendingSubjectCreates();
    sessionStorage.setItem(`tendo.pendingSubjectCreate.v1:${session().userId}:${HOUSEHOLD_ID}`, JSON.stringify(pending));
    renderApp();
    await userEvent.click(await screen.findByRole('button', { name: 'Check again' }));
    await screen.findByText('Stored linked was added.');
    const posts = sent(fake.requests, 'POST');
    expect(posts).toHaveLength(2);
    expect(posts[1]!.headers.get('Idempotency-Key')).toBe(key);
    expect(JSON.parse(posts[1]!.body)).toEqual(storedBody);
  });

  it('persists the exact attempt before the first POST without an account link', async () => {
    let posts = 0;
    const key = 'b'.repeat(32);
    // Captured inside the handler and asserted outside: a throw in the handler would surface as a network error.
    const storedAtPost: Array<{ raw: string | null; requestKey: string | null }> = [];
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([]),
      [membersKey]: membersResponse(),
      [createKey]: (req) => {
        posts++;
        storedAtPost.push({
          raw: sessionStorage.getItem(`tendo.pendingSubjectCreate.v1:${session().userId}:${HOUSEHOLD_ID}`),
          requestKey: req.headers.get('Idempotency-Key'),
        });
        return posts === 1 ? Promise.reject(new Error('offline')) : json(201, subject('lena', 'Lena'));
      },
    });
    vi.spyOn(crypto, 'getRandomValues').mockImplementation((array) => { (array as Uint8Array).fill(0xbb); return array; });
    renderApp();
    const form = await openAddForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'Lena');
    expect(within(form).queryByRole('combobox')).not.toBeInTheDocument();
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(storedAtPost).toHaveLength(1));
    expect(storedAtPost[0]!.raw).not.toBeNull();
    const storedFirst = JSON.parse(storedAtPost[0]!.raw!);
    expect(storedFirst.body).toEqual({ name: 'Lena', type: 'person' });
    expect(storedFirst.key).toBe(key);
    expect(storedAtPost[0]!.requestKey).toBe(key);
    const first = sent(fake.requests, 'POST')[0]!;
    expect(JSON.parse(first.body)).toEqual({ name: 'Lena', type: 'person' });
    expect(JSON.parse(sessionStorage.getItem(`tendo.pendingSubjectCreate.v1:${session().userId}:${HOUSEHOLD_ID}`)!).body).toEqual({ name: 'Lena', type: 'person' });
    await userEvent.click(await screen.findByRole('button', { name: 'Check again' }));
    await screen.findByText('Lena was added.');
    expect(JSON.parse(sent(fake.requests, 'POST')[1]!.body)).toEqual({ name: 'Lena', type: 'person' });
    expect(sessionStorage.getItem(`tendo.pendingSubjectCreate.v1:${session().userId}:${HOUSEHOLD_ID}`)).toBeNull();
  });

  it('sends the chosen type; "Other" is custom', async () => {
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([]),
      [membersKey]: membersResponse(),
      [createKey]: json(201, subject('s-9', 'Piano', 'custom')), 
    });
    renderApp();
    const form = await openAddForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'Piano');
    await userEvent.click(within(form).getByRole('radio', { name: 'Other' }));
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await screen.findByText('Piano was added.');
    expect(JSON.parse(sent(fake.requests, 'POST')[0]!.body)).toEqual({ name: 'Piano', type: 'custom' });
  });

  it('asks for an empty name without calling the server', async () => {
    const fake = installFakeServer({ ...signedIn, [listKey]: page([]) });
    renderApp();
    const form = await openAddForm();
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    const alert = await within(form).findByRole('alert');
    expect(alert).toHaveTextContent('Enter a name.');
    const input = within(form).getByLabelText('Name');
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input.getAttribute('aria-describedby')).toBe(alert.id);
    expect(sent(fake.requests, 'POST')).toHaveLength(0);
  });

  it.each([
    ['invalid_length', 'The name needs to be 1 to 100 characters long.'],
    ['invalid_characters', 'The name has a character that isn’t allowed, like a line break. Try plain text.'],
  ])('422 %s on name shows a field error, focus and aria', async (code, message) => {
    installFakeServer({
      ...signedIn,
      [listKey]: page([]),
      [createKey]: problem(422, { field: 'name', code }),
    });
    renderApp();
    const form = await openAddForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'x');
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    const alert = await within(form).findByRole('alert');
    await waitFor(() => expect(alert).toHaveTextContent(message));
    const input = within(form).getByLabelText('Name');
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input.getAttribute('aria-describedby')).toBe(alert.id);
    expect(input).toHaveValue('x');
    expect(within(form).getByRole('button', { name: 'Add' })).toBeEnabled();
  });

  it('422 invalid_type focuses the type choice', async () => {
    installFakeServer({
      ...signedIn,
      [listKey]: page([]),
      [createKey]: problem(422, { field: 'type', code: 'invalid_type' }),
    });
    renderApp();
    const form = await openAddForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'x');
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    const alert = await within(form).findByRole('alert');
    await waitFor(() => expect(alert).toHaveTextContent('Pick one of the options.'));
    expect(within(form).getByRole('radio', { name: 'Person' })).toHaveFocus();
    expect(within(form).getByRole('radiogroup')).toHaveAttribute('aria-invalid', 'true');
    expect(within(form).getByRole('radiogroup').getAttribute('aria-describedby')).toBe(alert.id);
  });

  it('5xx keeps the form and says to try again', async () => {
    installFakeServer({ ...signedIn, [listKey]: page([]), [createKey]: problem(503) });
    renderApp();
    const form = await openAddForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'Zuzka');
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    expect(await within(form).findByText('We couldn’t confirm this was saved.')).toBeVisible();
    expect(within(form).getByRole('button', { name: 'Check again' })).toBeVisible();
    expect(within(form).getByLabelText('Name')).toHaveValue('Zuzka');
    expect(within(form).getByLabelText('Name')).toBeDisabled();
  });

  it('retries an uncertain create with the stored key and body regardless of later form edits', async () => {
    let posts = 0;
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([]),
      [createKey]: (req) => ++posts === 1 ? Promise.reject(new Error('offline')) : json(201, subject('s-retry', JSON.parse(req.body).name)),
    });
    renderApp();
    const form = await openAddForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'Original');
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    const first = sent(fake.requests, 'POST')[0]!;
    const storedBody = JSON.parse(first.body);
    const retry = within(screen.getByRole('form')).getByRole('button', { name: 'Check again' });
    await waitFor(() => expect(within(screen.getByRole('form')).getByText('We couldn’t confirm this was saved.').closest('[role="status"]')).toHaveFocus());
    await userEvent.click(retry);
    expect(await screen.findByText('Original was added.')).toBeVisible();
    const postsSent = sent(fake.requests, 'POST');
    expect(postsSent).toHaveLength(2);
    expect(postsSent[1]!.headers.get('Idempotency-Key')).toBe(first.headers.get('Idempotency-Key'));
    expect(JSON.parse(postsSent[1]!.body)).toEqual(storedBody);
  });

  it('422 field validation clears the attempt and a corrected submit gets a new key', async () => {
    let calls = 0;
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([]),
      [createKey]: (req) => ++calls === 1 ? problem(422, { field: 'name', code: 'invalid_length' }) : json(201, subject('s-fixed', JSON.parse(req.body).name)),
    });
    renderApp();
    const form = await openAddForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'x');
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await within(form).findByRole('alert');
    const first = sent(fake.requests, 'POST')[0]!;
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('x was added.')).toBeVisible();
    const posts = sent(fake.requests, 'POST');
    expect(posts[1]!.headers.get('Idempotency-Key')).not.toBe(first.headers.get('Idempotency-Key'));
  });

  it('401 on create returns to sign-in', async () => {
    installFakeServer({
      ...signedIn,
      [listKey]: page([]),
      [createKey]: problem(401),
      'GET /api/v1/auth/setup': json(200, { required: false }),
    });
    renderApp();
    const form = await openAddForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'Zuzka');
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    expect(await screen.findByLabelText('Password')).toBeVisible();
  });

  it('keeps the Add dialog open while the POST is pending, then allows dismissal after failure', async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    installFakeServer({ ...signedIn, [listKey]: page([]), [createKey]: () => pending });
    renderApp();
    const form = await openAddForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'Zuzka');
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    const dialog = screen.getByRole('dialog');
    const headerCancel = dialog.querySelector<HTMLButtonElement>('header button')!;
    expect(headerCancel).toBeDisabled();
    dialog.dispatchEvent(new Event('cancel', { bubbles: false, cancelable: true }));
    expect(dialog).toBeInTheDocument();
    await act(async () => { release(problem(503)); await pending; });
    expect(await within(form).findByText('We couldn’t confirm this was saved.')).toBeVisible();
    expect(headerCancel).toBeEnabled();
    await userEvent.click(headerCancel);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('focuses the Name field when the Add dialog opens', async () => {
    installFakeServer({ ...signedIn, [listKey]: page([]) });
    renderApp();
    const form = await openAddForm();
    expect(within(form).getByLabelText('Name')).toHaveFocus();
  });

  it('cannot be submitted twice while pending', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([]),
      [createKey]: async () => {
        await gate;
        return json(201, subject('s-9', 'Zuzka'));
      },
    });
    renderApp();
    const form = await openAddForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'Zuzka{Enter}');
    expect(await within(form).findByRole('button', { name: 'Adding…' })).toBeDisabled();
    await userEvent.type(within(form).getByLabelText('Name'), '{Enter}');
    expect(sent(fake.requests, 'POST')).toHaveLength(1);
    release();
    expect(await screen.findByText('Zuzka was added.')).toBeVisible();
    expect(sent(fake.requests, 'POST')).toHaveLength(1);
  });
});

describe('edit', () => {
  it('reads the subject first, then PATCHes with the ETag from that read and only the changed fields', async () => {
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([anna, octavia]),
      [itemKey('s-2')]: etagged(octavia, '"7"'),
      [itemKey('s-2', 'PATCH')]: json(200, subject('s-2', 'Škoda Octavia', 'vehicle'), { ETag: '"8"' }),
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Octavia');
    const form = await screen.findByRole('form', { name: 'Edit Octavia' });
    expect(within(form).getByLabelText('Name')).toHaveValue('Octavia');
    expect(within(form).getByRole('radio', { name: 'Vehicle' })).toBeChecked();
    const name = within(form).getByLabelText('Name');
    await userEvent.clear(name);
    await userEvent.type(name, 'Škoda Octavia');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Škoda Octavia')).toBeVisible();
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    const calls = fake.requests.filter((r) => r.path === `${base}/subjects/s-2`);
    expect(calls.map((r) => r.method)).toEqual(['GET', 'PATCH']);
    expect(calls[1]!.headers.get('If-Match')).toBe('"7"');
    expect(JSON.parse(calls[1]!.body)).toEqual({ name: 'Škoda Octavia' });
  });

  it('edits only the name of a member’s person and hides archive, type and account controls', async () => {
    const linked = memberPerson('s-1', 'Anna');
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([linked]),
      [membersKey]: membersResponse(),
      [itemKey('s-1')]: etagged(linked, '"1"'),
      [itemKey('s-1', 'PATCH')]: json(200, { ...linked, name: 'Anna Marie' }, { ETag: '"2"' }),
    });
    renderApp();
    await openPeople();
    expect(await screen.findByText('Household member · member_one')).toBeVisible();
    await openRowEdit(screen, 'Anna');
    const form = await screen.findByRole('form', { name: 'Edit Anna' });

    expect(within(form).queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(within(form).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(form).queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
    expect(within(form).getByText(/linked to a household member’s account/)).toBeVisible();

    await userEvent.type(within(form).getByLabelText('Name'), ' Marie');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Anna Marie')).toBeVisible();
    const patch = sent(fake.requests, 'PATCH')[0]!;
    expect(patch.headers.get('If-Match')).toBe('"1"');
    expect(JSON.parse(patch.body)).toEqual({ name: 'Anna Marie' });
  });

  it('keeps a member-person name edit working when the members list is unavailable', async () => {
    const linked = memberPerson('s-1', 'Anna');
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([linked]),
      [membersKey]: problem(503),
      [itemKey('s-1')]: etagged(linked, '"6"'),
      [itemKey('s-1', 'PATCH')]: json(200, { ...linked, name: 'Anna Marie' }),
    });
    renderApp();
    await openPeople();
    expect(await screen.findByText('Household member')).toBeVisible();
    await openRowEdit(screen, 'Anna');
    const form = await screen.findByRole('form', { name: 'Edit Anna' });
    await waitFor(() => expect(fake.requests.find((request) => request.method === 'GET' && request.path === `${base}/members`)).toBeDefined());
    await userEvent.type(within(form).getByLabelText('Name'), ' Marie');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(JSON.parse(sent(fake.requests, 'PATCH')[0]!.body)).toEqual({ name: 'Anna Marie' });
  });

  it('shows a clear message when the server says the member person is locked', async () => {
    installFakeServer({
      ...signedIn,
      [listKey]: page([memberPerson('s-1', 'Anna')]),
      [membersKey]: membersResponse(),
      [itemKey('s-1')]: etagged(memberPerson('s-1', 'Anna'), '"9"'),
      [itemKey('s-1', 'PATCH')]: problem(409, { code: 'member_person_locked' }),
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Anna');
    const form = await screen.findByRole('form', { name: 'Edit Anna' });
    await userEvent.type(within(form).getByLabelText('Name'), ' Marie');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(/is linked to a household member/);
    expect(within(form).getByLabelText('Name')).toHaveValue('Anna Marie');
  });

  it('explains a refused link to a member who already has a person', async () => {
    installFakeServer({
      ...signedIn,
      [listKey]: page([anna]),
      [itemKey('s-1')]: etagged(anna, '"9"'),
      [itemKey('s-1', 'PATCH')]: problem(409, { code: 'member_person_exists' }),
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Anna');
    const form = await screen.findByRole('form', { name: 'Edit Anna' });
    await userEvent.type(within(form).getByLabelText('Name'), ' Marie');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(/already has an entry/);
  });

  it('loads every member page for row markers and stops at the page cap', async () => {
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([memberPerson('s-1', 'Anna', 'member-page-two')]),
      [membersKey]: (req) => req.query.get('cursor') === 'next'
        ? json(200, { items: [{ userId: 'member-page-two', login: 'member_two', role: 'member' }], nextCursor: null })
        : json(200, { items: [{ userId: memberId, login: 'member_one', role: 'member' }], nextCursor: 'next' }),
    });
    renderApp();
    await openPeople();
    expect(await screen.findByText('Household member · member_two')).toBeVisible();
    const memberRequests = fake.requests.filter((request) => request.method === 'GET' && request.path === `${base}/members`);
    // Home and People each walk the member list; every walk pages null then next.
    expect(memberRequests.map((request) => request.query.get('cursor')).slice(-2)).toEqual([null, 'next']);

    cleanup();
    const capped = installFakeServer({
      ...signedIn,
      [listKey]: page([]),
      [membersKey]: (req) => json(200, { items: [], nextCursor: `cursor-${req.query.get('cursor') ?? 'start'}` }),
    });
    window.history.replaceState(null, '', '/people');
    renderApp();
    await screen.findByRole('heading', { level: 1, name: 'People and things' });
    await waitFor(() => expect(capped.requests.filter((request) => request.method === 'GET' && request.path === `${base}/members`).length).toBe(20));
  });

  it('allows saving while member loading is unresolved', async () => {
    let release!: (response: Response) => void;
    const waiting = new Promise<Response>((resolve) => { release = resolve; });
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([]),
      [membersKey]: () => waiting,
      [createKey]: json(201, subject('s-save-first', 'Solo')),
    });
    renderApp();
    const form = await openAddForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'Solo');
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Solo was added.')).toBeVisible();
    release(membersResponse());
    expect(sent(fake.requests, 'POST')).toHaveLength(1);
  });

  it('ignores an obsolete successful member result after switching editors', async () => {
    let releaseObsolete!: (response: Response) => void;
    const obsoleteMembers = new Promise<Response>((resolve) => { releaseObsolete = resolve; });
    let defer = false;
    let memberCall = 0;
    const currentMembers = () => json(200, { items: [{ userId: 'fresh-user', login: 'fresh_member', role: 'member' }], nextCursor: null });
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([anna]),
      [membersKey]: () => {
        memberCall++;
        if (defer) return obsoleteMembers;
        return memberCall <= 2 ? membersResponse() : currentMembers();
      },
      [itemKey('s-1')]: etagged(anna, '"1"'),
    });
    renderApp();
    await openPeople();
    defer = true;
    await openRowEdit(screen, 'Anna');
    const obsoleteForm = await screen.findByRole('form', { name: 'Edit Anna' });
    await waitFor(() => expect(fake.requests.filter((request) => request.method === 'GET' && request.path === `${base}/members`).length).toBeGreaterThan(1));
    await userEvent.click(within(obsoleteForm).getByRole('button', { name: 'Cancel' }));
    defer = false;
    await openRowEdit(screen, 'Anna');
    const form = await screen.findByRole('form', { name: 'Edit Anna' });
    const dialog = within(form.closest('dialog')!);
    await userEvent.click(dialog.getByRole('button', { name: 'This is a household member…' }));
    await waitFor(() => expect(dialog.getByRole('option', { name: 'fresh_member' })).toBeInTheDocument());
    await act(async () => { releaseObsolete(json(200, { items: [{ userId: 'obsolete-user', login: 'obsolete_member', role: 'member' }], nextCursor: null })); });
    expect(within(form.closest('dialog')!).getByRole('option', { name: 'fresh_member' })).toBeInTheDocument();
    expect(within(form.closest('dialog')!).queryByRole('option', { name: 'obsolete_member' })).not.toBeInTheDocument();
    expect(fake.requests.filter((request) => request.method === 'GET' && request.path === `${base}/members`).length).toBeGreaterThan(2);
  });

  it('ignores an obsolete member 401 after switching editors', async () => {
    let releaseObsolete!: (response: Response) => void;
    const obsolete = new Promise<Response>((resolve) => { releaseObsolete = resolve; });
    let deferFirstEditor = false;
    let deferredStarted = false;
    const bea = subject('s-3', 'Bea');
    const currentMembers = () => json(200, { items: [{ userId: 'current-user', login: 'current_member', role: 'member' }], nextCursor: null });
    installFakeServer({
      ...signedIn,
      [listKey]: page([anna, bea]),
      [membersKey]: () => {
        if (deferFirstEditor) { deferredStarted = true; return obsolete; }
        return currentMembers();
      },
      [itemKey('s-1')]: etagged(anna, '"1"'),
      [itemKey('s-3')]: etagged(bea, '"1"'),
    });
    renderApp();
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    await openPeople();
    deferFirstEditor = true;
    await openRowEdit(screen, 'Anna');
    const firstForm = await screen.findByRole('form', { name: 'Edit Anna' });
    await waitFor(() => expect(deferredStarted).toBe(true));
    await userEvent.click(within(firstForm).getByRole('button', { name: 'Cancel' }));
    deferFirstEditor = false;
    await openRowEdit(screen, 'Bea');
    const currentForm = await screen.findByRole('form', { name: 'Edit Bea' });
    const currentDialog = within(currentForm.closest('dialog')!);
    await userEvent.click(currentDialog.getByRole('button', { name: 'This is a household member…' }));
    await waitFor(() => expect(currentDialog.getByRole('option', { name: 'current_member' })).toBeInTheDocument());
    await act(async () => { releaseObsolete(problem(401)); });
    expect(currentDialog.getByRole('option', { name: 'current_member' })).toBeInTheDocument();
    expect(currentDialog.queryByRole('option', { name: 'member_one' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
  });

  it('ignores a member 401 after navigating away while App remains mounted', async () => {
    window.history.replaceState(null, '', '/people');
    let release!: (response: Response) => void;
    const delayed = new Promise<Response>((resolve) => { release = resolve; });
    let calls = 0;
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([]),
      [membersKey]: () => ++calls === 1 ? delayed : membersResponse(),
    });
    const memberRequests = () => fake.requests.filter((request) => request.method === 'GET' && request.path === `${base}/members`);
    const app = renderApp();
    await screen.findByRole('heading', { level: 1, name: 'People and things' });
    // Anchor the release to the People screen's own in-flight member read, not to a later Home read.
    await waitFor(() => expect(memberRequests()).toHaveLength(1));
    await userEvent.click(await screen.findByRole('link', { name: /^Home$/ }));
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    await waitFor(() => expect(memberRequests()).toHaveLength(2));
    await act(async () => { release(problem(401)); await delayed; });
    // The release really settled, and the unmounted People read must not sign the user out.
    expect(calls).toBe(2);
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
    app.unmount();
  });

  it('has no account chooser in the create form even when members fail to load', async () => {
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([]),
      [membersKey]: problem(503),
      [createKey]: json(201, subject('s-9', 'Solo')),
    });
    renderApp();
    const form = await openAddForm();
    await userEvent.type(within(form).getByLabelText('Name'), 'Solo');
    expect(within(form).queryByRole('combobox')).not.toBeInTheDocument();
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    expect(JSON.parse(sent(fake.requests, 'POST')[0]!.body)).toEqual({ name: 'Solo', type: 'person' });
  });

  it('can change the type', async () => {
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([octavia]),
      [itemKey('s-2')]: etagged(octavia, '"3"'),
      [itemKey('s-2', 'PATCH')]: json(200, subject('s-2', 'Octavia', 'custom'), { ETag: '"4"' }),
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Octavia');
    await userEvent.click(await screen.findByRole('radio', { name: 'Other' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('form')).not.toBeInTheDocument());
    expect(JSON.parse(sent(fake.requests, 'PATCH')[0]!.body)).toEqual({ type: 'custom' });
    expect(screen.getByText('Other')).toBeVisible();
  });

  it('412 shows a calm message, reloads the latest values, and a retry uses the new ETag', async () => {
    let patches = 0;
    let gets = 0;
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([octavia]),
      [itemKey('s-2')]: () =>
        ++gets === 1 ? etagged(octavia, '"7"') : etagged(subject('s-2', 'Octavia RS', 'vehicle'), '"8"'),
      [itemKey('s-2', 'PATCH')]: () =>
        ++patches === 1 ? problem(412, { code: 'precondition_failed' }) : json(200, subject('s-2', 'Octavia RS 2', 'vehicle')),
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Octavia');
    const name = await screen.findByLabelText('Name');
    await userEvent.clear(name);
    await userEvent.type(name, 'Mine');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText(/Someone else changed this record/)).toBeVisible();
    expect(screen.getByLabelText('Name')).toHaveValue('Octavia RS');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();

    const retry = screen.getByLabelText('Name');
    await userEvent.clear(retry);
    await userEvent.type(retry, 'Octavia RS 2');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Octavia RS 2')).toBeVisible();
    const patchesSent = sent(fake.requests, 'PATCH');
    expect(patchesSent.map((r) => r.headers.get('If-Match'))).toEqual(['"7"', '"8"']);
    expect(JSON.parse(patchesSent[1]!.body)).toEqual({ name: 'Octavia RS 2' });
  });

  it('412 summarizes the previous member-person name and retry uses the latest values and ETag', async () => {
    const latest = memberPerson('s-1', 'Anna Nová');
    let reads = 0;
    let patches = 0;
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([memberPerson('s-1', 'Anna')]),
      [membersKey]: membersResponse(),
      [itemKey('s-1')]: () => ++reads === 1 ? etagged(memberPerson('s-1', 'Anna'), '"1"') : etagged(latest, '"2"'),
      [itemKey('s-1', 'PATCH')]: () => ++patches === 1 ? problem(412) : json(200, { ...latest, name: 'Anna Marie' }),
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Anna');
    let form = await screen.findByRole('form', { name: 'Edit Anna' });
    await userEvent.type(within(form).getByLabelText('Name'), ' Marie');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Your previous entry: Anna Marie (Person)')).toBeVisible();
    form = await screen.findByRole('form', { name: 'Edit Anna Nová' });
    expect(within(form).queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(within(form).getByLabelText('Name')).toHaveValue('Anna Nová');
    await userEvent.clear(within(form).getByLabelText('Name'));
    await userEvent.type(within(form).getByLabelText('Name'), 'Anna Marie');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    const patchesSent = sent(fake.requests, 'PATCH');
    expect(JSON.parse(patchesSent[0]!.body)).toEqual({ name: 'Anna Marie' });
    expect(JSON.parse(patchesSent[1]!.body)).toEqual({ name: 'Anna Marie' });
    expect(patchesSent.map((request) => request.headers.get('If-Match'))).toEqual(['"1"', '"2"']);
  });

  it('422 on a member-person name focuses the name field and announces it', async () => {
    installFakeServer({
      ...signedIn,
      [listKey]: page([memberPerson('s-1', 'Anna')]),
      [membersKey]: membersResponse(),
      [itemKey('s-1')]: etagged(memberPerson('s-1', 'Anna'), '"9"'),
      [itemKey('s-1', 'PATCH')]: problem(422, { field: 'name', code: 'invalid_length' }),
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Anna');
    const form = await screen.findByRole('form', { name: 'Edit Anna' });
    await userEvent.type(within(form).getByLabelText('Name'), '!');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    const alert = await within(form).findByRole('alert');
    await waitFor(() => expect(alert).toHaveTextContent('1 to 100 characters'));
    expect(within(form).getByLabelText('Name')).toHaveFocus();
    expect(within(form).getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
    expect(within(form).getByLabelText('Name').getAttribute('aria-describedby')).toBe(alert.id);
  });

  it('404 on save says it no longer exists and refreshes the list', async () => {
    let lists = 0;
    installFakeServer({
      ...signedIn,
      [listKey]: (req) => req.query.get('limit') === '100' ? page([]) : (++lists === 1 ? page([anna, octavia]) : page([anna])),
      [itemKey('s-2')]: etagged(octavia, '"7"'),
      [itemKey('s-2', 'PATCH')]: problem(404),
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Octavia');
    await userEvent.type(await screen.findByLabelText('Name'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/no longer exists/)).toBeVisible();
    await waitFor(() => expect(screen.queryByText('Octavia')).not.toBeInTheDocument());
    expect(screen.getByText('Anna')).toBeVisible();
  });

  it('422 on rename marks the name field', async () => {
    installFakeServer({
      ...signedIn,
      [listKey]: page([anna]),
      [itemKey('s-1')]: etagged(anna, '"1"'),
      [itemKey('s-1', 'PATCH')]: problem(422, { field: 'name', code: 'invalid_length' }),
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Anna');
    await userEvent.type(await screen.findByLabelText('Name'), '!');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const input = screen.getByLabelText('Name');
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'));
    expect(input).toHaveFocus();
    expect(within(screen.getByRole('form', { name: 'Edit Anna' })).getByRole('alert')).toHaveTextContent('1 to 100 characters');
  });

  it('cancel closes the form without any PATCH', async () => {
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([anna]),
      [itemKey('s-1')]: etagged(anna, '"1"'),
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Anna');
    await userEvent.click(within(await screen.findByRole('form', { name: 'Edit Anna' })).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    expect(sent(fake.requests, 'PATCH')).toHaveLength(0);
  });
});

describe('member person reassociation', () => {
  const currentPerson = memberPerson('s-m', 'anna');
  const routes = (put: Response | (() => Response), onPut?: (body: string) => void) => ({
    ...signedIn,
    [listKey]: page([anna, currentPerson]),
    [membersKey]: membersResponse(),
    [itemKey('s-1')]: etagged(anna, '"4"'),
    [`GET ${memberPersonPath(memberId)}`]: etagged(currentPerson, '"7"'),
    [`PUT ${memberPersonPath(memberId)}`]: (req: RecordedRequest) => {
      onPut?.(req.body);
      return typeof put === 'function' ? put() : put;
    },
  });

  async function startTransfer() {
    await openPeople();
    await openRowEdit(screen, 'Anna');
    const form = await screen.findByRole('form', { name: 'Edit Anna' });
    const element = form.closest('dialog')!;
    const dialog = within(element);
    await userEvent.click(dialog.getByRole('button', { name: 'This is a household member…' }));
    await userEvent.selectOptions(dialog.getByRole('combobox', { name: 'Household member' }), memberId);
    await dialog.findByText(/This links /);
    return element;
  }

  it('leaving the screen aborts the transfer preview read still on its way', async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    const fake = installFakeServer({ ...routes(problem(500)), [`GET ${memberPersonPath(memberId)}`]: () => pending });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Anna');
    const dialog = within((await screen.findByRole('form', { name: 'Edit Anna' })).closest('dialog')!);
    await userEvent.click(dialog.getByRole('button', { name: 'This is a household member…' }));
    await userEvent.selectOptions(dialog.getByRole('combobox', { name: 'Household member' }), memberId);
    await waitFor(() => expect(fake.requests.some((r) => r.path === memberPersonPath(memberId))).toBe(true));
    const previewRead = fake.requests.find((r) => r.path === memberPersonPath(memberId))!;
    await userEvent.click(screen.getByRole('link', { name: 'Home' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    expect(previewRead.signal.aborted, 'the transfer preview read is aborted when the People screen is left').toBe(true);
    await act(async () => { release(json(200, { person: anna, previous: anna })); await pending; });
  });

  it('offers no transfer target until the editor’s own member walk answers', async () => {
    let holdWalks = false;
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    // Walks made before the editor opens answer at once. Once it opens, every walk waits on the gate and gets its own
    // response, since a Response body can be read only once.
    installFakeServer({
      ...routes(problem(500)),
      [membersKey]: () => (holdWalks ? gate.then(membersResponse) : membersResponse()),
    });
    renderApp();
    await openPeople();
    // The member label is shown only once the mount walk has loaded, so the editor opens on a loaded list.
    await screen.findByText(/member_one/, { selector: '[data-subject-member]' });
    holdWalks = true;
    await openRowEdit(screen, 'Anna');
    const dialog = within((await screen.findByRole('form', { name: 'Edit Anna' })).closest('dialog')!);
    // The editor's walk is on its way: the previous list still labels rows, but no transfer target is offered yet.
    await waitFor(() => expect(screen.getByText(/member_one/, { selector: '[data-subject-member]' })).toBeVisible());
    expect(dialog.queryByRole('button', { name: 'This is a household member…' })).not.toBeInTheDocument();
    await act(async () => { open(); await gate; });
    expect(await dialog.findByRole('button', { name: 'This is a household member…' })).toBeVisible();
  });

  it('gives the transfer section its own dismiss name, so Cancel keeps one meaning in the dialog', async () => {
    installFakeServer(routes(json(200, { person: { ...anna, linkedUserId: memberId }, previous: currentPerson })));
    renderApp();
    const element = await startTransfer();
    const dialog = within(element);
    expect(dialog.getAllByRole('button', { name: 'Cancel' })).toHaveLength(1);
    const dismiss = dialog.getByRole('button', { name: 'Keep separate' });
    // The confirm action stays the only control whose name contains "Connect", so a substring role query (as
    // Playwright's default) cannot mistake the dismiss for it.
    expect(dialog.getAllByRole('button', { name: /connect/i })).toHaveLength(1);
    expect(cs['subjects.transfer.dismiss'].toLowerCase()).not.toContain(cs['subjects.transfer.confirmAction'].toLowerCase());
    expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await userEvent.click(dismiss);
    expect(dialog.queryByRole('combobox', { name: 'Household member' })).not.toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'This is a household member…' })).toBeVisible();
    expect(dialog.getAllByRole('button', { name: 'Cancel' })).toHaveLength(1);
  });

  it('sends the exact transfer with both versions, then shows this record as the member’s person', async () => {
    let putBody = '';
    const fake = installFakeServer(routes(json(200, {
      person: { ...anna, linkedUserId: memberId },
      previous: { ...currentPerson, linkedUserId: null },
    }), (body) => { putBody = body; }));
    renderApp();
    const form = await startTransfer();
    expect(within(form).getByText(/This links /)).toHaveTextContent('“anna”');
    await userEvent.click(within(form).getByRole('button', { name: 'Connect' }));

    expect(await screen.findByText('“Anna” is now linked to member_one’s account. “anna” remains a separate person with its items.')).toBeVisible();
    expect(JSON.parse(putBody)).toEqual({
      subjectId: 's-1', subjectVersion: 4, currentSubjectId: 's-m', currentSubjectVersion: 7,
    });
    expect(fake.requests.filter((request) => request.method === 'GET' && request.path === memberPersonPath(memberId))).toHaveLength(2);
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    const rows = within(screen.getByRole('main')).getAllByRole('listitem');
    const annaRow = rows.find((row) => row.querySelector('[data-subject-name]')?.textContent === 'Anna')!;
    expect(annaRow.querySelector('[data-subject-member]')?.textContent).toBe('Household member · member_one');
    const previousRow = rows.find((row) => row.querySelector('[data-subject-name]')?.textContent === 'anna')!;
    expect(previousRow.querySelector('[data-subject-member]')).toBeNull();
  });

  it.each([
    ['member_person_changed', problem(409, { code: 'member_person_changed' }), /linked profile changed/],
    ['precondition_failed', problem(412), /This record changed/],
    ['not_eligible', problem(422, { field: 'subjectId', code: 'not_eligible' }), /can no longer be linked to a member/],
    ['not_found', problem(404), /person or member no longer exists/],
  ])('explains %s, closes the editor and refreshes the list', async (_name, response, message) => {
    let lists = 0;
    const fake = installFakeServer(routes(response));
    fake.requests.length = 0;
    renderApp();
    await openPeople();
    lists = fake.requests.filter((request) => request.method === 'GET' && request.path === `${base}/subjects` && request.query.get('limit') === '50').length;
    await openRowEdit(screen, 'Anna');
    const form = await screen.findByRole('form', { name: 'Edit Anna' });
    const dialog = within(form.closest('dialog')!);
    await userEvent.click(dialog.getByRole('button', { name: 'This is a household member…' }));
    await userEvent.selectOptions(dialog.getByRole('combobox', { name: 'Household member' }), memberId);
    await userEvent.click(await dialog.findByRole('button', { name: 'Connect' }));

    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    await waitFor(() => expect(fake.requests.filter((request) => request.method === 'GET' && request.path === `${base}/subjects` && request.query.get('limit') === '50').length).toBeGreaterThan(lists));
  });
});

describe('row menu', () => {
  it('offers Edit and Archive for an ordinary subject', async () => {
    installFakeServer({ ...signedIn, [listKey]: page([anna]) });
    renderApp();
    await openPeople();
    const main = within(screen.getByRole('main'));
    await userEvent.click(await main.findByRole('button', { name: 'Actions for Anna' }));
    expect(within(main.getByRole('group', { name: 'Actions for Anna' })).getAllByRole('button').map((b) => b.textContent))
      .toEqual(['Edit', 'Archive']);
  });

  it('offers only Edit for a member’s person, which cannot be archived', async () => {
    installFakeServer({ ...signedIn, [listKey]: page([memberPerson('s-1', 'Anna')]), [membersKey]: membersResponse() });
    renderApp();
    await openPeople();
    const main = within(screen.getByRole('main'));
    await userEvent.click(await main.findByRole('button', { name: 'Actions for Anna' }));
    expect(within(main.getByRole('group', { name: 'Actions for Anna' })).getAllByRole('button').map((b) => b.textContent))
      .toEqual(['Edit']);
  });

  it('archives straight from the menu with no editor open, shows Undo, and sends one PATCH', async () => {
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([octavia]),
      [itemKey('s-2')]: etagged(octavia, '"4"'),
      [itemKey('s-2', 'PATCH')]: json(200, { ...octavia, archived: true }, { ETag: '"5"' }),
    });
    renderApp();
    await openPeople();
    const main = within(screen.getByRole('main'));
    await userEvent.click(await main.findByRole('button', { name: 'Actions for Octavia' }));
    await userEvent.click(within(main.getByRole('group', { name: 'Actions for Octavia' })).getByRole('button', { name: 'Archive' }));
    expect(await screen.findByText('Octavia was archived.')).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(sent(fake.requests, 'PATCH')).toHaveLength(1);
    expect(JSON.parse(sent(fake.requests, 'PATCH')[0]!.body)).toEqual({ archived: true });
    expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled();
  });

  it('returns focus to the row menu trigger after the edit dialog is cancelled', async () => {
    installFakeServer({ ...signedIn, [listKey]: page([anna]), [itemKey('s-1')]: etagged(anna, '"1"') });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Anna');
    const form = await screen.findByRole('form', { name: 'Edit Anna' });
    await userEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Actions for Anna' })).toHaveFocus());
  });
});

describe('archive and restore', () => {
  it('archive sends {archived:true} with the ETag, removes the row, and Undo restores it with the new ETag and focus', async () => {
    let current = octavia;
    let etag = '"5"';
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([anna, octavia]),
      [itemKey('s-2')]: editorThen(() => etagged(current, '"5"'), () => etagged(current, '"6"')),
      [itemKey('s-2', 'PATCH')]: (req) => {
        current = { ...current, archived: JSON.parse(req.body).archived };
        etag = `"${Number(etag.replaceAll('"', '')) + 1}"`;
        return json(200, current, { ETag: etag });
      },
    });
    renderApp();
    await openPeople();
    await archiveSubject(within(screen.getByRole('main')), 'Octavia');

    expect(await screen.findByText('Octavia was archived.')).toBeVisible();
    expect(within(screen.getByRole('main')).queryByRole('button', { name: 'Actions for Octavia' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('main')).queryByText('Octavia')).not.toBeInTheDocument();
    expect(screen.getByText('Anna')).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    let patch = sent(fake.requests, 'PATCH')[0]!;
    // The menu archive reads the subject once and archives against that read's ETag.
    expect(patch.headers.get('If-Match')).toBe('"5"');
    expect(JSON.parse(patch.body)).toEqual({ archived: true });
    const subjectReads = fake.requests.filter((r) => r.method === 'GET' && r.path === `${base}/subjects/s-2`);
    expect(subjectReads).toHaveLength(1);
    expect(fake.requests.indexOf(patch)).toBeGreaterThan(fake.requests.indexOf(subjectReads[0]!));

    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByRole('button', { name: 'Actions for Octavia' })).toBeVisible();
    const edit = screen.getByRole('button', { name: 'Actions for Octavia' });
    expect(sent(fake.requests, 'PATCH')).toHaveLength(2);
    patch = sent(fake.requests, 'PATCH')[1]!;
    expect(JSON.parse(patch.body)).toEqual({ archived: false });
    // Undo's read sees the server's new version, so its PATCH carries the ETag the archive returned.
    expect(patch.headers.get('If-Match')).toBe('"6"');
    await waitFor(() => expect(edit).toHaveFocus());
    expect(screen.queryByText('Octavia was archived.')).not.toBeInTheDocument();
    const names = within(screen.getByRole('main')).getAllByRole('listitem')
      .map((r) => r.querySelector('[data-subject-name]')!.textContent);
    expect(names).toEqual(['Anna', 'Octavia']);
  });

  it('Undo after leaving and re-fetching a full page refetches instead of showing more than one page', async () => {
    const full = Array.from({ length: 50 }, (_, i) => subject(`f-${String(i).padStart(2, '0')}`, `Row ${String(i).padStart(2, '0')}`));
    const backfill = subject('f-50', 'Row 50');
    const archivedIds = new Set<string>();
    const pageOne = () => [...full, backfill].filter((s) => !archivedIds.has(s.id)).slice(0, 50);
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: (req) => req.query.get('cursor') === 'p2' ? page([subject('z-1', 'Zeta')]) : page(pageOne(), 'p2'),
      [itemKey('f-03')]: () => etagged({ ...full[3]!, archived: archivedIds.has('f-03') }, '"1"'),
      [itemKey('f-03', 'PATCH')]: (req) => {
        const archived = JSON.parse(req.body).archived as boolean;
        if (archived) archivedIds.add('f-03'); else archivedIds.delete('f-03');
        return json(200, { ...full[3]!, archived }, { ETag: '"2"' });
      },
    });
    renderApp(); await openPeople();
    const main = within(screen.getByRole('main'));
    await archiveSubject(main, 'Row 03');
    expect(await main.findByText('Row 03 was archived.')).toBeVisible();
    await userEvent.click(main.getByRole('button', { name: 'Next page' }));
    expect(await main.findByText('Zeta')).toBeVisible();
    await userEvent.click(main.getByRole('button', { name: 'First page' }));
    expect(await main.findByText('Row 50')).toBeVisible();
    expect(main.getAllByRole('listitem')).toHaveLength(50);
    await userEvent.click(main.getByRole('button', { name: 'Undo' }));
    expect(await main.findByRole('button', { name: 'Actions for Row 03' })).toBeVisible();
    await waitFor(() => expect(main.queryByText('Row 50')).not.toBeInTheDocument());
    expect(main.getAllByRole('listitem')).toHaveLength(50);
    await waitFor(() => expect(main.getByRole('button', { name: 'Actions for Row 03' })).toHaveFocus());
    const lists = fake.requests.filter((r) => r.method === 'GET' && r.path === `${base}/subjects` && r.query.get('cursor') === null && r.query.get('archived') !== 'true');
    expect(lists.length).toBeGreaterThanOrEqual(3);
  });

  it('returns focus to the row menu trigger when a menu archive fails', async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    installFakeServer({
      ...signedIn,
      [listKey]: page([octavia]),
      [itemKey('s-2')]: etagged(octavia, '"5"'),
      [itemKey('s-2', 'PATCH')]: () => pending,
    });
    renderApp();
    await openPeople();
    const main = within(screen.getByRole('main'));
    await archiveSubject(main, 'Octavia');
    await act(async () => { release(problem(503)); await pending; });
    expect(await main.findByRole('alert')).toBeVisible();
    const edit = await main.findByRole('button', { name: 'Actions for Octavia' });
    await waitFor(() => expect(edit).toHaveFocus());
    expect(document.activeElement).not.toBe(document.body);
  });

  it('skips the PATCH when the fresh read already shows the wanted archived state', async () => {
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([octavia]),
      // The fresh read already shows the subject archived (another tab archived it), so no PATCH is needed.
      [itemKey('s-2')]: etagged({ ...octavia, archived: true }, '"5"'),
    });
    renderApp();
    await openPeople();
    await archiveSubject(within(screen.getByRole('main')), 'Octavia');
    expect(await screen.findByText('Octavia was archived.')).toBeVisible();
    expect(sent(fake.requests, 'PATCH')).toHaveLength(0);
  });

  it('a pending create locks paging and successful create resets to page one', async () => {
    let releaseCreate!: (response: Response) => void;
    const pendingCreate = new Promise<Response>((resolve) => { releaseCreate = resolve; });
    const created = subject('s-3', 'Milo', 'pet');
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: (req) => req.query.get('cursor') === 'p2' ? page([octavia]) : page([anna], 'p2'),
      [createKey]: () => pendingCreate,
    });
    renderApp(); await openPeople();
    const main = within(screen.getByRole('main'));
    await userEvent.click(main.getByRole('button', { name: 'Add' }));
    const form = main.getByRole('form', { name: 'Add a person or thing' });
    await userEvent.type(within(form).getByLabelText('Name'), 'Milo');
    await userEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(sent(fake.requests, 'POST')).toHaveLength(1));
    expect(main.getByRole('button', { name: 'Next page' })).toBeDisabled();
    await act(async () => { releaseCreate(json(201, created, { ETag: '"1"' })); await pendingCreate; });
    expect(await main.findByText('Milo was added.')).toBeVisible();
    expect(main.getByText('Page 1')).toBeVisible();
    expect(main.getByRole('button', { name: 'Next page' })).toBeEnabled();
    expect(main.getAllByRole('listitem').map((row) => row.querySelector('[data-subject-name]')?.textContent)).toEqual(['Anna']);
    expect(fake.requests.filter((request) => request.method === 'GET' && request.path === `${base}/subjects` && request.query.get('limit') === '50').at(-1)?.query.get('cursor')).toBeNull();
  });

  it('keeps focus on the user’s new target when a page response resolves', async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    installFakeServer({ ...signedIn, [listKey]: (req) => req.query.get('cursor') ? pending : page([anna], 'p2') });
    renderApp(); await openPeople();
    const main = within(screen.getByRole('main'));
    await userEvent.click(await main.findByRole('button', { name: 'Next page' }));
    const viewToggle = await main.findByRole('button', { name: 'Show archived' });
    viewToggle.focus();
    await act(async () => { release(page([octavia])); await pending; });
    expect(await main.findByText('Octavia')).toBeVisible();
    expect(viewToggle).toHaveFocus();
    expect(main.getByRole('button', { name: 'Actions for Octavia' })).not.toHaveFocus();
  });

  it('moves focus to the first row when focus stays on the paging control', async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    installFakeServer({ ...signedIn, [listKey]: (req) => req.query.get('cursor') ? pending : page([anna], 'p2') });
    renderApp(); await openPeople();
    const main = within(screen.getByRole('main'));
    const next = await main.findByRole('button', { name: 'Next page' });
    await userEvent.click(next);
    await act(async () => { release(page([octavia])); await pending; });
    await waitFor(() => expect(main.getByRole('button', { name: 'Actions for Octavia' })).toHaveFocus());
  });

  it('a pending edit save disables archive and paging and still handles a 412 conflict', async () => {
    let releasePatch!: (response: Response) => void;
    const pendingPatch = new Promise<Response>((resolve) => { releasePatch = resolve; });
    let reads = 0;
    installFakeServer({
      ...signedIn,
      [listKey]: (req) => req.query.get('cursor') ? page([octavia]) : page([anna], 'p2'),
      [itemKey('s-2')]: () => etagged(octavia, ++reads === 1 ? '"1"' : '"2"'),
      [itemKey('s-2', 'PATCH')]: () => pendingPatch,
    });
    renderApp(); await openPeople();
    const main = within(screen.getByRole('main'));
    await userEvent.click(main.getByRole('button', { name: 'Next page' }));
    await main.findByText('Octavia');
    await openRowEdit(main, 'Octavia');
    const form = await main.findByRole('form', { name: 'Edit Octavia' });
    await userEvent.type(within(form).getByLabelText('Name'), ' RS');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(within(form).getByRole('button', { name: 'Saving…' })).toBeDisabled());
    expect(within(form).queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
    expect(main.getByRole('button', { name: 'First page' })).toBeDisabled();
    await act(async () => { releasePatch(problem(412)); await pendingPatch; });
    expect(await main.findByText(/Someone else changed this record/)).toBeVisible();
    expect(main.getByLabelText('Name')).toHaveValue('Octavia');
  });

  it('disables paging during an archive and preserves its notice and Undo result', async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    installFakeServer({
      ...signedIn,
      [listKey]: (req) => req.query.get('cursor') ? page([octavia]) : page([anna], 'p2'),
      [itemKey('s-2')]: etagged(octavia, '"1"'),
      [itemKey('s-2', 'PATCH')]: () => pending,
    });
    renderApp(); await openPeople();
    const main = within(screen.getByRole('main'));
    await userEvent.click(main.getByRole('button', { name: 'Next page' }));
    await main.findByText('Octavia');
    await archiveSubject(main, 'Octavia');
    expect(main.getByRole('button', { name: 'First page' })).toBeDisabled();
    await act(async () => { release(json(200, { ...octavia, archived: true }, { ETag: '"2"' })); await pending; });
    expect(await main.findByText('Octavia was archived.')).toBeVisible();
    expect(main.getByRole('button', { name: 'Undo' })).toBeEnabled();
  });

  it('archiving every row on page two keeps paging controls instead of showing the empty state', async () => {
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: (req) => req.query.get('cursor') === 'p2' ? page([octavia]) : page([anna], 'p2'),
      [itemKey('s-2')]: etagged(octavia, '"1"'),
      [itemKey('s-2', 'PATCH')]: json(200, { ...octavia, archived: true }, { ETag: '"2"' }),
    });
    renderApp(); await openPeople();
    const main = within(screen.getByRole('main'));
    await userEvent.click(main.getByRole('button', { name: 'Next page' }));
    await main.findByText('Octavia');
    await archiveSubject(main, 'Octavia');
    expect(await main.findByText('Octavia was archived.')).toBeVisible();
    expect(main.getByRole('button', { name: 'First page' })).toBeVisible();
    expect(main.queryByText('Nothing here yet.')).not.toBeInTheDocument();
    expect(main.queryByRole('list')).not.toBeInTheDocument();
    expect(sent(fake.requests, 'PATCH')).toHaveLength(1);
  });

  it('archived view lists with archived=true and can bring one back', async () => {
    const archivedOcta = { ...octavia, archived: true };
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: (req) => (req.query.get('archived') === 'true' ? page([archivedOcta]) : page([anna])),
      [itemKey('s-2')]: etagged(archivedOcta, '"9"'),
      [itemKey('s-2', 'PATCH')]: json(200, octavia, { ETag: '"10"' }),
    });
    renderApp();
    await openPeople();
    await screen.findByText('Anna');
    await userEvent.click(screen.getByRole('button', { name: 'Show archived' }));

    expect(await screen.findByText('Octavia')).toBeVisible();
    expect(screen.queryByText('Anna')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Archived' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Add' })).not.toBeInTheDocument();
    const archivedCall = fake.requests.filter((r) => r.method === 'GET' && r.path === `${base}/subjects`).at(-1)!;
    expect(archivedCall.query.get('archived')).toBe('true');

    await userEvent.click(screen.getByRole('button', { name: 'Restore Octavia' }));
    expect(await screen.findByText('Octavia was restored.')).toBeVisible();
    const patch = sent(fake.requests, 'PATCH')[0]!;
    expect(patch.headers.get('If-Match')).toBe('"9"');
    expect(JSON.parse(patch.body)).toEqual({ archived: false });
    expect(screen.queryByRole('button', { name: 'Restore Octavia' })).not.toBeInTheDocument();
    expect(screen.getByText('Nothing is archived.')).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: 'Back to the list' }));
    expect(await screen.findByText('Anna')).toBeVisible();
  });

  it('412 while archiving shows the changed notice, sends one PATCH, re-fetches and keeps the row', async () => {
    let lists = 0;
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: (req) => req.query.get('limit') === '100' ? page([]) : (++lists, page([octavia])),
      [itemKey('s-2')]: etagged(octavia, '"5"'),
      [itemKey('s-2', 'PATCH')]: problem(412),
    });
    renderApp();
    await openPeople();
    await archiveSubject(within(screen.getByRole('main')), 'Octavia');
    const notice = await screen.findByText('This person or thing changed. The list has been refreshed.');
    expect(notice).toBeVisible();
    expect(screen.queryByText(/no longer exists/)).not.toBeInTheDocument();
    await waitFor(() => expect(lists).toBe(2));
    expect(sent(fake.requests, 'PATCH')).toHaveLength(1);
    expect(await screen.findByRole('button', { name: 'Actions for Octavia' })).toBeVisible();
    expect(screen.getByText('Octavia')).toBeVisible();
  });

  it('a failed archive says so and keeps the row', async () => {
    installFakeServer({
      ...signedIn,
      [listKey]: page([octavia]),
      [itemKey('s-2')]: editorThen(() => etagged(octavia, '"4"'), () => problem(503)),
    });
    renderApp();
    await openPeople();
    await archiveSubject(within(screen.getByRole('main')), 'Octavia');
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t complete the action.');
    expect(screen.getByText('Octavia')).toBeVisible();
  });

  it('401 while archiving returns to sign-in', async () => {
    installFakeServer({
      ...signedIn,
      [listKey]: page([octavia]),
      [itemKey('s-2')]: () => problem(401),
      'GET /api/v1/auth/setup': json(200, { required: false }),
    });
    renderApp();
    await openPeople();
    await archiveSubject(within(screen.getByRole('main')), 'Octavia');
    expect(await screen.findByLabelText('Password')).toBeVisible();
  });
});

describe('the name link opens that person’s or thing’s items', () => {
  it('opens All items filtered to that person or thing and asks the API for only their items', async () => {
    const fake = installFakeServer({ ...signedIn, [listKey]: page([anna, octavia]) });
    renderApp();
    await openPeople();
    // The row's name area is the link: its accessible name is the visible name and its type line, read as one.
    const link = await screen.findByRole('link', { name: /^Octavia\b/ });
    expect(link).toHaveAttribute('href', '/items?subject=s-2');
    await userEvent.click(link);
    expect(await screen.findByRole('heading', { level: 1, name: 'All items' })).toBeVisible();
    expect(window.location.pathname).toBe('/items');
    expect(new URLSearchParams(window.location.search).get('subject')).toBe('s-2');
    await waitFor(() => expect(fake.requests.some((r) => r.method === 'GET' && r.path.startsWith(`${base}/items`)
      && r.query.get('subjectId') === 's-2')).toBe(true));
  });

  it('locks the name link and the other rows while a mutation runs, so a click neither navigates nor re-sends', async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([anna, octavia]),
      [itemKey('s-2')]: etagged(octavia, '"1"'),
      [itemKey('s-2', 'PATCH')]: () => pending,
    });
    renderApp();
    await openPeople();
    const main = within(screen.getByRole('main'));
    await archiveSubject(main, 'Octavia');
    const link = await screen.findByRole('link', { name: /^Anna\b/ });
    expect(link).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(link);
    expect(window.location.pathname).toBe('/people');
    expect(main.getByRole('button', { name: 'Actions for Anna' })).toHaveAttribute('aria-disabled', 'true');
    await act(async () => { release(json(200, { ...octavia, archived: true }, { ETag: '"2"' })); await pending; });
    expect(sent(fake.requests, 'PATCH')).toHaveLength(1);
  });

  it('keeps a locked Restore focusable and inert (aria-disabled, not disabled)', async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: (req) => page(req.query.get('archived') === 'true' ? [subject('s-9', 'Old car', 'vehicle', true), subject('s-8', 'Old bike', 'vehicle', true)] : [anna]),
      [itemKey('s-9')]: etagged(subject('s-9', 'Old car', 'vehicle', true), '"1"'),
      [itemKey('s-9', 'PATCH')]: () => pending,
    });
    renderApp();
    await openPeople();
    await userEvent.click(await screen.findByRole('button', { name: 'Show archived' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Restore Old car' }));
    const other = screen.getByRole('button', { name: 'Restore Old bike' });
    expect(other).toHaveAttribute('aria-disabled', 'true');
    expect(other).toBeEnabled();
    await userEvent.click(other);
    expect(sent(fake.requests, 'PATCH')).toHaveLength(1);
    await act(async () => { release(json(200, { ...subject('s-9', 'Old car', 'vehicle', true), archived: false }, { ETag: '"2"' })); await pending; });
  });

  it('is not offered in the archived view', async () => {
    installFakeServer({ ...signedIn, [listKey]: (req) => page(req.query.get('archived') === 'true' ? [subject('s-9', 'Old car', 'vehicle', true)] : [anna]) });
    renderApp();
    await openPeople();
    await userEvent.click(await screen.findByRole('button', { name: 'Show archived' }));
    expect(await screen.findByRole('button', { name: 'Restore Old car' })).toBeVisible();
    expect(screen.queryByRole('link', { name: /^Old car\b/ })).not.toBeInTheDocument();
  });
});

describe('refactor regressions', () => {
  it('keeps Add enabled while editing and opens the add form from the top Add button', async () => {
    installFakeServer({
      ...signedIn,
      [listKey]: page([anna]),
      [itemKey('s-1')]: etagged(anna, '"1"'),
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Anna');
    expect(await screen.findByRole('form', { name: 'Edit Anna' })).toBeVisible();
    expect(screen.getByRole('dialog', { name: 'Edit Anna' })).toBeVisible();
    expect(screen.getByRole('dialog', { name: 'Edit Anna' }).querySelector('button[aria-label="Close"]')).toBeEnabled();

    const addButton = screen.getByRole('button', { name: 'Add' });
    expect(addButton).toBeEnabled();
    await userEvent.click(addButton);
    expect(screen.queryByRole('form', { name: 'Edit Anna' })).not.toBeInTheDocument();
    expect(await screen.findByRole('form', { name: 'Add a person or thing' })).toBeVisible();
  });

  it('an Undo already running is aria-disabled, and a second press sends nothing', async () => {
    let releaseUndo!: (response: Response) => void;
    const pendingUndo = new Promise<Response>((resolve) => { releaseUndo = resolve; });
    let archived = false;
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: () => page(archived ? [] : [anna]),
      [itemKey('s-1')]: () => etagged({ ...anna, archived }, archived ? '"2"' : '"1"'),
      [itemKey('s-1', 'PATCH')]: (req) => {
        const nextArchived = JSON.parse(req.body).archived as boolean;
        if (!nextArchived) return pendingUndo;
        archived = true;
        return etagged({ ...anna, archived: true }, '"2"');
      },
    });
    renderApp();
    await openPeople();
    const main = within(screen.getByRole('main'));
    await archiveSubject(main, 'Anna');
    expect(await main.findByText('Anna was archived.')).toBeVisible();
    await userEvent.click(main.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(sent(fake.requests, 'PATCH')).toHaveLength(2));

    const undo = main.getByRole('button', { name: 'Undo' });
    expect(undo).toHaveAttribute('aria-disabled', 'true');
    // The locked Undo looks locked, the same busy look a locked Restore has.
    expect(undo).toHaveClass('aria-disabled:opacity-60');
    await userEvent.click(undo);
    expect(sent(fake.requests, 'PATCH')).toHaveLength(2);
    await act(async () => { archived = false; releaseUndo(etagged(anna, '"3"')); await pendingUndo; });
  });

  it('blocks empty-state Add while Undo is pending and restores the row after Undo resolves', async () => {
    let releaseUndo!: (response: Response) => void;
    const pendingUndo = new Promise<Response>((resolve) => { releaseUndo = resolve; });
    let archived = false;
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: () => page(archived ? [] : [anna]),
      [itemKey('s-1')]: () => etagged({ ...anna, archived }, archived ? '"2"' : '"1"'),
      [itemKey('s-1', 'PATCH')]: (req) => {
        const nextArchived = JSON.parse(req.body).archived as boolean;
        if (!nextArchived) return pendingUndo;
        archived = true;
        return etagged({ ...anna, archived: true }, '"2"');
      },
    });
    renderApp();
    await openPeople();
    const main = within(screen.getByRole('main'));
    await archiveSubject(main, 'Anna');
    expect(await main.findByText('Anna was archived.')).toBeVisible();
    await userEvent.click(main.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(sent(fake.requests, 'PATCH')).toHaveLength(2));

    await userEvent.click(main.getByRole('button', { name: 'Add' }));
    expect(main.queryByRole('form', { name: 'Add a person or thing' })).not.toBeInTheDocument();
    await act(async () => { archived = false; releaseUndo(etagged(anna, '"3"')); await pendingUndo; });
    expect(await main.findByText('Anna')).toBeVisible();
  });
});

describe('Czech', () => {
  it('marks a member’s person and keeps the account chooser out of the Czech create form', async () => {
    localStorage.setItem('tendo.locale', 'cs');
    installFakeServer({
      ...signedIn,
      [listKey]: page([memberPerson('s-1', 'Anna')]),
      [membersKey]: membersResponse(),
      [itemKey('s-1')]: etagged(memberPerson('s-1', 'Anna'), '"1"'),
    });
    renderApp();
    await userEvent.click(await screen.findByRole('link', { name: 'Lidé a věci' }));
    await screen.findByRole('heading', { level: 1, name: 'Lidé a věci' });
    expect(await screen.findByText('Člen domácnosti · member_one')).toBeVisible();
    await openRowEdit(screen, 'Anna', { trigger: 'Akce pro: Anna', edit: 'Upravit' });
    const form = await screen.findByRole('form', { name: 'Upravit: Anna' });
    expect(within(form).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(form).queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(within(form).getByText(/člena domácnosti/)).toBeVisible();
    await userEvent.click(within(form).getByRole('button', { name: 'Zrušit' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Přidat' }));
    expect(within(await screen.findByRole('form', { name: 'Přidat osobu nebo věc' })).queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('shows the uncertain-create notice in Czech', async () => {
    localStorage.setItem('tendo.locale', 'cs');
    installFakeServer({ ...signedIn, [listKey]: page([]), [createKey]: problem(503) });
    renderApp();
    await userEvent.click(await screen.findByRole('link', { name: 'Lidé a věci' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Přidat' }));
    await userEvent.type(screen.getByLabelText('Jméno nebo název'), 'Anna');
    await userEvent.click(within(screen.getByRole('form', { name: 'Přidat osobu nebo věc' })).getByRole('button', { name: 'Přidat' }));
    expect(await screen.findByText('Uložení se nepodařilo ověřit.')).toBeVisible();
  });

  it('renders the screen, types and actions in Czech', async () => {
    localStorage.setItem('tendo.locale', 'cs');
    installFakeServer({ ...signedIn, [listKey]: page([anna, octavia]), [itemKey('s-1')]: etagged(anna, '"1"') });
    renderApp();
    await userEvent.click(await screen.findByRole('link', { name: 'Lidé a věci' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Lidé a věci' })).toBeVisible();
    expect(await screen.findByText('Osoba')).toBeVisible();
    expect(screen.getByText('Vozidlo')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Akce pro: Anna' })).toBeVisible();
    expect(screen.getByRole('link', { name: /^Anna\b/ })).toHaveAttribute('href', '/items?subject=s-1');
    expect(screen.getByRole('link', { name: /^Octavia\b/ })).toHaveAttribute('href', '/items?subject=s-2');
    await openRowEdit(screen, 'Anna', { trigger: 'Akce pro: Anna', edit: 'Upravit' });
    const editDialog = await screen.findByRole('dialog', { name: 'Upravit: Anna' });
    expect(editDialog).toBeVisible();
    expect(within(editDialog).queryByRole('button', { name: 'Archivovat' })).not.toBeInTheDocument();
    await userEvent.click(within(within(editDialog).getByRole('form', { name: 'Upravit: Anna' })).getByRole('button', { name: 'Zrušit' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Upravit: Anna' })).not.toBeInTheDocument());
    expect(screen.getByRole('link', { name: 'Přehled' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Přidat' }));
    const form = screen.getByRole('form', { name: 'Přidat osobu nebo věc' });
    for (const label of ['Osoba', 'Domov', 'Vozidlo', 'Zvíře', 'Jiné']) {
      expect(within(form).getByRole('radio', { name: label })).toBeVisible();
    }
  });
});

describe('stale responses', () => {
  /** A promise the test releases by hand, plus a flag that says the server finished answering. */
  function gate() {
    let release!: () => void;
    const open = new Promise<void>((r) => (release = r));
    const state = { answered: false };
    return { open, release, state };
  }
  const settle = () => act(async () => {});

  it('a slow Next page response from one view never lands in another', async () => {
    const g = gate();
    const archivedOcta = { ...octavia, archived: true };
    installFakeServer({
      ...signedIn,
      [listKey]: async (req) => {
        if (req.query.get('cursor') === 'abc') {
          await g.open;
          g.state.answered = true;
          return page([subject('s-3', 'Late active', 'pet')]);
        }
        return req.query.get('archived') === 'true' ? page([archivedOcta]) : page([anna], 'abc');
      },
    });
    renderApp();
    await openPeople();
    await screen.findByText('Anna');
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Show archived' }));
    expect(await screen.findByText('Octavia')).toBeVisible();
    g.release();
    await waitFor(() => expect(g.state.answered).toBe(true));
    await settle();
    expect(screen.queryByText('Late active')).not.toBeInTheDocument();
    expect(screen.getByText('Octavia')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Next page' })).not.toBeInTheDocument();
  });

  it('an edit read that resolves after switching views and back does not open the form', async () => {
    const g = gate();
    installFakeServer({
      ...signedIn,
      [listKey]: (req) => (req.query.get('archived') === 'true' ? page([]) : page([anna])),
      [itemKey('s-1')]: async () => {
        await g.open;
        g.state.answered = true;
        return etagged(anna, '"1"');
      },
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Anna');
    await userEvent.click(screen.getByRole('button', { name: 'Show archived' }));
    expect(await screen.findByText('Nothing is archived.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Back to the list' }));
    expect(await screen.findByText('Anna')).toBeVisible();
    g.release();
    await waitFor(() => expect(g.state.answered).toBe(true));
    await settle();
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
  });

  it('a late create refresh does not close a newer Add form or discard its draft', async () => {
    let releaseRefresh!: (response: Response) => void;
    const refreshPending = new Promise<Response>((resolve) => { releaseRefresh = resolve; });
    let activeLists = 0;
    installFakeServer({
      ...signedIn,
      [listKey]: (req) => {
        if (req.query.get('archived') === 'true') return page([]);
        activeLists += 1;
        return activeLists === 2 ? refreshPending : page([anna]);
      },
      [createKey]: json(201, subject('s-9', 'Zuzka'), { ETag: '"1"' }),
    });
    renderApp(); await openPeople();
    const main = within(screen.getByRole('main'));
    await userEvent.click(await main.findByRole('button', { name: 'Add' }));
    await userEvent.type(screen.getByLabelText('Name'), 'Zuzka{Enter}');
    await waitFor(() => expect(activeLists).toBe(2));
    await userEvent.click(main.getByRole('button', { name: 'Show archived' }));
    expect(await main.findByText('Nothing is archived.')).toBeVisible();
    await userEvent.click(main.getByRole('button', { name: 'Back to the list' }));
    await userEvent.click(await main.findByRole('button', { name: 'Add' }));
    await userEvent.type(screen.getByLabelText('Name'), 'Bohdan');
    await act(async () => { releaseRefresh(page([anna, subject('s-9', 'Zuzka')])); await refreshPending; });
    expect(screen.getByRole('form', { name: 'Add a person or thing' })).toBeVisible();
    expect(screen.getByLabelText('Name')).toHaveValue('Bohdan');
    expect(screen.getByLabelText('Name')).toHaveFocus();
  });

  it('an add that finishes after a view switch still says it was added', async () => {
    const g = gate();
    installFakeServer({
      ...signedIn,
      [listKey]: (req) => (req.query.get('archived') === 'true' ? page([]) : page([anna])),
      [createKey]: async () => {
        await g.open;
        g.state.answered = true;
        return json(201, subject('s-9', 'Zuzka'), { ETag: '"1"' });
      },
    });
    renderApp();
    await openPeople();
    await userEvent.click(await screen.findByRole('button', { name: 'Add' }));
    await userEvent.type(screen.getByLabelText('Name'), 'Zuzka{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Show archived' }));
    expect(await screen.findByText('Nothing is archived.')).toBeVisible();
    g.release();
    await waitFor(() => expect(g.state.answered).toBe(true));
    expect(await screen.findByText('Zuzka was added.')).toBeVisible();
    // The archived list must not have taken the new active row.
    expect(within(screen.getByRole('navigation', { name: 'Household navigation' })).getAllByRole('list').length).toBeGreaterThan(0);
    expect(within(screen.getByRole('main')).queryByRole('heading', { name: 'Archived' })).toBeVisible();
    expect(within(screen.getByRole('main')).queryByText('Zuzka')).not.toBeInTheDocument();
  });
});

describe('focus', () => {
  async function openEdit(name = 'Anna') {
    await openPeople();
    await openRowEdit(screen, name);
    return screen.findByRole('form', { name: `Edit ${name}` });
  }
  const editable = {
    ...signedIn,
    [listKey]: page([anna]),
    [itemKey('s-1')]: etagged(anna, '"1"'),
  };

  it('a freshly opened edit form focuses its name field', async () => {
    installFakeServer(editable);
    renderApp();
    const form = await openEdit();
    expect(within(form).getByLabelText('Name')).toHaveFocus();
  });

  it('Save returns focus to that row’s Edit button', async () => {
    installFakeServer({ ...editable, [itemKey('s-1', 'PATCH')]: json(200, subject('s-1', 'Anna B'), { ETag: '"2"' }) });
    renderApp();
    const form = await openEdit();
    await userEvent.type(within(form).getByLabelText('Name'), ' B');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    const edit = await screen.findByRole('button', { name: 'Actions for Anna B' });
    await waitFor(() => expect(edit).toHaveFocus());
  });

  it('Cancel returns focus to that row’s Edit button', async () => {
    installFakeServer(editable);
    renderApp();
    const form = await openEdit();
    await userEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Actions for Anna' })).toHaveFocus());
  });

  it('Cancel of the add form returns focus to Add', async () => {
    installFakeServer({ ...signedIn, [listKey]: page([anna]) });
    renderApp();
    await openPeople();
    await userEvent.click(await screen.findByRole('button', { name: 'Add' }));
    await userEvent.click(within(await screen.findByRole('form', { name: 'Add a person or thing' })).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add' })).toHaveFocus());
  });

  it('the view toggle keeps focus on itself, in both directions', async () => {
    installFakeServer({ ...signedIn, [listKey]: page([anna]) });
    renderApp();
    await openPeople();
    await userEvent.click(await screen.findByRole('button', { name: 'Show archived' }));
    const back = await screen.findByRole('button', { name: 'Back to the list' });
    expect(back).toHaveFocus();
    await userEvent.click(back);
    expect(await screen.findByRole('button', { name: 'Show archived' })).toHaveFocus();
  });

  it('moves focus to the new row after Next page only if the user has not moved focus', async () => {
    installFakeServer({
      ...signedIn,
      [listKey]: (req) => (req.query.get('cursor') ? page([octavia]) : page([anna], 'abc')),
    });
    renderApp();
    await openPeople();
    await userEvent.click(await screen.findByRole('button', { name: 'Next page' }));
    const edit = await screen.findByRole('button', { name: 'Actions for Octavia' });
    await waitFor(() => expect(edit).toHaveFocus());


  });
});

describe('conflict', () => {
  it('focuses the announcement and shows what the user had typed next to the latest values', async () => {
    let gets = 0;
    installFakeServer({
      ...signedIn,
      [listKey]: page([octavia]),
      [itemKey('s-2')]: () =>
        ++gets === 1 ? etagged(octavia, '"7"') : etagged(subject('s-2', 'Octavia RS', 'vehicle'), '"8"'),
      [itemKey('s-2', 'PATCH')]: problem(412),
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Octavia');
    const name = await screen.findByLabelText('Name');
    await userEvent.clear(name);
    await userEvent.type(name, 'Mine');
    await userEvent.click(screen.getByRole('radio', { name: 'Pet' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    const message = await screen.findByText(/Someone else changed this record/);
    const notice = message.closest('[role="status"]')!;
    await waitFor(() => expect(notice).toHaveFocus());
    expect(screen.getByLabelText('Name')).toHaveValue('Octavia RS');
    expect(screen.getByRole('radio', { name: 'Vehicle' })).toBeChecked();
    expect(within(notice as HTMLElement).getByText('Your previous entry: Mine (Pet)')).toBeVisible();
  });
});

describe('other failures and edge cases', () => {
  it('404 on the read that opens the editor says it is gone and reloads', async () => {
    let lists = 0;
    installFakeServer({
      ...signedIn,
      [listKey]: (req) => req.query.get('limit') === '100' ? page([]) : (++lists === 1 ? page([anna, octavia]) : page([anna])),
      [itemKey('s-2')]: problem(404),
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Octavia');
    expect(await screen.findByText('This person or thing no longer exists. The list has been refreshed.')).toBeVisible();
    await waitFor(() => expect(screen.queryByText('Octavia')).not.toBeInTheDocument());
    expect(lists).toBe(2);
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
  });

  it('opening the editor writes the fresh values back into the row', async () => {
    installFakeServer({
      ...signedIn,
      [listKey]: page([anna]),
      [itemKey('s-1')]: etagged(subject('s-1', 'Anna Nová'), '"4"'),
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Anna');
    await userEvent.click(within(await screen.findByRole('form', { name: 'Edit Anna Nová' })).getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('button', { name: 'Actions for Anna Nová' })).toBeVisible();
  });

  it('a failed "Show more" shows an alert and keeps the list and the button', async () => {
    installFakeServer({
      ...signedIn,
      [listKey]: (req) => (req.query.get('cursor') ? problem(503) : page([anna], 'abc')),
    });
    renderApp();
    await openPeople();
    await userEvent.click(await screen.findByRole('button', { name: 'Next page' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t complete the action.');
    expect(screen.getByText('Anna')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeEnabled();
  });

  it('saving without changes sends no PATCH', async () => {
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([anna]),
      [itemKey('s-1')]: etagged(anna, '"1"'),
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Anna');
    await userEvent.click(await screen.findByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('form')).not.toBeInTheDocument());
    expect(sent(fake.requests, 'PATCH')).toHaveLength(0);
  });

  it('the type choice is a radiogroup named "What is it?"', async () => {
    installFakeServer({ ...signedIn, [listKey]: page([]) });
    renderApp();
    await openPeople();
    await userEvent.click(await screen.findByRole('button', { name: 'Add' }));
    expect(screen.getByRole('radiogroup', { name: 'What is it?' })).toBeVisible();
  });

  it('an unrecognised 422 reads as a problem with the name, not a connection error', async () => {
    installFakeServer({
      ...signedIn,
      [listKey]: page([]),
      [createKey]: problem(422, { code: 'something_new' }),
    });
    renderApp();
    await openPeople();
    await userEvent.click(await screen.findByRole('button', { name: 'Add' }));
    await userEvent.type(screen.getByLabelText('Name'), 'x');
    await userEvent.click(within(screen.getByRole('form')).getByRole('button', { name: 'Add' }));
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(alert).toHaveTextContent('Enter a valid name using plain text.'));
    expect(screen.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Name')).toHaveFocus();
  });

  it('a household 404 shows the not-part-of-a-household message, no retry loop', async () => {
    const fake = installFakeServer({ ...signedIn, [listKey]: problem(404) });
    renderApp();
    await openPeople();
    expect(await screen.findByText('Join a household by invitation')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(fake.requests.filter((r) => r.method === 'GET' && r.path === `${base}/subjects` && r.query.get('limit') === '50')).toHaveLength(1);
  });

  it('shows who is signed in and Sign out on the people screen, and signing out works', async () => {
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([anna]),
      'DELETE /api/v1/session': json(204),
      'GET /api/v1/auth/setup': json(200, { required: false }),
    });
    renderApp();
    await openPeople();
    expect(within(await openAccountMenu()).getByText('Signed in as anna')).toBeVisible();
    await userEvent.click(await findSignOut());
    expect(await screen.findByLabelText('Password')).toBeVisible();
    expect(sent(fake.requests, 'DELETE')).toHaveLength(1);
    expect(window.location.pathname).toBe('/');
  });

  it('signing in from /people lands on home at /', async () => {
    window.history.replaceState(null, '', '/people');
    installFakeServer({
      'GET /api/v1/session': problem(401),
      'GET /api/v1/auth/setup': json(200, { required: false }),
      'POST /api/v1/session': json(201, session()),
      [`GET ${base}`]: json(200, household),
    });
    renderApp();
    await userEvent.type(await screen.findByLabelText('Username'), 'anna');
    await userEvent.type(screen.getByLabelText('Password'), 'correct horse battery{Enter}');
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    expect(window.location.pathname).toBe('/');
  });
});

describe('changed meanwhile', () => {
  it('opening the editor on a subject archived by someone else shows the changed notice instead', async () => {
    let lists = 0;
    installFakeServer({
      ...signedIn,
      [listKey]: (req) => req.query.get('limit') === '100' ? page([]) : (++lists === 1 ? page([anna, octavia]) : page([anna])),
      [itemKey('s-2')]: etagged({ ...octavia, archived: true }, '"5"'),
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Octavia');
    expect(await screen.findByText('This person or thing changed. The list has been refreshed.')).toBeVisible();
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Octavia')).not.toBeInTheDocument());
    expect(lists).toBe(2);
  });

  it('a conflict re-read that finds the subject archived closes the editor with the changed notice', async () => {
    let gets = 0;
    let lists = 0;
    installFakeServer({
      ...signedIn,
      [listKey]: (req) => req.query.get('limit') === '100' ? page([]) : (++lists === 1 ? page([octavia]) : page([])),
      [itemKey('s-2')]: () => (++gets === 1 ? etagged(octavia, '"7"') : etagged({ ...octavia, archived: true }, '"8"')),
      [itemKey('s-2', 'PATCH')]: problem(412),
    });
    renderApp();
    await openPeople();
    await openRowEdit(screen, 'Octavia');
    await userEvent.type(await screen.findByLabelText('Name'), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('This person or thing changed. The list has been refreshed.')).toBeVisible();
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    await waitFor(() => expect(lists).toBe(2));
  });
});

describe('failed undo', () => {
  it('keeps the notice and Undo, shows the alert, and focus stays on the notice', async () => {
    let patches = 0;
    const fake = installFakeServer({
      ...signedIn,
      [listKey]: page([anna, octavia]),
      // The server really holds the archived state after the first PATCH, so Undo has work to do.
      [itemKey('s-2')]: () => (patches === 0 ? etagged(octavia, '"5"') : etagged({ ...octavia, archived: true }, '"6"')),
      [itemKey('s-2', 'PATCH')]: () =>
        ++patches === 1 ? json(200, { ...octavia, archived: true }, { ETag: '"6"' }) : problem(503),
    });
    renderApp();
    await openPeople();
    await archiveSubject(within(screen.getByRole('main')), 'Octavia');
    await screen.findByText('Octavia was archived.');
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t complete the action.');
    expect(screen.getByText('Octavia was archived.')).toBeVisible();
    const undo = screen.getByRole('button', { name: 'Undo' });
    expect(undo).toBeEnabled();
    expect(document.body).not.toHaveFocus();
    await waitFor(() => expect(screen.getByText('Octavia was archived.').closest('[role="status"]')).toHaveFocus());
    expect(sent(fake.requests, 'PATCH')).toHaveLength(2);

    // And it can simply be tried again.
    await userEvent.click(undo);
    await waitFor(() => expect(sent(fake.requests, 'PATCH')).toHaveLength(3));
  });
});

describe('Czech name errors', () => {
  it('say "Jméno nebo název" consistently', async () => {
    localStorage.setItem('tendo.locale', 'cs');
    installFakeServer({ ...signedIn, [listKey]: page([]) });
    renderApp();
    await userEvent.click(await screen.findByRole('link', { name: 'Lidé a věci' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Přidat' }));
    await userEvent.click(within(screen.getByRole('form')).getByRole('button', { name: 'Přidat' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Zadejte jméno nebo název.');
  });
});

describe('no household on /people', () => {
  it('lands on home and puts / in the address bar', async () => {
    window.history.replaceState(null, '', '/people');
    installFakeServer({ 'GET /api/v1/session': json(200, session(false)) });
    renderApp();
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(
      'Join a household by invitation',
    );
    await waitFor(() => expect(window.location.pathname).toBe('/'));
  });
});
