import { StrictMode } from 'react';
import { MemoryRouter } from 'react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { ItemsScreen } from './ItemsScreen';
import { HomeScreen } from '../home/HomeScreen';
import { HouseholdDataProvider } from '../../app/HouseholdData';
import { SignedInQueryProvider } from '../../lib/queryClient';
import { I18nProvider } from '../../i18n';
import { HOUSEHOLD_ID, household, installFakeServer, json, session, type RecordedRequest } from '../../test/fakeServer';
import type { Item, Subject } from './itemsApi';
import { clearPendingItemCreates } from './pendingItemCreate';
import { itemRoutes } from '../../test/fakeItems';
import { LocaleProbe, type LocaleSetterRef } from '../../test/localeProbe';
import { findSignOut } from '../../test/accountMenu';

const base = `/api/v1/households/${HOUSEHOLD_ID}`;
const subjectList = `GET ${base}/subjects`;
const memberList = `GET ${base}/members`;
const ownerMember = { userId: session().userId, login: 'anna', role: 'admin' as const };
const secondMember = { userId: 'u-2', login: 'petr', role: 'member' as const };
const memberPage = (items = [ownerMember, secondMember]) => json(200, { items, nextCursor: null });
const donePath = `${base}/items/i-1/completions`;
const routes = {
  'GET /api/v1/session': json(200, session()),
  [`GET ${base}`]: json(200, household),
};
const subject: Subject = { id: 's-1', name: 'Anna', type: 'person', linkedUserId: null, archived: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
const subjects = json(200, { items: [subject], nextCursor: null });
const subjectPages = (request: RecordedRequest) => json(200, { items: request.query.get('archived') === 'true' ? [] : [subject], nextCursor: null });
function item(overrides: Partial<Item> = {}): Item {
  return { id: 'i-1', subjectId: 's-1', responsibleUserId: null, title: 'Renew passport', notes: null, attentionOn: null, recurrence: null, workflowState: 'open', attention: 'needs_attention', archived: false, done: false, lastCompletedOn: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...overrides };
}
function app() { return render(<I18nProvider><App /></I18nProvider>); }
function appWithLocale(setterRef: LocaleSetterRef) {
  return render(<I18nProvider><LocaleProbe setterRef={setterRef} /><App /></I18nProvider>);
}
function requestsOf(requests: RecordedRequest[], method: string, path: string) { return requests.filter((request) => request.method === method && request.path === path); }
async function openForm() {
  await screen.findByRole('heading', { name: 'Home' });
  await userEvent.click(await screen.findByRole('button', { name: 'Add item' }));
  return screen.findByRole('form', { name: 'Add an item' });
}
beforeEach(() => { clearPendingItemCreates(); sessionStorage.clear(); vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']); });
afterEach(() => { vi.useRealTimers(); cleanup(); clearPendingItemCreates(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); localStorage.removeItem('tendo.locale'); });

describe('item creation', () => {
  it('preserves newer recovery after the bounded Home-read wait and obsolete success', async () => {
    let releaseOriginal!: (response: Response) => void;
    const originalResponse = new Promise<Response>((resolve) => { releaseOriginal = resolve; });
    let postCount = 0;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(),
      [`POST ${base}/items`]: (request) => ++postCount === 1 ? originalResponse : postCount === 2
        ? json(201, item({ id: 'a', title: JSON.parse(request.body).title }))
        : postCount === 3 ? json(503) : json(201, item({ id: 'b', title: JSON.parse(request.body).title })),
    });
    const firstMount = app();
    let form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Attempt A');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'POST', `${base}/items`)).toHaveLength(1));
    const original = requestsOf(fake.requests, 'POST', `${base}/items`)[0]!;
    firstMount.unmount();

    vi.useFakeTimers({ shouldAdvanceTime: true });
    app();
    form = await screen.findByRole('form', { name: 'Add an item' });
    expect(within(form).getByRole('button', { name: 'Check again' })).toBeVisible();
    await userEvent.click(within(form).getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'POST', `${base}/items`)).toHaveLength(2));
    await act(async () => { await vi.advanceTimersByTimeAsync(10_001); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add item' })).toBeVisible());
    vi.useRealTimers();

    form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Attempt B');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await within(form).findByRole('button', { name: 'Check again' });
    const storageKey = `tendo.pendingItemCreate.v1:${session().userId}:${HOUSEHOLD_ID}`;
    const b = JSON.parse(sessionStorage.getItem(storageKey)!);
    await act(async () => { releaseOriginal(json(201, item({ id: 'late-a', title: 'Attempt A' }))); });
    expect(JSON.parse(sessionStorage.getItem(storageKey)!)).toEqual(b);
    expect(within(form).getByRole('button', { name: 'Check again' })).toBeVisible();
    expect(requestsOf(fake.requests, 'POST', `${base}/items`)).toHaveLength(3);
    await userEvent.click(within(form).getByRole('button', { name: 'Check again' }));
    await screen.findByText('“Attempt B” was added.');
    const posts = requestsOf(fake.requests, 'POST', `${base}/items`);
    expect(posts).toHaveLength(4);
    expect(posts[1]!.headers.get('Idempotency-Key')).toBe(original.headers.get('Idempotency-Key'));
    expect(JSON.parse(posts[1]!.body)).toEqual(JSON.parse(original.body));
    expect(posts[3]!.headers.get('Idempotency-Key')).toBe(b.key);
    expect(JSON.parse(posts[3]!.body)).toEqual(b.body);
  }, 20_000);
  it('defaults Repeat off and sends an exact one-off body', async () => {
    const source: Item[] = [];
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, () => source), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: (request) => { const created = item({ id: 'created-live', title: JSON.parse(request.body).title }); source.push(created); return json(201, created); } });
    app();
    const form = await openForm();
    expect(screen.queryByText('Renew passport')).not.toBeInTheDocument();
    expect(within(form).getByRole('switch', { name: 'Repeat' })).not.toBeChecked();
    expect(within(form).queryByRole('spinbutton', { name: 'Repeat every' })).not.toBeInTheDocument();
    expect(within(form).queryByRole('switch', { name: /Count the next repeat/ })).not.toBeInTheDocument();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Renew passport');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await screen.findByText('“Renew passport” was added.');
    expect(await screen.findByText('Renew passport')).toBeVisible();
    const post = requestsOf(fake.requests, 'POST', `${base}/items`)[0]!;
    expect(JSON.parse(post.body)).toEqual({ title: 'Renew passport', subjectId: 's-1', recurrence: null });
    expect(post.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f]{32}$/);
    expect(Object.hasOwn(JSON.parse(post.body), 'responsibleUserId')).toBe(false);
  });

  it('recovery 422 loads the catalogue, keeps the draft mounted, then corrects subject with a fresh key', async () => {
    const key = 'b'.repeat(32);
    const body = { title: 'Recover subject', subjectId: 'missing', recurrence: null };
    sessionStorage.setItem(`tendo.pendingItemCreate.v1:${session().userId}:${HOUSEHOLD_ID}`, JSON.stringify({ version: 1, key, body }));
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    let posts = 0;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: () => pending, [memberList]: memberPage(), [`POST ${base}/items`]: (request) => ++posts === 1 ? json(422, { type: 'about:blank', title: 'Validation Failed', status: 422, field: 'subjectId', code: 'invalid_reference' }) : json(201, item({ title: JSON.parse(request.body).title, subjectId: JSON.parse(request.body).subjectId })) });
    app();
    const form = await screen.findByRole('form', { name: 'Add an item' });
    await userEvent.click(within(form).getByRole('button', { name: 'Check again' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('Choose a person or thing.');
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(1));
    expect(screen.getByRole('form', { name: 'Add an item' })).toBe(form);
    expect(within(form).getByLabelText('What needs doing?')).toHaveValue(body.title);
    expect(within(form).getByRole('option', { name: 'Person or thing' })).toBeInTheDocument();
    // The editable draft already offers Cancel in its pinned action bar; the loading Cancel must not follow it.
    expect(within(form.closest('dialog')!).getAllByRole('button', { name: 'Cancel' })).toHaveLength(1);
    await act(async () => release(json(200, { items: [{ ...subject, id: 's-2', name: 'Garage' }], nextCursor: null })));
    await userEvent.selectOptions(within(form).getByLabelText('For'), 's-2');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await screen.findByText('“Recover subject” was added.');
    const postsSent = requestsOf(fake.requests, 'POST', `${base}/items`);
    expect(postsSent.map((request) => request.headers.get('Idempotency-Key'))).toEqual([key, expect.not.stringMatching(new RegExp(`^${key}$`))]);
    expect(JSON.parse(postsSent[1]!.body)).toEqual({ title: body.title, subjectId: 's-2', recurrence: null });
  });

  it('recovery 422 whose catalogue load fails keeps one Cancel and retries the catalogue for the editable draft', async () => {
    const key = 'c'.repeat(32);
    const body = { title: 'Recover after failure', subjectId: 'missing', recurrence: null };
    sessionStorage.setItem(`tendo.pendingItemCreate.v1:${session().userId}:${HOUSEHOLD_ID}`, JSON.stringify({ version: 1, key, body }));
    let subjectCalls = 0;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [memberList]: memberPage(),
      [subjectList]: () => ++subjectCalls === 1 ? json(503) : json(200, { items: [{ ...subject, id: 's-2', name: 'Garage' }], nextCursor: null }),
      [`POST ${base}/items`]: json(422, { type: 'about:blank', title: 'Validation Failed', status: 422, field: 'subjectId', code: 'invalid_reference' }) });
    app();
    const form = await screen.findByRole('form', { name: 'Add an item' });
    await userEvent.click(within(form).getByRole('button', { name: 'Check again' }));
    const failure = await screen.findByText('People and things could not be loaded. Try again.');
    const dialog = form.closest('dialog')!;
    expect(dialog).toContainElement(failure);
    expect(within(dialog).getAllByRole('button', { name: 'Cancel' })).toHaveLength(1);
    expect(within(form).getByLabelText('What needs doing?')).toHaveValue(body.title);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(await within(form).findByRole('option', { name: 'Garage' })).toBeInTheDocument();
    expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(2);
    expect(within(dialog).getAllByRole('button', { name: 'Cancel' })).toHaveLength(1);
    expect(within(form).getByLabelText('What needs doing?')).toHaveValue(body.title);
  });

  it('moves focus from a successful catalogue retry on an editable recovery draft to the For field it fills', async () => {
    const key = 'e'.repeat(32);
    const body = { title: 'Refocus after retry', subjectId: 'missing', recurrence: null };
    sessionStorage.setItem(`tendo.pendingItemCreate.v1:${session().userId}:${HOUSEHOLD_ID}`, JSON.stringify({ version: 1, key, body }));
    let subjectCalls = 0;
    let release!: (response: Response) => void;
    installFakeServer({ ...routes, ...itemRoutes(base, []), [memberList]: memberPage(),
      [subjectList]: () => ++subjectCalls === 1 ? json(503) : new Promise<Response>((resolve) => { release = resolve; }),
      [`POST ${base}/items`]: json(422, { type: 'about:blank', title: 'Validation Failed', status: 422, field: 'subjectId', code: 'invalid_reference' }) });
    app();
    const form = await screen.findByRole('form', { name: 'Add an item' });
    await userEvent.click(within(form).getByRole('button', { name: 'Check again' }));
    const failure = await screen.findByText('People and things could not be loaded. Try again.');
    await userEvent.click(within(failure.parentElement!).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(subjectCalls).toBe(2));
    await act(async () => release(json(200, { items: [{ ...subject, id: 's-2', name: 'Garage' }], nextCursor: null })));
    expect(await within(form).findByRole('option', { name: 'Garage' })).toBeInTheDocument();
    // The form never remounts, so its title autofocus cannot catch the retry; the For field the catalogue fills takes focus.
    await waitFor(() => expect(within(form).getByLabelText('For')).toHaveFocus());
    expect(within(form).getByLabelText('What needs doing?')).toHaveValue(body.title);
  });

  it('leaves focus where the user moved it while an editable recovery draft retries its catalogue', async () => {
    const key = '1'.repeat(32);
    const body = { title: 'Typing during retry', subjectId: 'missing', recurrence: null };
    sessionStorage.setItem(`tendo.pendingItemCreate.v1:${session().userId}:${HOUSEHOLD_ID}`, JSON.stringify({ version: 1, key, body }));
    let subjectCalls = 0;
    let release!: (response: Response) => void;
    installFakeServer({ ...routes, ...itemRoutes(base, []), [memberList]: memberPage(),
      [subjectList]: () => ++subjectCalls === 1 ? json(503) : new Promise<Response>((resolve) => { release = resolve; }),
      [`POST ${base}/items`]: json(422, { type: 'about:blank', title: 'Validation Failed', status: 422, field: 'subjectId', code: 'invalid_reference' }) });
    app();
    const form = await screen.findByRole('form', { name: 'Add an item' });
    await userEvent.click(within(form).getByRole('button', { name: 'Check again' }));
    const failure = await screen.findByText('People and things could not be loaded. Try again.');
    await userEvent.click(within(failure.parentElement!).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(subjectCalls).toBe(2));
    const title = within(form).getByLabelText('What needs doing?');
    await userEvent.click(title);
    expect(title).toHaveFocus();
    await act(async () => release(json(200, { items: [{ ...subject, id: 's-2', name: 'Garage' }], nextCursor: null })));
    expect(await within(form).findByRole('option', { name: 'Garage' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('People and things could not be loaded. Try again.')).not.toBeInTheDocument());
    expect(title).toHaveFocus();
  });

  it('a locked re-check after an editable draft whose catalogue failed keeps one Cancel', async () => {
    const key = 'd'.repeat(32);
    const body = { title: 'Locked after failure', subjectId: 'missing', recurrence: null };
    sessionStorage.setItem(`tendo.pendingItemCreate.v1:${session().userId}:${HOUSEHOLD_ID}`, JSON.stringify({ version: 1, key, body }));
    let posts = 0;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [memberList]: memberPage(), [subjectList]: json(503),
      [`POST ${base}/items`]: () => ++posts === 1
        ? json(422, { type: 'about:blank', title: 'Validation Failed', status: 422, field: 'subjectId', code: 'invalid_reference' })
        : Promise.reject(new Error('offline')) });
    app();
    const form = await screen.findByRole('form', { name: 'Add an item' });
    await userEvent.click(within(form).getByRole('button', { name: 'Check again' }));
    await screen.findByText('People and things could not be loaded. Try again.');
    const dialog = form.closest('dialog')!;
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    expect(await within(form).findByRole('button', { name: 'Check again' })).toBeVisible();
    expect(requestsOf(fake.requests, 'POST', `${base}/items`)).toHaveLength(2);
    // The catalogue error is back beside the locked form; only the form's action bar offers Cancel.
    expect(within(dialog).getByText('People and things could not be loaded. Try again.')).toBeVisible();
    expect(within(dialog).getAllByRole('button', { name: 'Cancel' })).toHaveLength(1);
  });

  it('moves focus from a successful catalogue retry beside a locked recovery form to Check again', async () => {
    const key = 'f'.repeat(32);
    const body = { title: 'Locked refocus', subjectId: 'missing', recurrence: null };
    sessionStorage.setItem(`tendo.pendingItemCreate.v1:${session().userId}:${HOUSEHOLD_ID}`, JSON.stringify({ version: 1, key, body }));
    let posts = 0;
    let subjectCalls = 0;
    let release!: (response: Response) => void;
    installFakeServer({ ...routes, ...itemRoutes(base, []), [memberList]: memberPage(),
      [subjectList]: () => ++subjectCalls === 1 ? json(503) : new Promise<Response>((resolve) => { release = resolve; }),
      [`POST ${base}/items`]: () => ++posts === 1
        ? json(422, { type: 'about:blank', title: 'Validation Failed', status: 422, field: 'subjectId', code: 'invalid_reference' })
        : Promise.reject(new Error('offline')) });
    app();
    const form = await screen.findByRole('form', { name: 'Add an item' });
    await userEvent.click(within(form).getByRole('button', { name: 'Check again' }));
    await screen.findByText('People and things could not be loaded. Try again.');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    const checkAgain = await within(form).findByRole('button', { name: 'Check again' });
    expect(within(form).getByLabelText('For')).toBeDisabled();
    const failure = screen.getByText('People and things could not be loaded. Try again.');
    await userEvent.click(within(failure.parentElement!).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(subjectCalls).toBe(2));
    await act(async () => release(json(200, { items: [{ ...subject, id: 's-2', name: 'Garage' }], nextCursor: null })));
    await waitFor(() => expect(screen.queryByText('People and things could not be loaded. Try again.')).not.toBeInTheDocument());
    // For is frozen while the create is unconfirmed, so the locked form's own action takes focus.
    await waitFor(() => expect(checkAgain).toHaveFocus());
  });

  it('pending-create recovery renders immediately and retries unchanged despite failed subject fetches', async () => {
    const key = 'a'.repeat(32);
    const body = { title: 'Frozen recovery', subjectId: 'missing', recurrence: null };
    sessionStorage.setItem(`tendo.pendingItemCreate.v1:${session().userId}:${HOUSEHOLD_ID}`, JSON.stringify({ version: 1, key, body }));
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: json(503), [memberList]: memberPage(), [`GET ${base}/subjects/missing`]: json(503), [`POST ${base}/items`]: () => json(201, item({ title: body.title, subjectId: body.subjectId })) });
    app();
    const form = await screen.findByRole('form', { name: 'Add an item' });
    expect(within(form).getByRole('button', { name: 'Check again' })).toBeEnabled();
    await userEvent.click(within(form).getByRole('button', { name: 'Check again' }));
    await screen.findByText('“Frozen recovery” was added.');
    const post = requestsOf(fake.requests, 'POST', `${base}/items`)[0]!;
    expect(post.headers.get('Idempotency-Key')).toBe(key);
    expect(post.body).toBe(JSON.stringify(body));
  });

  it('retries an uncertain item create with its stored key and exact body while inputs are frozen', async () => {
    let posts = 0;
    let persistedBeforeRequest: { key: string; body: string } | undefined;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: (request) => {
      if (posts++ === 0) {
        const stored = sessionStorage.getItem(`tendo.pendingItemCreate.v1:${session().userId}:${HOUSEHOLD_ID}`);
        if (stored) { const parsed = JSON.parse(stored); persistedBeforeRequest = { key: parsed.key, body: JSON.stringify(parsed.body) }; }
        return Promise.reject(new Error('offline'));
      }
      return json(201, item({ title: JSON.parse(request.body).title }));
    } });
    app();
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Retry item');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    expect(await within(form).findByText('We couldn’t confirm this was saved.')).toBeVisible();
    const first = requestsOf(fake.requests, 'POST', `${base}/items`)[0]!;
    expect(first.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f]{32}$/);
    expect(persistedBeforeRequest).toEqual({ key: first.headers.get('Idempotency-Key'), body: first.body });
    expect(within(form).getByLabelText('What needs doing?')).toBeDisabled();
    await userEvent.click(within(form).getByRole('button', { name: 'Check again' }));
    await screen.findByText('“Retry item” was added.');
    const postsSent = requestsOf(fake.requests, 'POST', `${base}/items`);
    expect(postsSent).toHaveLength(2);
    expect(postsSent[1]!.headers.get('Idempotency-Key')).toBe(first.headers.get('Idempotency-Key'));
    expect(postsSent[1]!.body).toBe(first.body);
  });

  it('uses a fresh key for a deliberate create after success', async () => {
    let posts = 0;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: (request) => json(201, item({ id: `i-${++posts}`, title: JSON.parse(request.body).title })) });
    app();
    let form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'First');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await screen.findByText('“First” was added.');
    await userEvent.click(await screen.findByRole('button', { name: 'Add item' }));
    form = await screen.findByRole('form', { name: 'Add an item' });
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Second');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await screen.findByText('“Second” was added.');
    const postsSent = requestsOf(fake.requests, 'POST', `${base}/items`);
    expect(postsSent[1]!.headers.get('Idempotency-Key')).not.toBe(postsSent[0]!.headers.get('Idempotency-Key'));
  });

  it('restores a pending create after App remount and retries the stored body', async () => {
    let posts = 0;
    const archivedSubject = { ...subject, archived: true };
    let archived = false;
    const server = { ...routes, ...itemRoutes(base, []), [subjectList]: (request: RecordedRequest) => json(200, { items: request.query.get('archived') === 'true' ? (archived ? [archivedSubject] : []) : (archived ? [] : [subject]), nextCursor: null }), [memberList]: memberPage(), [`POST ${base}/items`]: (request: RecordedRequest) => { if (++posts === 1) { archived = true; return Promise.reject(new Error('offline')); } return json(201, item({ title: JSON.parse(request.body).title })); } };
    const first = installFakeServer(server);
    app();
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Reload item');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await within(form).findByText('We couldn’t confirm this was saved.');
    const firstPost = requestsOf(first.requests, 'POST', `${base}/items`)[0]!;
    cleanup();
    const reloaded = installFakeServer(server);
    document.body.focus();
    app();
    await waitFor(() => expect(screen.getByRole('dialog')).toBeVisible());
    const restored = await screen.findByRole('form', { name: 'Add an item' });
    expect(within(restored).getByLabelText('What needs doing?')).toHaveValue('Reload item');
    expect(within(restored).getByLabelText('What needs doing?')).toBeDisabled();
    expect(await within(restored).findByRole('button', { name: 'Check again' })).toBeVisible();
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('form', { name: 'Add an item' }).querySelector('[role="status"]')).toHaveFocus());
    await userEvent.click(within(restored).getByRole('button', { name: 'Check again' }));
    await screen.findByText('“Reload item” was added.');
    const resent = requestsOf(reloaded.requests, 'POST', `${base}/items`)[0]!;
    expect(resent.headers.get('Idempotency-Key')).toBe(firstPost.headers.get('Idempotency-Key'));
    expect(resent.body).toBe(firstPost.body);
  });

  it('offers a household member’s person in the Add subject chooser', async () => {
    installFakeServer({
      ...routes, ...itemRoutes(base, []),
      [subjectList]: json(200, { items: [{ ...subject, linkedUserId: session().userId }], nextCursor: null }),
      [memberList]: memberPage(),
    });
    app();
    await screen.findByRole('heading', { name: 'Home' });
    await userEvent.click(await screen.findByRole('button', { name: 'Add item' }));
    const form = await screen.findByRole('form', { name: 'Add an item' });
    expect(within(form).getByRole('option', { name: 'Anna' })).toBeVisible();
  });

  it('Add loads subject pages only when opened and shows chooser only after full paging', async () => {
    const second = { ...subject, id: 's-2', name: 'Garage' };
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: (request) => {
      if (request.query.has('id')) return json(200, { items: [], nextCursor: null });
      return request.query.get('cursor') === 'subject-cursor' ? json(200, { items: [second], nextCursor: null }) : json(200, { items: [subject], nextCursor: 'subject-cursor' });
    }, [memberList]: memberPage() });
    app();
    await screen.findByRole('heading', { name: 'Home' });
    await screen.findByRole('button', { name: 'Add item' });
    expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Add item' }));
    const form = await screen.findByRole('form', { name: 'Add an item' });
    expect(within(form).getByRole('option', { name: 'Garage' })).toBeVisible();
    expect(requestsOf(fake.requests, 'GET', `${base}/subjects`).map((request) => request.query.get('cursor'))).toEqual([null, 'subject-cursor']);
  });

  it.each([json(401), json(200, { items: [{ ...subject, name: 'Obsolete household A' }], nextCursor: null })])('drops an old Add catalogue response after the home household changes in place', async (response) => {
    let release!: (response: Response) => void;
    const deferred = new Promise<Response>((resolve) => { release = resolve; });
    const householdB = { ...household, id: 'household-b', name: 'Household B' };
    const baseB = '/api/v1/households/household-b';
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item()]), ...itemRoutes(baseB, [item({ id: 'b-1', title: 'Household B row' })]), [subjectList]: (request) => request.query.has('id') ? json(200, { items: [subject], nextCursor: null }) : deferred, [memberList]: memberPage(), [`GET ${baseB}`]: json(200, householdB), [`GET ${baseB}/subjects`]: json(200, { items: [], nextCursor: null }), [`GET ${baseB}/members`]: memberPage() });
    const signedOut = vi.fn();
    const home = (householdId: string) => <MemoryRouter><I18nProvider><SignedInQueryProvider><HouseholdDataProvider userId={session().userId} householdId={householdId} onSignedOut={signedOut}><HomeScreen session={{ ...session(), defaultHouseholdId: householdId }} onSignedOut={signedOut} onOpenPeople={() => {}} onOpenItem={() => {}} onOpenAllItems={() => {}} /></HouseholdDataProvider></SignedInQueryProvider></I18nProvider></MemoryRouter>;
    const view = render(home(HOUSEHOLD_ID));
    await userEvent.click(await screen.findByRole('button', { name: 'Add item' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/subjects`).filter((request) => !request.query.has('id'))).toHaveLength(1));
    view.rerender(home(householdB.id));
    await screen.findByText('Household B row');
    await act(async () => release(response));
    await act(async () => { await Promise.resolve(); });
    expect(signedOut).not.toHaveBeenCalled();
    expect(screen.queryByRole('option', { name: 'Obsolete household A' })).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Add an item' })).not.toBeInTheDocument();
  });

  it('ignores older member pages resolved out of order', async () => {
    let resolveFirst!: (response: Response) => void;
    let resolveSecond!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => { resolveFirst = resolve; });
    const second = new Promise<Response>((resolve) => { resolveSecond = resolve; });
    let calls = 0;
    installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: () => (++calls === 1 ? memberPage() : calls === 2 ? first : second) });
    app(); await openForm();
    await userEvent.click(within(await screen.findByRole('form', { name: 'Add an item' })).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Add item' }));
    await waitFor(() => expect(calls).toBe(3));
    await act(async () => resolveSecond(json(200, { items: [ownerMember, secondMember], nextCursor: null })));
    await waitFor(() => expect(screen.getByLabelText('Assigned to')).toBeVisible());
    await act(async () => resolveFirst(json(200, { items: [ownerMember], nextCursor: null })));
    expect(screen.getByRole('option', { name: 'petr' })).toBeInTheDocument();
  });

  it('caps Add catalogue paging without exposing a partial chooser and allows retry', async () => {
    let failWalk = false;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: (request) => {
      if (failWalk) return json(503);
      return json(200, { items: [subject], nextCursor: `cursor-${request.query.get('cursor') ?? 'start'}` });
    }, [memberList]: memberPage() });
    app();
    await screen.findByRole('button', { name: 'Add item' });
    await userEvent.click(screen.getByRole('button', { name: 'Add item' }));
    const capped = await screen.findByText('People and things could not be loaded. Try again.');
    expect(capped).toBeVisible();
    expect(screen.queryByRole('form', { name: 'Add an item' })).not.toBeInTheDocument();
    // With no form in the dialog, the error box carries the only Cancel.
    expect(within(capped.closest('dialog')!).getAllByRole('button', { name: 'Cancel' })).toEqual([within(capped.parentElement!).getByRole('button', { name: 'Cancel' })]);
    expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(20);
    failWalk = true;
    await userEvent.click(within(screen.getByText('People and things could not be loaded. Try again.').parentElement!).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('People and things could not be loaded. Try again.')).toBeVisible();
    expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(21);
    expect(screen.queryByRole('form', { name: 'Add an item' })).not.toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(within(screen.getByText('People and things could not be loaded. Try again.').parentElement!).getByRole('button', { name: 'Try again' })));
  });

  it('moves focus from a successful but empty Add catalogue retry to People and things', async () => {
    let fail = true;
    installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: () => fail ? json(503) : json(200, { items: [], nextCursor: null }), [memberList]: memberPage() });
    app();
    await userEvent.click(await screen.findByRole('button', { name: 'Add item' }));
    const retry = within((await screen.findByText('People and things could not be loaded. Try again.')).parentElement!).getByRole('button', { name: 'Try again' });
    fail = false;
    await userEvent.click(retry);
    const empty = await screen.findByText('Add a person or thing before adding an item.');
    await waitFor(() => expect(document.activeElement).toBe(within(empty.parentElement!).getByRole('button', { name: 'People and things' })));
  });

  it('moves focus from a successful Add catalogue retry into the form', async () => {
    let fail = true;
    let release!: (response: Response) => void;
    installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: () => fail ? json(503) : new Promise<Response>((resolve) => { release = resolve; }), [memberList]: memberPage() });
    app();
    await userEvent.click(await screen.findByRole('button', { name: 'Add item' }));
    const retry = within((await screen.findByText('People and things could not be loaded. Try again.')).parentElement!).getByRole('button', { name: 'Try again' });
    fail = false;
    await userEvent.click(retry);
    await act(async () => release(json(200, { items: [subject], nextCursor: null })));
    const form = await screen.findByRole('form', { name: 'Add an item' });
    await waitFor(() => expect(document.activeElement).toBe(within(form).getByLabelText('What needs doing?')));
  });

  it('withholds the chooser until the full active catalogue walk succeeds', async () => {
    let releaseSecond!: (response: Response) => void;
    const second = new Promise<Response>((resolve) => { releaseSecond = resolve; });
    let calls = 0;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: (request) => {
      if (request.query.has('id')) return json(200, { items: [], nextCursor: null });
      if (++calls === 1) return json(200, { items: [subject], nextCursor: 'page-two' });
      return second;
    }, [memberList]: memberPage() });
    app();
    await screen.findByRole('button', { name: 'Add item' });
    await userEvent.click(screen.getByRole('button', { name: 'Add item' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(2));
    expect(screen.queryByRole('form', { name: 'Add an item' })).not.toBeInTheDocument();
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('Loading…');
    await act(async () => releaseSecond(json(200, { items: [{ ...subject, id: 's-2', name: 'Garage' }], nextCursor: null })));
    const form = await screen.findByRole('form', { name: 'Add an item' });
    expect(within(form).getByRole('option', { name: 'Garage' })).toBeVisible();
  });

  it('closes and reopens Add without accepting the earlier subject catalogue response', async () => {
    let release!: (response: Response) => void;
    let calls = 0;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: () => ++calls === 1 ? pending : json(200, { items: [subject], nextCursor: null }), [memberList]: memberPage() });
    app();
    await screen.findByRole('heading', { name: 'Home' });
    await screen.findByRole('button', { name: 'Add item' });
    await userEvent.click(screen.getByRole('button', { name: 'Add item' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(1));
    await userEvent.click((await screen.findByRole('dialog')).querySelector('header button[aria-label="Close"]')!);
    await userEvent.click(screen.getByRole('button', { name: 'Add item' }));
    const form = await screen.findByRole('form', { name: 'Add an item' });
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(2));
    await act(async () => { release(json(200, { items: [{ ...subject, name: 'Obsolete' }], nextCursor: null })); });
    expect(within(form).getByRole('option', { name: 'Anna' })).toBeInTheDocument();
    expect(within(form).queryByRole('option', { name: 'Obsolete' })).not.toBeInTheDocument();
  });

  it('ignores obsolete label success and unauthorized responses after navigating away and back', async () => {
    for (const result of [json(200, { items: [{ ...subject, name: 'Obsolete labels' }], nextCursor: null }), json(401)]) {
      let release!: (response: Response) => void;
      const deferred = new Promise<Response>((resolve) => { release = resolve; });
      let subjectCalls = 0;
      const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: () => ++subjectCalls <= 2 ? deferred : json(200, { items: [subject], nextCursor: null }), [memberList]: memberPage(), 'GET /api/v1/auth/setup': json(200, { required: false }) });
      const signedOut = vi.fn();
      const view = render(<MemoryRouter><I18nProvider><SignedInQueryProvider><ItemsScreen userId={session().userId} householdId={HOUSEHOLD_ID} onOpenPeople={() => {}} onOpenItem={() => {}} onOpenAllItems={() => {}} onSignedOut={signedOut} /></SignedInQueryProvider></I18nProvider></MemoryRouter>);
      await screen.findByText('Renew passport');
      await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(2));
      view.unmount();
      render(<MemoryRouter><I18nProvider><SignedInQueryProvider><ItemsScreen userId={session().userId} householdId={HOUSEHOLD_ID} onOpenPeople={() => {}} onOpenItem={() => {}} onOpenAllItems={() => {}} onSignedOut={signedOut} /></SignedInQueryProvider></I18nProvider></MemoryRouter>);
      await screen.findByText('Anna');
      await act(async () => release(result));
      expect(screen.queryByText('Obsolete labels')).not.toBeInTheDocument();
      expect(signedOut).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it('never signs out from an Add catalogue or member 401 that settles across unmount', async () => {
    // Sweeps the unmount across every microtask between the response and its handling, so no async boundary can act late.
    for (const target of ['catalogue', 'members'] as const) {
      for (let ticks = 0; ticks <= 12; ticks++) {
        let mounted = true;
        const views: Array<ReturnType<typeof render>> = [];
        const unmountLater = () => {
          let chain = Promise.resolve();
          for (let tick = 0; tick < ticks; tick++) chain = chain.then(() => {});
          void chain.then(() => { mounted = false; views[0]!.unmount(); });
        };
        let memberCalls = 0;
        installFakeServer({
          ...routes,
          ...itemRoutes(base, []),
          [subjectList]: (request) => { if (target !== 'catalogue') return subjectPages(request); unmountLater(); return json(401); },
          [memberList]: () => { if (target !== 'members' || ++memberCalls === 1) return memberPage(); unmountLater(); return json(401); },
        });
        const lateSignOut = vi.fn();
        views.push(render(<MemoryRouter><I18nProvider><SignedInQueryProvider><ItemsScreen userId={session().userId} householdId={HOUSEHOLD_ID} onOpenPeople={() => {}} onOpenItem={() => {}} onOpenAllItems={() => {}} onSignedOut={() => { if (!mounted) lateSignOut(); }} /></SignedInQueryProvider></I18nProvider></MemoryRouter>));
        await userEvent.click(await screen.findByRole('button', { name: 'Add item' }));
        await waitFor(() => expect(mounted).toBe(false));
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(lateSignOut, `${target} unmounted after ${ticks} microtasks`).not.toHaveBeenCalled();
        cleanup();
      }
    }
  });

  it('signs out on a current label 401 and ignores a stale response after unmount', async () => {
    let release!: (response: Response) => void;
    const deferred = new Promise<Response>((resolve) => { release = resolve; });
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: () => deferred, [memberList]: memberPage(), 'GET /api/v1/auth/setup': json(200, { required: false }) });
    const signedOut = vi.fn();
    render(<MemoryRouter><I18nProvider><SignedInQueryProvider><ItemsScreen userId={session().userId} householdId={HOUSEHOLD_ID} onOpenPeople={() => {}} onOpenItem={() => {}} onOpenAllItems={() => {}} onSignedOut={signedOut} /></SignedInQueryProvider></I18nProvider></MemoryRouter>);
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(2));
    cleanup();
    await act(async () => { release(json(401)); });
    expect(signedOut).not.toHaveBeenCalled();

    installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: json(401), [memberList]: memberPage(), 'GET /api/v1/auth/setup': json(200, { required: false }) });
    app();
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeVisible();
  });

  it('ignores a stale 401 member response after add is cancelled', async () => {
    let resolveMembers!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { resolveMembers = resolve; });
    let calls = 0;
    installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: () => ++calls === 1 ? memberPage() : pending });
    app();
    await screen.findByRole('heading', { name: 'Home' });
    await userEvent.click(await screen.findByRole('button', { name: 'Add item' }));
    const form = await screen.findByRole('form', { name: 'Add an item' });
    await userEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    await act(async () => resolveMembers(json(401)));
    expect(screen.getByRole('heading', { name: 'Home' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Welcome back' })).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Add an item' })).not.toBeInTheDocument();
  });

  it('creates an item with the selected responsible member', async () => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: (request) => json(201, item({ title: JSON.parse(request.body).title, responsibleUserId: JSON.parse(request.body).responsibleUserId })) });
    app();
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Call dentist');
    await userEvent.selectOptions(within(form).getByLabelText('Assigned to'), 'u-2');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await screen.findByText('“Call dentist” was added.');
    expect(JSON.parse(requestsOf(fake.requests, 'POST', `${base}/items`)[0]!.body)).toEqual({ title: 'Call dentist', subjectId: 's-1', recurrence: null, responsibleUserId: 'u-2' });
  });

  it('hides the responsible field for a single-member household', async () => {
    installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage([ownerMember]) });
    app();
    const form = await openForm();
    expect(within(form).queryByLabelText('Assigned to')).not.toBeInTheDocument();
  });

  it.each([{ fluid: false, mode: 'fixed' }, { fluid: true, mode: 'after_completion' }])('creates repeat mode $mode with chosen interval', async ({ fluid, mode }) => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: (request) => json(201, item({ title: JSON.parse(request.body).title })) });
    app();
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Check smoke alarm');
    await userEvent.click(within(form).getByRole('switch', { name: 'Repeat' }));
    expect(within(form).getByRole('spinbutton', { name: 'Repeat every' })).toBeVisible();
    expect(within(form).getByRole('switch', { name: /count the next repeat/i })).not.toBeChecked();
    expect(within(form).getByText('The boiler check follows its original schedule. If you finish late, the next check stays on the next scheduled date.')).toBeVisible();
    await userEvent.clear(within(form).getByRole('spinbutton'));
    await userEvent.type(within(form).getByRole('spinbutton'), '3');
    await userEvent.selectOptions(within(form).getByRole('combobox', { name: 'Repeat interval' }), 'month');
    if (fluid) {
      await userEvent.click(within(form).getByRole('switch', { name: /count the next repeat/i }));
      expect(within(form).getByText('The next boiler check is scheduled 3 months after you complete this one.')).toBeVisible();
    }
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await screen.findByText('“Check smoke alarm” was added.');
    expect(JSON.parse(requestsOf(fake.requests, 'POST', `${base}/items`)[0]!.body)).toEqual({ title: 'Check smoke alarm', subjectId: 's-1', recurrence: { intervalValue: 3, intervalUnit: 'month', mode } });
  });

  it('loads active subject pages only after opening Add; the chooser preserves full paging', async () => {
    const second: Subject = { ...subject, id: 's-2', name: 'Garage' };
    const created = item({ id: 'i-2', subjectId: 's-2', title: 'Check the roof' });
    const source: Item[] = [];
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, () => source),
      [subjectList]: (request) => {
        if (request.query.get('archived') === 'true') return json(200, { items: [], nextCursor: null });
        return request.query.get('cursor') === 'subject-cursor'
          ? json(200, { items: [second], nextCursor: null })
          : json(200, { items: [subject], nextCursor: 'subject-cursor' });
      },
      [`POST ${base}/items`]: (request) => { const saved = { ...created, title: JSON.parse(request.body).title }; source.push(saved); return json(201, saved); },
    });
    app();
    await screen.findByRole('heading', { name: 'Home' });
    await screen.findByRole('button', { name: 'Add item' });
    expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(0);
    const form = await openForm();
    expect(screen.queryByText('Check the roof')).not.toBeInTheDocument();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Check the roof');
    await userEvent.selectOptions(within(form).getByLabelText('For'), 's-2');
    expect(within(form).getByRole('option', { name: 'Garage' })).toBeVisible();
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await screen.findByText('Check the roof');
    const row = screen.getByText('Check the roof').closest('li')!;
    expect(row).toHaveTextContent('Garage');
    expect(JSON.parse(requestsOf(fake.requests, 'POST', `${base}/items`)[0]!.body)).toEqual({ title: 'Check the roof', subjectId: 's-2', recurrence: null });
    const subjectRequests = requestsOf(fake.requests, 'GET', `${base}/subjects`);
    expect(subjectRequests.map((request) => request.query.get('cursor'))).toContain('subject-cursor');
  });

  it('retains and retries an item create attempt after 503 with the same key and body', async () => {
    let posts = 0;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: (request) => ++posts === 1 ? json(503) : json(201, item({ title: JSON.parse(request.body).title })) });
    app();
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Retry after 503');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await within(form).findByText('We couldn’t confirm this was saved.');
    const first = requestsOf(fake.requests, 'POST', `${base}/items`)[0]!;
    expect(sessionStorage.getItem(`tendo.pendingItemCreate.v1:${session().userId}:${HOUSEHOLD_ID}`)).not.toBeNull();
    await userEvent.click(within(form).getByRole('button', { name: 'Check again' }));
    await screen.findByText('“Retry after 503” was added.');
    const retry = requestsOf(fake.requests, 'POST', `${base}/items`)[1]!;
    expect(retry.headers.get('Idempotency-Key')).toBe(first.headers.get('Idempotency-Key'));
    expect(retry.body).toBe(first.body);
  });

  it('clears a definitive create rejection and uses a fresh key on the next deliberate submit', async () => {
    let posts = 0;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: (request) => ++posts === 1 ? json(400) : json(201, item({ title: JSON.parse(request.body).title })) });
    app();
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Definitive rejection');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await within(form).findByRole('alert');
    const first = requestsOf(fake.requests, 'POST', `${base}/items`)[0]!;
    expect(sessionStorage.getItem(`tendo.pendingItemCreate.v1:${session().userId}:${HOUSEHOLD_ID}`)).toBeNull();
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await screen.findByText('“Definitive rejection” was added.');
    const second = requestsOf(fake.requests, 'POST', `${base}/items`)[1]!;
    expect(second.headers.get('Idempotency-Key')).not.toBe(first.headers.get('Idempotency-Key'));
  });

  it('clears an idempotency-key reuse response and offers no retry', async () => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: json(422, { status: 422, code: 'idempotency_key_reused' }) });
    app();
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Reused key');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    expect(await screen.findByText('This wasn’t saved. Please add it again.')).toBeVisible();
    await waitFor(() => expect(screen.getByText('This wasn’t saved. Please add it again.').closest('[tabindex="-1"]')).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument();
    expect(sessionStorage.getItem(`tendo.pendingItemCreate.v1:${session().userId}:${HOUSEHOLD_ID}`)).toBeNull();
    expect(requestsOf(fake.requests, 'POST', `${base}/items`)).toHaveLength(1);
  });

  it('renders Repeat and after-completion switches with shared touch targets', async () => {
    installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage() });
    app();
    const form = await openForm();
    const repeat = within(form).getByRole('switch', { name: 'Repeat' });
    expect(repeat.closest('[data-switch-root]')).toHaveClass('min-h-11', 'w-14');
    expect(repeat).toHaveClass('h-full', 'w-full');
    await userEvent.click(repeat);
    const afterCompletion = within(form).getByRole('switch', { name: /count the next repeat/i });
    expect(afterCompletion.closest('[data-switch-root]')).toHaveClass('min-h-11', 'w-14');
    expect(afterCompletion).toHaveClass('h-full', 'w-full');
  });

  it('maps a 422 title error to a focused accessible field', async () => {
    installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: json(422, { type: 'about:blank', title: 'Validation Failed', status: 422, field: 'title', code: 'invalid_length' }) });
    app();
    const form = await openForm();
    const title = within(form).getByLabelText('What needs doing?');
    await userEvent.type(title, 'x');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('1 to 200 characters');
    expect(title).toHaveFocus();
    expect(title).toHaveAttribute('aria-invalid', 'true');
    expect(title.getAttribute('aria-describedby')).toBe(within(form).getByRole('alert').id);
  });

  it('distinguishes no subjects from a retryable subjects error', async () => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: json(200, { items: [], nextCursor: null }) });
    app();
    await screen.findByRole('heading', { name: 'Home' });
    await userEvent.click(await screen.findByRole('button', { name: 'Add item' }));
    expect(await screen.findByText('Add a person or thing before adding an item.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'People and things' })).toBeVisible();
    expect(fake.requests.some((request) => request.method === 'GET' && request.path === `${base}/items/summary`)).toBe(true);

    cleanup();
    cleanup();
    const failed = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: json(503) });
    app();
    await screen.findByRole('heading', { name: 'Home' });
    await userEvent.click(await screen.findByRole('button', { name: 'Add item' }));
    expect(await screen.findByText('People and things could not be loaded. Try again.')).toBeVisible();
    expect(screen.queryByText('Add a person or thing before adding an item.')).not.toBeInTheDocument();
    expect(failed.requests.filter((request) => request.method === 'GET' && request.path === `${base}/subjects`)).toHaveLength(1);
  });
});

describe('Home items', () => {
  it('never shows the unknown-subject fallback on a row whose label lookup has not answered yet', async () => {
    // Text a row ever showed, including text React replaced in the same task: removed nodes keep their content and
    // character-data records keep the old value, so a one-commit flash before the lookup is queued is still caught.
    const shown: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'characterData' && record.oldValue) shown.push(record.oldValue);
        for (const node of [...record.addedNodes, ...record.removedNodes]) if (node.textContent) shown.push(node.textContent);
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, characterDataOldValue: true });
    installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: () => new Promise<Response>(() => {}), [memberList]: memberPage() });
    app();
    const row = (await screen.findByText('Renew passport')).closest('li')!;
    await act(async () => { await Promise.resolve(); });
    observer.disconnect();
    expect(row).toHaveTextContent('Loading…');
    expect(shown.filter((text) => text.includes('Person or thing'))).toEqual([]);
  });

  it('avoids catalogue requests without rows and batch-loads only unique row subjects across groups', async () => {
    const noRows = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjects });
    app();
    await screen.findByRole('heading', { name: 'Home' });
    expect(requestsOf(noRows.requests, 'GET', `${base}/subjects`)).toHaveLength(0);
    cleanup();

    const states: Item['workflowState'][] = ['open', 'in_progress', 'waiting', 'open', 'paused'];
    const rows = Array.from({ length: 125 }, (_, index) => item({ id: `id-${index}`, subjectId: `s-${index}`, title: `Row ${index}`, workflowState: states[Math.floor(index / 25)]!, attention: index >= 75 && index < 100 ? 'upcoming' : 'needs_attention', attentionOn: index >= 75 && index < 100 ? '2027-01-01' : null }));
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, rows), [subjectList]: (request) => {
      const ids = request.query.getAll('id');
      expect(ids.length).toBeLessThanOrEqual(100);
      return json(200, { items: ids.map((id) => ({ ...subject, id, name: `Name ${id}` })), nextCursor: null });
    } });
    app();
    await screen.findByText('Name s-0');
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(4));
    const labelCalls = requestsOf(fake.requests, 'GET', `${base}/subjects`);
    expect(labelCalls.map((request) => request.query.getAll('id').length).sort((a, b) => a - b)).toEqual([25, 25, 100, 100]);
    expect(labelCalls.every((request) => request.query.get('limit') === '100' && request.query.get('cursor') === null)).toBe(true);
  });

  it('caps a group at 100 rows, links to All items, and moves focus to that link', async () => {
    const entries = Array.from({ length: 130 }, (_, index) => item({ id: `cap-${index}`, title: `Upcoming cap ${index}`, attention: 'upcoming', attentionOn: '2027-01-01' }));
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, entries), [subjectList]: subjects, [memberList]: memberPage() });
    app();
    await screen.findByText('Upcoming cap 0');
    const main = screen.getByRole('main');
    const group = (await within(main).findByRole('heading', { level: 2, name: 'Coming up 130 items' })).closest('section')!;
    const more = within(group).getByRole('button', { name: 'Show more (105 remaining)' });
    more.focus();
    for (const remaining of [80, 55, 30]) {
      await userEvent.keyboard('{Enter}');
      await waitFor(() => expect(within(group).getAllByRole('listitem')).toHaveLength(130 - remaining));
      if (remaining > 30) await waitFor(() => expect(within(group).getByRole('button', { name: `Show more (${remaining} remaining)` })).toHaveFocus());
    }
    expect(within(group).getAllByRole('listitem')).toHaveLength(100);
    expect(within(group).queryByRole('button', { name: /Show more/ })).not.toBeInTheDocument();
    const link = within(group).getByRole('link', { name: 'View all items' });
    expect(link).toHaveAttribute('href', '/items?status=upcoming');
    expect(link).toHaveAttribute('data-group-all', 'upcoming');
    await waitFor(() => expect(link).toHaveFocus());
    const groupRequests = requestsOf(fake.requests, 'GET', `${base}/items`).filter((request) => request.query.get('attention') === 'upcoming');
    expect(groupRequests).toHaveLength(4);
  });

  it('keeps a no-count All items link when overlapping pages exceed the cap but terminate under summary', async () => {
    const entries = Array.from({ length: 101 }, (_, index) => item({ id: `overlap-${index}`, title: `Overlap ${index}`, attention: 'upcoming', attentionOn: '2027-01-01' }));
    const pages = [
      { items: entries.slice(0, 25), nextCursor: 'page-1' },
      { items: [entries[24]!, ...entries.slice(25, 49)], nextCursor: 'page-2' },
      { items: entries.slice(49, 74), nextCursor: 'page-3' },
      { items: entries.slice(74, 99), nextCursor: 'page-4' },
      { items: entries.slice(99, 101), nextCursor: null },
    ];
    const fake = installFakeServer({
      ...routes,
      [subjectList]: subjects,
      [memberList]: memberPage(),
      [`GET ${base}/items/summary`]: () => summaryFails ? json(503, { type: 'about:blank', title: 'Unavailable', status: 503, code: 'unavailable' }) : json(200, { evaluatedOn: '2026-01-15', total: 100, needsAttention: 0, inProgress: 0, waiting: 0, upcoming: 100, paused: 0, done: 0, archived: 0 }),
      [`GET ${base}/items/overlap-0`]: json(404, { type: 'about:blank', title: 'Not found', status: 404, code: 'not_found' }),
      [`GET ${base}/items`]: (request) => {
        if (request.query.get('attention') !== 'upcoming') return json(200, { items: [], nextCursor: null });
        const pageIndex = request.query.has('cursor') ? Number(request.query.get('cursor')!.replace('page-', '')) : 0;
        return json(200, pages[pageIndex]!);
      },
    });
    let summaryFails = false;
    app();
    await screen.findByText('Overlap 0');
    const main = screen.getByRole('main');
    const section = (await within(main).findByRole('heading', { level: 2, name: 'Coming up 100 items' })).closest('section')!;
    while (within(section).queryByRole('button', { name: /Show more/ })) {
      await userEvent.click(within(section).getByRole('button', { name: /Show more/ }));
    }
    expect(within(section).getAllByRole('listitem')).toHaveLength(100);
    const link = within(section).getByRole('link', { name: 'View all items' });
    expect(link).toHaveAttribute('href', '/items?status=upcoming');
    expect(requestsOf(fake.requests, 'GET', `${base}/items`).filter((request) => request.query.get('attention') === 'upcoming')).toHaveLength(5);
    // A refresh that fails keeps the rendered rows, so it must keep the overflow evidence and the link too.
    summaryFails = true;
    await userEvent.click(within(section).getAllByRole('button', { name: /^Done/ })[0]!);
    await screen.findByText('This couldn’t be loaded. Try again in a moment.');
    const refreshed = within(screen.getByRole('main')).getByRole('heading', { level: 2, name: 'Coming up 100 items' }).closest('section')!;
    expect(within(refreshed).getAllByRole('listitem')).toHaveLength(100);
    expect(within(refreshed).getByRole('link', { name: 'View all items' })).toHaveAttribute('href', '/items?status=upcoming');
  });

  it('renders the see-all group label in Czech after an in-place locale change', async () => {
    const setterRef: LocaleSetterRef = { current: null };
    const entries = Array.from({ length: 101 }, (_, index) => item({ id: `cs-cap-${index}`, title: `Nadcházející ${index}`, attention: 'upcoming', attentionOn: '2027-01-01' }));
    installFakeServer({ ...routes, ...itemRoutes(base, entries), [subjectList]: subjects, [memberList]: memberPage() });
    appWithLocale(setterRef);
    await screen.findByText('Nadcházející 0');
    const main = screen.getByRole('main');
    for (const remaining of [76, 51, 26]) await userEvent.click(await within(main).findByRole('button', { name: `Show more (${remaining} remaining)` }));
    await act(async () => { setterRef.current?.('cs'); });
    expect(await within(main).findByRole('link', { name: 'Zobrazit všechny položky' })).toHaveAttribute('href', '/items?status=upcoming');
  });

  it('Show more requests only newly visible subject IDs and locale changes reuse labels', async () => {
    const setterRef: LocaleSetterRef = { current: null };
    const rows = Array.from({ length: 26 }, (_, index) => item({ id: `walk-${index}`, subjectId: `s-${index}`, title: `Walk ${index}`, workflowState: 'open', attention: 'needs_attention' }));
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, rows), [subjectList]: (request) => json(200, { items: request.query.getAll('id').map((id) => ({ ...subject, id, name: `Name ${id}` })), nextCursor: null }) });
    appWithLocale(setterRef);
    await screen.findByText('Name s-0');
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Show more (1 remaining)' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Show more (1 remaining)' }));
    await screen.findByText('Name s-25');
    const calls = requestsOf(fake.requests, 'GET', `${base}/subjects`);
    expect(calls).toHaveLength(4);
    expect(calls.slice(2).map((request) => request.query.getAll('id'))).toEqual([['s-9'], ['s-9']]);
    await act(async () => { setterRef.current?.('cs'); });
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Přehled' })).toBeVisible());
    expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(4);
  });

  it('requests each shared row subject in both partitions and displays archived names', async () => {
    const archivedSubject = { ...subject, id: 'archived-id', archived: true, name: 'Archived name' };
    const same = [item({ id: 'same-needs', title: 'Needs row', subjectId: 'archived-id', workflowState: 'open' }), item({ id: 'same-progress', title: 'Progress row', subjectId: 'archived-id', workflowState: 'in_progress' })];
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, same), [subjectList]: (request) => request.query.get('archived') === 'true' ? json(200, { items: [archivedSubject], nextCursor: null }) : json(200, { items: [], nextCursor: null }) });
    app();
    await screen.findByText('Needs row');
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(2));
    const rowsWithName = await screen.findAllByText('Archived name');
    expect(rowsWithName).toHaveLength(2);
    const calls = requestsOf(fake.requests, 'GET', `${base}/subjects`);
    expect(calls).toHaveLength(2);
    expect(calls.map((request) => request.query.get('archived')).sort()).toEqual(['false', 'true']);
    expect(calls.every((request) => request.query.getAll('id').join() === 'archived-id')).toBe(true);
  });

  it('groups by server states and formats date-only values without timezone shifting', async () => {
    // Node honours TZ changes at runtime; a negative offset would turn a naive Date('2026-11-01') into Oct 31.
    vi.stubEnv('TZ', 'America/Los_Angeles');
    expect(new Date('2026-11-01').getDate()).toBe(31);
    const entries = [
      item({ id: 'a', title: 'Need now' }),
      item({ id: 'b', title: 'Started', attention: 'needs_attention', workflowState: 'in_progress' }),
      item({ id: 'c', title: 'Waiting item', workflowState: 'waiting' }),
      item({ id: 'd', title: 'Future item', attention: 'upcoming', attentionOn: '2026-11-01' }),
      item({ id: 'e', title: 'Paused item', workflowState: 'paused' }),
    ];
    installFakeServer({ ...routes, ...itemRoutes(base, entries), [subjectList]: subjects });
    app();
    await screen.findByText('Need now');
    const headings = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    expect(headings).toEqual(['Needs attention 1 item', 'In progress 1 item', 'Waiting 1 item', 'Coming up 1 item', 'Paused 1 item']);
    // A future date beyond the six-day window is the bare date: the calendar icon already marks it as a date.
    expect(screen.getByText('Nov 1')).toBeVisible();
    const rows = screen.getByRole('main').querySelectorAll('li[data-item-id]');
    expect([...rows].map((row) => row.querySelector('[data-item-title]')?.textContent)).toEqual(['Need now', 'Started', 'Waiting item', 'Future item', 'Paused item']);
  });

  it.each([
    { name: 'attention and secondary', entries: () => [item({ id: 'mix-needs', title: 'Mix needs' }), item({ id: 'mix-progress', title: 'Mix progress', workflowState: 'in_progress' })], first: 'Mix needs' },
    { name: 'needs only', entries: () => [item({ id: 'needs-only', title: 'Needs only' })], first: 'Needs only' },
    { name: 'secondary only', entries: () => [item({ id: 'secondary-only', title: 'Secondary only', workflowState: 'in_progress' })], first: 'Secondary only' },
  ])('keeps $name Home in one reading column', async ({ entries, first }) => {
    installFakeServer({ ...routes, ...itemRoutes(base, entries()), [subjectList]: subjects });
    app();
    await screen.findByRole('link', { name: `Open item ${first}` });
    const main = screen.getByRole('main');
    const stack = main.querySelector('[data-home-layout="list"]');
    expect(stack).toBeInTheDocument();
    expect(stack!.closest('.max-w-3xl')).toBeNull();
    expect([...stack!.children].every((child) => child.tagName === 'SECTION')).toBe(true);
    // Rows are one reading line each, never a card grid.
    expect(stack!.querySelector('li[data-item-id]')).toHaveClass('flex');
  });

  it('shows calm row date and responsibility, and loads members once', async () => {
    const entries = [
      item({ id: 'needs-date', title: 'Needs date', attentionOn: '2025-12-03', lastCompletedOn: '2025-12-01', responsibleUserId: session().userId }),
      item({ id: 'progress-date', title: 'In progress date', workflowState: 'in_progress', attentionOn: '2026-03-04', responsibleUserId: 'u-2' }),
      item({ id: 'waiting-date', title: 'Waiting date', workflowState: 'waiting', attentionOn: '2026-03-05' }),
      item({ id: 'paused-date', title: 'Paused date', workflowState: 'paused', attentionOn: '2026-03-06' }),
      item({ id: 'upcoming-date', title: 'Upcoming date', attention: 'upcoming', attentionOn: '2026-02-03' }),
      item({ id: 'no-date', title: 'No attention date' }),
    ];
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, entries), [subjectList]: subjects, [memberList]: memberPage() });
    app();
    const needs = await screen.findByRole('link', { name: 'Open item Needs date' });
    const needsRow = needs.closest('li')!;
    await waitFor(() => expect(needsRow).toHaveTextContent('Assigned to you'));
    // The group heading already says "Needs attention", so the row names only the date, since when.
    expect(needsRow).toHaveTextContent('Since Dec 3');
    expect(needsRow).not.toHaveTextContent('Last done');
    expect(needsRow).toHaveTextContent('Assigned to you');
    const progressRow = screen.getByText('In progress date').closest('li')!;
    await waitFor(() => expect(progressRow).toHaveTextContent('Assigned to petr'));
    // Every other group names the same date form: the bare date, marked by the calendar icon, never "due".
    expect(progressRow).toHaveTextContent('Mar 4');
    expect(progressRow).not.toHaveTextContent('Attention date');
    expect(screen.getByText('Waiting date').closest('li')).toHaveTextContent('Mar 5');
    expect(screen.getByText('Paused date').closest('li')).toHaveTextContent('Mar 6');
    expect(screen.getByText('Upcoming date').closest('li')).toHaveTextContent('Feb 3');
    const noDateRow = screen.getByText('No attention date').closest('li')!;
    const needsGroup = screen.getByRole('heading', { level: 2, name: 'Needs attention 2 items' }).closest('section')!;
    expect(needsGroup).toBeVisible();
    expect(needsRow).toHaveTextContent('Anna');
    expect(noDateRow).not.toHaveTextContent('Due');
    expect(noDateRow).not.toHaveTextContent('Attention date');
    expect(noDateRow).not.toHaveTextContent('Since');
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/members`)).toHaveLength(1));
  });

  it.each([
    { locale: 'en', repeats: 'Repeats' },
    { locale: 'cs', repeats: 'Opakování' },
  ])('marks each repeating row with a glyph named "$repeats" and leaves the interval to the item detail ($locale)', async ({ locale, repeats }) => {
    if (locale === 'cs') localStorage.setItem('tendo.locale', 'cs');
    const entries = [
      item({ id: 'fixed', title: 'Fixed repeat', recurrence: { intervalValue: 1, intervalUnit: 'year', mode: 'fixed' } }),
      item({ id: 'fluid', title: 'Fluid repeat', workflowState: 'waiting', recurrence: { intervalValue: 3, intervalUnit: 'month', mode: 'after_completion' } }),
      item({ id: 'once', title: 'One-off', attention: 'upcoming' }),
    ];
    installFakeServer({ ...routes, ...itemRoutes(base, entries), [subjectList]: subjects, [memberList]: memberPage() });
    app();
    const fixedRow = (await screen.findByText('Fixed repeat')).closest('li')!;
    const fluidRow = screen.getByText('Fluid repeat').closest('li')!;
    expect(within(fixedRow).getByRole('img', { name: repeats })).toBeVisible();
    expect(within(fluidRow).getByRole('img', { name: repeats })).toBeVisible();
    expect(within(screen.getByText('One-off').closest('li')!).queryByRole('img', { name: repeats })).toBeNull();
    // Neither the interval nor the fixed-or-fluid sentence is on a row any more; the item detail states both.
    expect(fixedRow.textContent).not.toMatch(/1 year|1 rok|planned|plánovan|podle harmonogramu/);
    expect(fluidRow.textContent).not.toMatch(/3 months|3 měsíce|counted from|od dokončení/);
  });

  it('names the screen Home without repeating the household in the window title', async () => {
    installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage() });
    app();
    const heading = await screen.findByRole('heading', { level: 1, name: 'Home' });
    // The household name lives in the top bar selector, so the headline carries no decorative period.
    expect(heading.textContent).toBe('Home');
    // Every screen follows the same "<screen> — Tendo" title; the household selector carries the household.
    expect(document.title).toBe('Home — Tendo');
    expect(await screen.findByRole('button', { name: 'Add item' })).toBeVisible();
  });

  it('shows the paused group with its real count when paused items exist', async () => {
    installFakeServer({ ...routes, ...itemRoutes(base, [item({ id: 'active-pill', title: 'Active pill' }), item({ id: 'paused-pill', title: 'Paused pill', workflowState: 'paused' })]), [subjectList]: subjectPages, [memberList]: memberPage() });
    app();
    await screen.findByText('Paused pill');
    const main = screen.getByRole('main');
    expect(within(main).getByRole('heading', { level: 2, name: 'Paused 1 item' })).toBeVisible();
    expect(within(main).getByRole('heading', { level: 2, name: 'Needs attention 1 item' })).toBeVisible();
    expect(within(main).queryByRole('navigation', { name: 'Group overview' })).not.toBeInTheDocument();
  });

  it('derives row icons and metadata only from the real subject type and item fields', async () => {
    const roster: Subject[] = [
      { ...subject, id: 'p-person', name: 'Anna', type: 'person' },
      { ...subject, id: 'p-home', name: 'Home', type: 'home' },
      { ...subject, id: 'p-vehicle', name: 'Octavia', type: 'vehicle' },
      { ...subject, id: 'p-pet', name: 'Rex', type: 'pet' },
      { ...subject, id: 'p-custom', name: 'Shed', type: 'custom' },
    ];
    const entries = [
      item({ id: 'row-person', subjectId: 'p-person', title: 'Passport', attentionOn: '2026-03-02' }),
      item({ id: 'row-home', subjectId: 'p-home', title: 'Water filter', lastCompletedOn: '2026-01-02', recurrence: { intervalValue: 3, intervalUnit: 'month', mode: 'fixed' } }),
      item({ id: 'row-vehicle', subjectId: 'p-vehicle', title: 'Car service', workflowState: 'waiting', attentionOn: '2026-03-04' }),
      item({ id: 'row-pet', subjectId: 'p-pet', title: 'Flea treatment', recurrence: { intervalValue: 1, intervalUnit: 'month', mode: 'after_completion' } }),
      item({ id: 'row-custom', subjectId: 'p-custom', title: 'Paint the shed', workflowState: 'in_progress' }),
    ];
    installFakeServer({ ...routes, ...itemRoutes(base, entries, { evaluatedOn: '2026-03-05' }), [subjectList]: (request) => json(200, { items: request.query.get('archived') === 'true' ? [] : roster, nextCursor: null }), [memberList]: memberPage() });
    app();
    await screen.findByText('Passport');
    // Rows render before the subject list answers and show the neutral icon until then; read icons only once every
    // row names its subject, so a slow subject read cannot be mistaken for a wrong type.
    for (const [title, name] of [['Passport', 'Anna'], ['Water filter', 'Home'], ['Car service', 'Octavia'], ['Flea treatment', 'Rex'], ['Paint the shed', 'Shed']]) {
      await waitFor(() => expect(screen.getByText(title).closest('li')).toHaveTextContent(name));
    }
    const icon = async (title: string) => (await screen.findByText(title)).closest('li')!.querySelector('[data-subject-icon]')?.getAttribute('data-subject-icon');
    expect(await icon('Passport')).toBe('person');
    expect(await icon('Water filter')).toBe('home');
    expect(await icon('Car service')).toBe('vehicle');
    expect(await icon('Flea treatment')).toBe('pet');
    expect(await icon('Paint the shed')).toBe('custom');
    const passport = (await screen.findByText('Passport')).closest('li')!;
    // The attention date is three days before the business day, so it is a relative phrase, not a calendar date.
    expect(passport).toHaveTextContent('3 days ago');
    expect(passport).toHaveTextContent('Anna');
    expect(within(passport).getByRole('button', { name: 'Done: Passport' })).toBeVisible();
    const filter = (await screen.findByText('Water filter')).closest('li')!;
    expect(filter).not.toHaveTextContent('Last done');
    expect(filter).not.toHaveTextContent('3 months');
    expect(within(filter).getByRole('img', { name: 'Repeats' })).toBeVisible();
    const service = (await screen.findByText('Car service')).closest('li')!;
    expect(service).toHaveTextContent('Yesterday');
    const flea = (await screen.findByText('Flea treatment')).closest('li')!;
    expect(within(flea).getByRole('img', { name: 'Repeats' })).toBeVisible();
    expect(flea).not.toHaveTextContent('counted from');
    expect(flea).not.toHaveTextContent('Assigned to');
  });

  it('keeps the date, responsibility and repeat glyph as separate facts, and leaves last done to the item detail', async () => {
    const extra = { attentionOn: '2026-01-02', lastCompletedOn: '2025-12-02', recurrence: { intervalValue: 1, intervalUnit: 'month' as const, mode: 'fixed' as const }, responsibleUserId: 'u-2' };
    const entries = [
      item({ id: 'facts-needs', title: 'Facts needs', ...extra }),
      item({ id: 'facts-progress', title: 'Facts progress', workflowState: 'in_progress', ...extra }),
      item({ id: 'facts-waiting', title: 'Facts waiting', workflowState: 'waiting', ...extra }),
      item({ id: 'facts-paused', title: 'Facts paused', workflowState: 'paused', ...extra }),
      item({ id: 'facts-upcoming', title: 'Facts upcoming', attention: 'upcoming', ...extra, attentionOn: '2026-03-02' }),
    ];
    installFakeServer({ ...routes, ...itemRoutes(base, entries), [subjectList]: subjectPages, [memberList]: memberPage() });
    app();
    await screen.findByText('Facts needs');
    await waitFor(() => expect(screen.getByText('Facts needs').closest('li')).toHaveTextContent('Assigned to petr'));
    for (const title of ['Facts needs', 'Facts progress', 'Facts waiting', 'Facts paused', 'Facts upcoming']) {
      const row = screen.getByText(title).closest('li')!;
      expect(row).not.toHaveTextContent('Last done');
      expect(row).not.toHaveTextContent('stays on the planned dates');
      expect(within(row).getByRole('img', { name: 'Repeats' })).toBeVisible();
      expect(row).toHaveTextContent('Assigned to petr');
      // Only an open needs-attention row reads "Since" for a date more than six days back. The other groups keep the
      // bare date, so a paused or waiting row never claims it has been paused or waiting since that day.
      if (title === 'Facts needs') expect(row).toHaveTextContent('Since Jan 2');
      else expect(row).not.toHaveTextContent('Since');
      expect(row).toHaveTextContent(title === 'Facts upcoming' ? 'Mar 2' : 'Jan 2');
    }
  });

  it('renders each row fact once and names the date without repeating the group state', async () => {
    const extra = { attentionOn: '2026-01-02', lastCompletedOn: '2025-12-02', recurrence: { intervalValue: 1, intervalUnit: 'month' as const, mode: 'fixed' as const }, responsibleUserId: 'u-2' };
    const entries = [
      item({ id: 'once-needs', title: 'Once needs', ...extra }),
      item({ id: 'once-progress', title: 'Once progress', workflowState: 'in_progress', ...extra }),
    ];
    installFakeServer({ ...routes, ...itemRoutes(base, entries), [subjectList]: subjectPages, [memberList]: memberPage() });
    app();
    await screen.findByText('Once needs');
    const needs = screen.getByText('Once needs').closest('li')!;
    await waitFor(() => expect(needs).toHaveTextContent('Assigned to petr'));
    // One element per fact, and one wording per fact: nothing is rendered twice for a second width.
    expect([...needs.querySelectorAll('[data-item-fact]')].map((fact) => fact.getAttribute('data-item-fact')))
      .toEqual(['attention']);
    // The row stays lean: its DOM is the Done control, the title link, one metadata line of three units, the repeat
    // glyph and the icons. Measured at 31 elements for this fixture; the bound allows one element of slack.
    expect(needs.querySelectorAll('*').length).toBeLessThanOrEqual(32);
    // The line has one unit per fact: date (with the repeat glyph inside it), subject and responsibility.
    expect(needs.querySelectorAll('[data-item-meta-unit]')).toHaveLength(3);
    expect(needs.querySelector('[data-item-repeat]')!.closest('[data-item-meta-unit]')).toBe(needs.querySelector('[data-item-fact="attention"]')!.closest('[data-item-meta-unit]'));
    expect(needs.querySelector('[data-item-fact="attention"]')!.textContent).toBe('Since\u00a0Jan\u00a02');
    // The group heading says "Needs attention"; the row must not say it again.
    expect(needs).not.toHaveTextContent('Needs attention since');
    const progress = screen.getByText('Once progress').closest('li')!;
    await waitFor(() => expect(progress).toHaveTextContent('Assigned to petr'));
    const text = progress.textContent!.replaceAll('\u00a0', ' ');
    expect(text.indexOf('Since Jan 2')).toBeLessThan(text.indexOf('Anna'));
    expect(text.indexOf('Anna')).toBeLessThan(text.indexOf('Assigned to petr'));
    expect(text).not.toContain('Last done');
    // One Done control, and no fact is copied into the row a second time.
    expect(within(needs).getAllByRole('button', { name: 'Done: Once needs' })).toHaveLength(1);
    expect(needs.textContent!.match(/Since\u00a0Jan\u00a02/g)).toHaveLength(1);
    expect(needs.textContent!.match(/Anna/g)).toHaveLength(1);
  });

  it('keeps each fact as its own unit on the metadata line, so a wrap never splits one', async () => {
    const entry = item({ id: 'space-needs', title: 'Space needs', attentionOn: '2026-01-02', lastCompletedOn: '2025-12-02', responsibleUserId: 'u-2' });
    installFakeServer({ ...routes, ...itemRoutes(base, [entry]), [subjectList]: subjectPages, [memberList]: memberPage() });
    app();
    const row = (await screen.findByText('Space needs')).closest('li')!;
    await waitFor(() => expect(row).toHaveTextContent('Assigned to petr'));
    // The text a user copies or a screen reader reads: real word boundaries between the facts, in reading order.
    // The dots are decorative separators, so the boundary that matters is the space between one fact and the next.
    const meta = row.querySelector('[data-item-meta]')!;
    const text = meta.textContent!.replaceAll('\u00a0', ' ').replaceAll('·', '');
    expect(text.replace(/\s+/g, ' ').trim()).toBe('Since Jan 2 Anna Assigned to petr');
    expect(text).not.toMatch(/\S(Since|Anna|Looked)/);
    // The line stays flex for wrapping, so the space lives inside each unit after its content, where flex keeps it.
    expect(meta.className).toContain('flex');
    expect([...meta.querySelectorAll('[data-item-meta-unit]')].every((unit) => unit.textContent!.endsWith(' '))).toBe(true);
    expect(row).not.toHaveTextContent('Last done');
  });

  it('retries only failed label IDs while retaining names from the successful partition', async () => {
    let failArchived = true;
    const two = [item({ id: 'label-one', subjectId: 's-1' }), item({ id: 'label-two', subjectId: 's-2', workflowState: 'in_progress' })];
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, two), [subjectList]: (request) => {
      if (request.query.get('archived') === 'false') return json(200, { items: [{ ...subject, id: 's-1', name: 'Known one' }], nextCursor: null });
      return failArchived ? json(503) : json(200, { items: [{ ...subject, id: 's-2', name: 'Known two' }], nextCursor: null });
    } });
    app();
    await screen.findByText('Known one');
    expect(await screen.findByText('Couldn’t load some names.')).toBeVisible();
    expect(screen.getByText('Person or thing')).toBeVisible();
    expect(screen.queryByText('s-1')).not.toBeInTheDocument();
    const before = requestsOf(fake.requests, 'GET', `${base}/subjects`).length;
    failArchived = false;
    await userEvent.click(screen.getByRole('button', { name: 'Load names again' }));
    await screen.findByText('Known two');
    expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(before + 2);
    expect(requestsOf(fake.requests, 'GET', `${base}/subjects`).slice(before).every((request) => request.query.getAll('id').join() === 's-2')).toBe(true);
  });

  it('queues IDs discovered by Show more while the current label batch is pending, without losing or duplicating IDs', async () => {
    let resolveActive!: (response: Response) => void;
    let resolveArchived!: (response: Response) => void;
    const activePending = new Promise<Response>((resolve) => { resolveActive = resolve; });
    const archivedPending = new Promise<Response>((resolve) => { resolveArchived = resolve; });
    const rows = Array.from({ length: 26 }, (_, index) => item({ id: `queued-${String(index).padStart(2, '0')}`, subjectId: `s-${index}`, title: `Queued ${index}`, workflowState: 'open', attention: 'needs_attention' }));
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, rows), [subjectList]: (request) => {
      const ids = request.query.getAll('id');
      if (request.query.get('archived') === 'true') return ids.includes('s-25') ? json(200, { items: [], nextCursor: null }) : archivedPending;
      if (ids.length === 1 && ids.includes('s-25')) return json(200, { items: ids.map((id) => ({ ...subject, id, name: `Resolved ${id}` })), nextCursor: null });
      return activePending;
    } });
    app();
    await screen.findByText('Queued 0');
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(2));
    const showMore = screen.getByRole('button', { name: /Show more/ });
    await userEvent.click(showMore);
    await screen.findByText('Queued 25');
    await act(async () => {
      resolveActive(json(200, { items: rows.slice(0, 25).map((entry) => ({ ...subject, id: entry.subjectId, name: `Resolved ${entry.subjectId}` })), nextCursor: null }));
      resolveArchived(json(200, { items: [], nextCursor: null }));
    });
    await screen.findByText('Resolved s-0');
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(4));
    const secondBatchCall = requestsOf(fake.requests, 'GET', `${base}/subjects`)[2]!;
    expect(secondBatchCall.query.getAll('id')).toEqual(['s-25']);
    await screen.findByText('Resolved s-25');
    const calls = requestsOf(fake.requests, 'GET', `${base}/subjects`);
    const requestedSets = calls.map((request) => request.query.getAll('id'));
    expect(requestedSets.slice(0, 2).map((values) => values.length)).toEqual([25, 25]);
    expect(requestedSets.slice(2)).toEqual([['s-25'], ['s-25']]);
    expect(new Set(requestedSets.flat()).size).toBe(26);
  });

  it('keeps Load names again mounted while its batch runs, then focuses the outcome', async () => {
    let mode: 'fail' | 'defer' | 'ok' = 'fail';
    const releases: Array<() => void> = [];
    const respond = (request: RecordedRequest) => json(200, { items: request.query.get('archived') === 'true' ? [] : [{ ...subject, name: 'Retried name' }], nextCursor: null });
    installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [memberList]: memberPage(), [subjectList]: (request) => {
      if (mode === 'fail') return json(503);
      if (mode === 'ok') return respond(request);
      return new Promise<Response>((resolve) => { releases.push(() => resolve(mode === 'ok' ? respond(request) : json(503))); });
    } });
    app();
    await screen.findByText('Renew passport');
    const main = screen.getByRole('main');
    expect(await within(main).findByText('Couldn’t load some names.')).toBeVisible();
    const retry = await within(main).findByRole('button', { name: 'Load names again' });
    expect(retry).toHaveTextContent(/^Load names again$/);
    mode = 'defer';
    await userEvent.click(retry);
    await waitFor(() => expect(releases).toHaveLength(2));
    expect(within(main).getByRole('button', { name: 'Load names again' })).toHaveAttribute('aria-disabled', 'true');
    expect(document.activeElement).toBe(within(main).getByRole('button', { name: 'Load names again' }));
    await act(async () => { releases.splice(0).forEach((release) => release()); });
    await waitFor(() => expect(within(main).getByRole('button', { name: 'Load names again' })).not.toHaveAttribute('aria-disabled', 'true'));
    expect(document.activeElement).toBe(within(main).getByRole('button', { name: 'Load names again' }));
    await userEvent.click(within(main).getByRole('button', { name: 'Load names again' }));
    await waitFor(() => expect(releases).toHaveLength(2));
    mode = 'ok';
    await act(async () => { releases.splice(0).forEach((release) => release()); });
    await within(main).findByText('Retried name');
    expect(within(main).queryByRole('button', { name: 'Load names again' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(within(main).getByRole('heading', { name: /Needs attention/ }));
  });

  it('keeps catalogue-retry focus when label and catalogue retries settle in the same commit', async () => {
    let mode: 'fail' | 'defer' = 'fail';
    const releases: Array<() => void> = [];
    installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [memberList]: memberPage(), [subjectList]: (request) => {
      if (mode === 'fail') return json(503);
      const labelLookup = request.query.getAll('id').length > 0;
      const items = labelLookup && request.query.get('archived') !== 'true' ? [{ ...subject, name: 'Retried name' }] : [];
      return new Promise<Response>((resolve) => { releases.push(() => resolve(json(200, { items, nextCursor: null }))); });
    } });
    app();
    await screen.findByText('Renew passport');
    const main = screen.getByRole('main');
    const labelRetry = await within(main).findByRole('button', { name: 'Load names again' });
    await userEvent.click(screen.getByRole('button', { name: 'Add item' }));
    const catalogueError = await screen.findByText('People and things could not be loaded. Try again.');
    const catalogueRetry = within(catalogueError.parentElement!).getByRole('button', { name: 'Try again' });
    mode = 'defer';
    await userEvent.click(labelRetry);
    await waitFor(() => expect(releases).toHaveLength(2));
    await userEvent.click(catalogueRetry);
    await waitFor(() => expect(releases).toHaveLength(3));
    // The disabled catalogue retry drops focus to body, which both retry outcomes treat as unclaimed.
    expect(document.activeElement).toBe(document.body);
    await act(async () => { releases.splice(0).forEach((release) => release()); });
    await within(main).findByText('Retried name');
    const empty = await screen.findByText('Add a person or thing before adding an item.');
    // The catalogue outcome focuses first; the label outcome then sees focus was claimed and keeps it.
    await waitFor(() => expect(document.activeElement).toBe(within(empty.parentElement!).getByRole('button', { name: 'People and things' })));
    expect(within(main).queryByRole('button', { name: 'Load names again' })).not.toBeInTheDocument();
  });

  it('keeps names from later successful batches while earlier failed IDs stay retryable', async () => {
    const firstIDs = Array.from({ length: 100 }, (_, index) => `fail-${String(index).padStart(2, '0')}`);
    const allIDs = [...firstIDs, 'succeed-later'];
    let failFirst = true;
    const placement = (index: number): Partial<Item> => index === 100 ? { workflowState: 'open', attentionOn: '2026-12-01', attention: 'upcoming' } : { workflowState: (['open', 'in_progress', 'waiting', 'paused'] as const)[Math.floor(index / 25)], attention: 'needs_attention' };
    const rows = allIDs.map((id, index) => item({ id: `batch-${String(index).padStart(3, '0')}`, subjectId: id, title: `Batch label ${index}`, ...placement(index) }));
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, rows), [subjectList]: (request) => {
      const values = request.query.getAll('id');
      if (values.includes('fail-00')) return failFirst ? json(503) : json(200, { items: [], nextCursor: null });
      if (request.query.get('archived') === 'false') return json(200, { items: values.map((id) => ({ ...subject, id, name: `Found ${id}` })), nextCursor: null });
      return json(200, { items: [], nextCursor: null });
    } });
    app();
    const laterRow = (await screen.findByText('Batch label 100')).closest('li')!;
    await waitFor(() => expect(laterRow).toHaveTextContent('Found succeed-later'));
    const firstPass = requestsOf(fake.requests, 'GET', `${base}/subjects`);
    expect(firstPass).toHaveLength(4);
    expect(firstPass.map((request) => request.query.getAll('id').length).sort((a, b) => a - b)).toEqual([1, 1, 100, 100]);
    expect(await screen.findByText('Couldn’t load some names.')).toBeVisible();
    expect(screen.getByText('Batch label 0').closest('li')).toHaveTextContent('Person or thing');
    failFirst = false;
    await userEvent.click(screen.getByRole('button', { name: 'Load names again' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(6));
    const retryCalls = requestsOf(fake.requests, 'GET', `${base}/subjects`).slice(4);
    expect(retryCalls.every((request) => request.query.getAll('id').join() === firstIDs.join())).toBe(true);
    expect(laterRow).toHaveTextContent('Found succeed-later');
  });

  it('does not re-request a conclusively missing label when Show more adds rows', async () => {
    const rows = Array.from({ length: 26 }, (_, index) => item({ id: `miss-${String(index).padStart(2, '0')}`, subjectId: index === 0 ? 'gone' : `s-${index}`, title: `Missing case ${index}` }));
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, rows), [subjectList]: (request) => {
      const ids = request.query.getAll('id').filter((id) => id !== 'gone');
      return json(200, { items: request.query.get('archived') === 'true' ? [] : ids.map((id) => ({ ...subject, id, name: `Named ${id}` })), nextCursor: null });
    } });
    app();
    const first = (await screen.findByText('Missing case 0')).closest('li')!;
    // Wait for the conclusive outcome (the retry appears only after both lookups answered), not the pre-lookup text.
    await within(screen.getByRole('main')).findByRole('button', { name: 'Load names again' });
    expect(first).toHaveTextContent('Person or thing');
    expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(2);
    await userEvent.click(within(screen.getByRole('main')).getByRole('button', { name: 'Show more (1 remaining)' }));
    await screen.findByText('Named s-25');
    const calls = requestsOf(fake.requests, 'GET', `${base}/subjects`);
    expect(calls).toHaveLength(4);
    expect(calls.slice(2).map((request) => request.query.getAll('id'))).toEqual([['s-25'], ['s-25']]);
  });

  it('shows unknown for conclusive missing labels and retries the missing ID once without looping', async () => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item({ subjectId: 'does-not-exist' })]), [subjectList]: json(200, { items: [], nextCursor: null }) });
    app();
    const row = await screen.findByText('Renew passport');
    const containingRow = row.closest('li')!;
    // "Person or thing" appears only once the lookup concluded the ID is missing; the retry appears at the same
    // point, after both lookups have answered.
    const retry = await screen.findByRole('button', { name: 'Load names again' });
    expect(containingRow).toHaveTextContent('Person or thing');
    expect(containingRow).not.toHaveTextContent('does-not-exist');
    const initialCalls = requestsOf(fake.requests, 'GET', `${base}/subjects`).length;
    expect(initialCalls).toBe(2);
    await userEvent.click(retry);
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(4));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(4);
    expect(containingRow).toHaveTextContent('Person or thing');
  });

  it('keeps home rows visible without assignee names when member loading fails', async () => {
    installFakeServer({ ...routes, ...itemRoutes(base, [item({ responsibleUserId: 'u-2' })]), [subjectList]: subjects, [memberList]: json(503) });
    app();
    const title = await screen.findByText('Renew passport');
    const row = title.closest('li')!;
    await waitFor(() => expect(row).not.toHaveTextContent('Unknown member'));
    expect(row).not.toHaveTextContent('petr');
    expect(row).toBeVisible();
  });

  it('signs out when the home members request is unauthorized', async () => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: subjects, [memberList]: json(401), 'GET /api/v1/auth/setup': json(200, { required: false }) });
    app();
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeVisible();
    expect(requestsOf(fake.requests, 'GET', `${base}/members`)).toHaveLength(1);
  });

  it('ignores a stale home members 401 after navigating to People and things', async () => {
    let release!: (response: Response) => void;
    const deferred = new Promise<Response>((resolve) => { release = resolve; });
    let memberCalls = 0;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjects, [memberList]: () => ++memberCalls === 1 ? deferred : memberPage(), 'GET /api/v1/auth/setup': json(200, { required: false }) });
    app();
    await screen.findByRole('heading', { name: 'Home' });
    await userEvent.click(screen.getByRole('link', { name: 'People and things' }));
    await screen.findByRole('heading', { name: 'People and things' });
    await act(async () => { release(json(401)); });
    expect(screen.queryByRole('heading', { name: 'Welcome back' })).not.toBeInTheDocument();
    expect(requestsOf(fake.requests, 'GET', `${base}/members`)).toHaveLength(2);
  });

  it('ignores an obsolete successful home members response from a StrictMode generation', async () => {
    let releaseFirst!: (response: Response) => void;
    const first = new Promise<Response>((resolve) => { releaseFirst = resolve; });
    let calls = 0;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item({ responsibleUserId: 'u-2' })]), [subjectList]: subjects, [memberList]: () => ++calls === 1 ? first : memberPage() });
    render(<StrictMode><I18nProvider><App /></I18nProvider></StrictMode>);
    const title = await screen.findByText('Renew passport');
    const row = title.closest('li')!;
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/members`)).toHaveLength(2));
    await waitFor(() => expect(row).toHaveTextContent('petr'));
    await act(async () => { releaseFirst(json(200, { items: [{ userId: 'u-2', login: 'obsolete', role: 'member' }], nextCursor: null })); });
    expect(row).toHaveTextContent('petr');
    expect(row).not.toHaveTextContent('obsolete');
  });

  it('resolves home assignees from a later members page', async () => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item({ responsibleUserId: 'u-2' })]), [subjectList]: subjects, [memberList]: (request: RecordedRequest) => request.query.get('cursor') === 'later' ? json(200, { items: [secondMember], nextCursor: null }) : json(200, { items: [ownerMember], nextCursor: 'later' }) });
    app();
    const title = await screen.findByText('Renew passport');
    await waitFor(() => expect(title.closest('li')).toHaveTextContent('petr'));
    expect(requestsOf(fake.requests, 'GET', `${base}/members`).map((request) => request.query.get('cursor'))).toEqual([null, 'later']);
  });

  it('stops an endless home members cursor chain at 20 pages without unknown metadata', async () => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item({ responsibleUserId: 'u-2' })]), [subjectList]: subjects, [memberList]: (request: RecordedRequest) => json(200, { items: [], nextCursor: `cursor-${request.query.get('cursor') ?? 'start'}` }) });
    app();
    const title = await screen.findByText('Renew passport');
    const row = title.closest('li')!;
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/members`)).toHaveLength(20));
    expect(row).not.toHaveTextContent('Unknown member');
    expect(row).not.toHaveTextContent('petr');
  });

  it('does not restart the home members walk after Done refresh or locale change', async () => {
    const setterRef: LocaleSetterRef = { current: null };
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: subjects, [memberList]: memberPage(), [`GET ${base}/items/i-1`]: json(200, item(), { ETag: '"7"' }), [`POST ${donePath}`]: json(201, { id: 'c-locale', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null }) });
    appWithLocale(setterRef);
    await screen.findByText('Renew passport');
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/members`)).toHaveLength(1));
    await userEvent.click(screen.getByRole('button', { name: /Done:/ }));
    await screen.findByText('“Renew passport” is done.');
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`)).toHaveLength(2));
    await act(async () => { setterRef.current?.('cs'); });
    expect(screen.getByRole('heading', { name: 'Přehled' })).toBeVisible();
    expect(requestsOf(fake.requests, 'GET', `${base}/members`)).toHaveLength(1);
  });

  it('gives each secondary Done button a title-inclusive accessible name', async () => {
    installFakeServer({ ...routes, ...itemRoutes(base, [item({ title: 'Renew passport' })]), [subjectList]: subjects });
    app();
    const title = await screen.findByText('Renew passport');
    const done = within(title.closest('li')!).getByRole('button', { name: /Done:/ });
    // The visible word is the same "Done" in every row, so the accessible name adds the title to tell rows apart.
    expect(done).toHaveAttribute('aria-label', 'Done: Renew passport');
    expect(done).toHaveTextContent('Done');
    // The row action is identified by its own attribute, not by borrowing the shared Button's variant styling.
    expect(done).toHaveAttribute('data-action', 'done');
    expect(done).not.toHaveAttribute('data-variant');
    expect(done).toHaveClass('w-14', 'min-h-11');
  });

  it('reuses the unresolved key when the server committed but the response was lost', async () => {
    let posts = 0;
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, [item()]),
      [subjectList]: subjects,
      [`GET ${base}/items/i-1`]: json(200, item(), { ETag: '"7"' }),
      [`POST ${donePath}`]: (request) => {
        posts++;
        if (posts === 1) { JSON.parse(request.body); throw new Error('response lost after commit'); }
        return json(201, { id: 'c-replayed', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null });
      },
    });
    app();
    const done = await screen.findByRole('button', { name: /Done:/ });
    await userEvent.click(done);
    const completionNotice = (await screen.findByText('Couldn’t complete the action. Try again.')).closest<HTMLElement>('[role="status"]')!;
    expect(within(completionNotice).getByRole('button', { name: 'Try again' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: /Done:/ }));
    await screen.findByText('“Renew passport” is done.');
    const sentPosts = requestsOf(fake.requests, 'POST', donePath);
    expect(sentPosts).toHaveLength(2);
    expect(sentPosts[1]!.headers.get('Idempotency-Key')).toBe(sentPosts[0]!.headers.get('Idempotency-Key'));
  });

  it('uses a new idempotency key after successful completion', async () => {
    let getCount = 0;
    let postCount = 0;
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, [item({ recurrence: { intervalValue: 1, intervalUnit: 'year', mode: 'fixed' } })]),
      [subjectList]: subjects,
      [`GET ${base}/items/i-1`]: () => json(200, item({ recurrence: { intervalValue: 1, intervalUnit: 'year', mode: 'fixed' } }), { ETag: `"${7 + getCount++}"` }),
      [`POST ${donePath}`]: () => json(201, { id: `c-${postCount++}`, itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: { intervalValue: 1, intervalUnit: 'year', mode: 'fixed' }, nextAttentionOn: '2027-01-01', createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null }),
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    await screen.findByRole('button', { name: 'Undo' });
    await userEvent.click(screen.getByRole('button', { name: /Done:/ }));
    await waitFor(() => expect(requestsOf(fake.requests, 'POST', donePath)).toHaveLength(2));
    const posts = requestsOf(fake.requests, 'POST', donePath);
    expect(posts[0]!.headers.get('Idempotency-Key')).not.toBe(posts[1]!.headers.get('Idempotency-Key'));
    expect(posts.map((request) => request.headers.get('If-Match'))).toEqual(['"7"', '"8"']);
  });

  it('does not restart Add catalogue loading during a POST; draft and 422 validation survive a catalogue failure', async () => {
    let resolvePost!: (response: Response) => void;
    const post = new Promise<Response>((resolve) => { resolvePost = resolve; });
    let subjectCalls = 0;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: () => ++subjectCalls === 1 ? json(200, { items: [subject], nextCursor: null }) : json(503), [memberList]: memberPage(), [`POST ${base}/items`]: () => post });
    app();
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Preserve my draft');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'POST', `${base}/items`)).toHaveLength(1));
    expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(1);
    await act(async () => resolvePost(json(422, { type: 'about:blank', title: 'Validation Failed', status: 422, field: 'title', code: 'invalid_length' })));
    expect(within(form).getByLabelText('What needs doing?')).toHaveValue('Preserve my draft');
    expect(within(form).getByRole('alert')).toHaveTextContent('1 to 200 characters');
    expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(1);
  });

  it('failed recovery replay keeps the frozen form and stored body visible', async () => {
    const key = 'b'.repeat(32);
    const body = { title: 'Retry frozen payload', subjectId: 'missing', recurrence: null };
    sessionStorage.setItem(`tendo.pendingItemCreate.v1:${session().userId}:${HOUSEHOLD_ID}`, JSON.stringify({ version: 1, key, body }));
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: json(503), [memberList]: memberPage(), [`GET ${base}/subjects/missing`]: json(503), [`POST ${base}/items`]: json(422, { type: 'about:blank', title: 'Validation Failed', status: 422, field: 'title', code: 'invalid_length' }) });
    app();
    const form = await screen.findByRole('form', { name: 'Add an item' });
    const title = within(form).getByLabelText('What needs doing?');
    expect(title).toHaveValue(body.title);
    await userEvent.click(within(form).getByRole('button', { name: 'Check again' }));
    const validation = await within(form).findByRole('alert');
    expect(validation).toHaveTextContent('1 to 200 characters');
    expect(await screen.findByRole('form', { name: 'Add an item' })).toBe(form);
    expect(within(form).getByLabelText('What needs doing?')).toHaveValue(body.title);
    expect(within(form).getByLabelText('What needs doing?')).toBeEnabled();
    expect(within(form).getByRole('button', { name: 'Add item' })).toBeEnabled();
    const post = requestsOf(fake.requests, 'POST', `${base}/items`)[0]!;
    expect(post.headers.get('Idempotency-Key')).toBe(key);
    expect(post.body).toBe(JSON.stringify(body));
  });

  it('keeps a completion key when the item GET fails during retry', async () => {
    let gets = 0;
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, [item()]),
      [subjectList]: subjects,
      [`GET ${base}/items/i-1`]: () => ++gets === 1 ? json(200, item(), { ETag: '"7"' }) : gets === 2 ? json(503) : json(200, item(), { ETag: '"8"' }),
      [`POST ${donePath}`]: (request) => request.headers.get('If-Match') === '"7"' ? json(503) : json(503),
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    const key = requestsOf(fake.requests, 'POST', donePath)[0]!.headers.get('Idempotency-Key');
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    const posts = requestsOf(fake.requests, 'POST', donePath);
    expect(posts).toHaveLength(2);
    expect(posts[0]!.headers.get('If-Match')).toBe('"7"');
    expect(posts[1]!.headers.get('If-Match')).toBe('"8"');
    expect(posts[1]!.headers.get('Idempotency-Key')).toBe(key);
    expect(sessionStorage.getItem(`tendo.pendingCompletion:${session().userId}:${HOUSEHOLD_ID}:i-1`)).toBe(key);
  });

  it('keeps the unresolved completion key when Home unmounts for People and things', async () => {
    let posts = 0;
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, [item()]),
      [subjectList]: json(200, { items: [], nextCursor: null }),
      [`GET ${base}/items/i-1`]: json(200, item(), { ETag: '"7"' }),
      [`POST ${donePath}`]: () => { if (++posts === 1) throw new Error('response lost'); return json(201, { id: 'c-nav', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null }); },
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    const key = requestsOf(fake.requests, 'POST', donePath)[0]!.headers.get('Idempotency-Key');
    await screen.findByText('Couldn’t complete the action. Try again.');
    await userEvent.click(screen.getByRole('link', { name: 'People and things' }));
    await screen.findByRole('heading', { name: 'People and things' });
    await userEvent.click(screen.getByRole('link', { name: /^Home$/ }));
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    expect(await screen.findByText('“Renew passport” is done.')).toBeVisible();
    const postsSent = requestsOf(fake.requests, 'POST', donePath);
    expect(postsSent).toHaveLength(2);
    expect(postsSent[0]!.headers.get('If-Match')).toBe('"7"');
    expect(postsSent[1]!.headers.get('If-Match')).toBe('"7"');
    expect(postsSent[1]!.headers.get('Idempotency-Key')).toBe(key);
  });

  it('retries a lost response from the server receipt using the exact stored receipt and advances once', async () => {
    const receipts = new Map<string, Record<string, unknown>>();
    let advanceCount = 0;
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, [item()]),
      [subjectList]: subjects,
      [`GET ${base}/items/i-1`]: () => json(200, item({ attention: advanceCount ? 'upcoming' : 'needs_attention', attentionOn: advanceCount ? '2027-01-01' : null }), { ETag: `"${1 + advanceCount}"` }),
      [`POST ${donePath}`]: (request) => {
        const key = request.headers.get('Idempotency-Key')!;
        const replay = receipts.get(key);
        if (replay) return json(201, replay);
        expect(request.body).toBe('{}');
        advanceCount++;
        const receipt = { id: `c-${advanceCount}`, itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: session().userId, cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null, requestKey: key };
        receipts.set(key, receipt);
        throw new Error('server committed; response lost');
      },
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findByText('“Renew passport” is done.');
    const posts = requestsOf(fake.requests, 'POST', donePath);
    expect(posts).toHaveLength(2);
    expect(posts[1]!.headers.get('Idempotency-Key')).toBe(posts[0]!.headers.get('Idempotency-Key'));
    expect(advanceCount).toBe(1);
    expect(receipts.get(posts[0]!.headers.get('Idempotency-Key')!)?.requestKey).toBe(posts[0]!.headers.get('Idempotency-Key'));
  });

  it('persists an unresolved attempt across a fresh App render', async () => {
    sessionStorage.clear();
    let posts = 0;
    const server = {
      ...routes,
      ...itemRoutes(base, [item()]),
      [subjectList]: json(200, { items: [], nextCursor: null }),
      [`GET ${base}/items/i-1`]: json(200, item(), { ETag: '"7"' }),
      [`POST ${donePath}`]: () => { if (++posts === 1) throw new Error('response lost'); return json(201, { id: 'c-reload', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null }); },
    };
    const first = installFakeServer(server);
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    const key = requestsOf(first.requests, 'POST', donePath)[0]!.headers.get('Idempotency-Key');
    cleanup();
    const reloaded = installFakeServer(server);
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    await screen.findByText('“Renew passport” is done.');
    expect(requestsOf(reloaded.requests, 'POST', donePath)[0]!.headers.get('Idempotency-Key')).toBe(key);
  });

  it('clears stale pending completions when bootstrap finds a signed-out session', async () => {
    const storedKey = `tendo.pendingCompletion:${session().userId}:${HOUSEHOLD_ID}:i-1`;
    sessionStorage.setItem(storedKey, 'stale-attempt');
    installFakeServer({ 'GET /api/v1/session': json(401), 'GET /api/v1/auth/setup': json(200, { required: false }) });

    app();

    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeVisible();
    expect(sessionStorage.getItem(storedKey)).toBeNull();
  });

  it('clears stored completion attempts on sign out', async () => {
    const key = 'a'.repeat(32);
    sessionStorage.setItem(`tendo.pendingCompletion:${session().userId}:${HOUSEHOLD_ID}:i-1`, key);
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: subjects, 'DELETE /api/v1/session': json(204), 'GET /api/v1/auth/setup': json(200, { required: false }) });
    app();
    await userEvent.click(await findSignOut());
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeVisible();
    expect(sessionStorage.getItem(`tendo.pendingCompletion:${session().userId}:${HOUSEHOLD_ID}:i-1`)).toBeNull();
    expect(requestsOf(fake.requests, 'DELETE', '/api/v1/session')).toHaveLength(1);
  });

  it('keeps Add item focused after an undone receipt is replayed', async () => {
    installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: subjects, [`GET ${base}/items/i-1`]: json(200, item(), { ETag: '"7"' }), [`POST ${donePath}`]: json(201, { id: 'c-undone', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: '2026-01-02T00:00:00Z', undoneByUserId: 'u-1' }) });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    expect(await screen.findByText('That was already undone. The list is up to date.')).toBeVisible();
    await waitFor(() => expect(screen.getByText('That was already undone. The list is up to date.').closest('[tabindex="-1"]')).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    expect(sessionStorage.getItem(`tendo.pendingCompletion:${session().userId}:${HOUSEHOLD_ID}:i-1`)).toBeNull();
  });

  it('keeps Add and Done available but form submit disabled while Done is pending', async () => {
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: subjects, [`GET ${base}/items/i-1`]: async () => { await waiting; return json(200, item(), { ETag: '"7"' }); }, [`POST ${donePath}`]: json(409, { type: 'about:blank', title: 'Conflict', status: 409, code: 'item_done' }), [`POST ${base}/items`]: json(201, item()) });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    const add = await screen.findByRole('button', { name: /^Add item$/ });
    await userEvent.click(add);
    const form = await screen.findByRole('form', { name: 'Add an item' });
    expect(within(form).getByLabelText('What needs doing?')).toBeEnabled();
    const submit = within(form).getByRole('button', { name: 'Add item' });
    expect(submit).toBeDisabled();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Another item');
    await userEvent.click(submit);
    expect(requestsOf(fake.requests, 'POST', `${base}/items`)).toHaveLength(0);
    expect(add).toBeEnabled();
    expect(screen.getByRole('button', { name: /Done:/ })).toBeDisabled();
    release();
    await waitFor(() => expect(within(screen.getByRole('main')).getByRole('button', { name: /^Add item$/ })).toBeEnabled());
  });

  it('focuses the restored group heading when undo restores an unloaded row', async () => {
    const restored = item({ id: 'z-restored', title: 'Restored repeating item', recurrence: { intervalValue: 1, intervalUnit: 'year', mode: 'fixed' } });
    const entries = [
      ...Array.from({ length: 25 }, (_, index) => item({ id: `needs-${String(index).padStart(2, '0')}`, title: `Needs ${index}` })),
      restored,
      item({ id: 'upcoming-other', title: 'Other upcoming item', attentionOn: '2027-01-01' }),
    ];
    const source = [...entries];
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, () => source),
      [subjectList]: subjects,
      [`GET ${base}/items/z-restored`]: () => json(200, source.find((entry) => entry.id === restored.id)!, { ETag: source[0] === restored ? '"7"' : '"8"' }),
      [`POST ${donePath.replace('/i-1', '/z-restored')}`]: () => {
        source[source.findIndex((entry) => entry.id === restored.id)] = { ...restored, attentionOn: '2027-01-01' };
        return json(201, { id: 'c-restored', itemId: restored.id, completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: restored.recurrence, nextAttentionOn: '2027-01-01', createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null });
      },
      [`PATCH ${base}/items/z-restored/completions/c-restored`]: () => {
        source[source.findIndex((entry) => entry.id === restored.id)] = restored;
        return json(200, { id: 'c-restored', itemId: restored.id, completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: restored.recurrence, nextAttentionOn: '2027-01-01', createdAt: '2026-01-01T00:00:00Z', undoneAt: '2026-01-02T00:00:00Z', undoneByUserId: 'u-1' });
      },
    });
    app();
    const needsHeading = await screen.findByRole('heading', { level: 2, name: /Needs attention/ });
    const needs = needsHeading.closest('section')!;
    await userEvent.click(within(needs).getByRole('button', { name: 'Show more (1 remaining)' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Done: Restored repeating item' }));
    await screen.findByRole('button', { name: 'Undo' });
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    const restoredHeading = screen.getByRole('heading', { level: 2, name: /Needs attention/ });
    const upcomingHeading = screen.getByRole('heading', { level: 2, name: /Coming up/ });
    await waitFor(() => expect(document.activeElement).toBe(restoredHeading));
    expect(upcomingHeading).not.toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Done: Restored repeating item' })).not.toBeInTheDocument();
    expect(requestsOf(fake.requests, 'PATCH', `${base}/items/z-restored/completions/c-restored`)).toHaveLength(1);
  });

  it('keeps the original group for undo focus when a retried completion replays after a refresh', async () => {
    const restored = item({ id: 'z-restored', title: 'Restored repeating item', recurrence: { intervalValue: 1, intervalUnit: 'year', mode: 'fixed' } });
    const source = [
      ...Array.from({ length: 25 }, (_, index) => item({ id: `needs-${String(index).padStart(2, '0')}`, title: `Needs ${index}` })),
      restored,
      item({ id: 'upcoming-other', title: 'Other upcoming item', attentionOn: '2027-01-01' }),
    ];
    const receipt = { id: 'c-restored', itemId: restored.id, completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: restored.recurrence, nextAttentionOn: '2027-01-01', createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null };
    let reads = 0;
    let committed = false;
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, () => source),
      [subjectList]: subjects,
      [`GET ${base}/items/z-restored`]: () => ++reads === 2 ? json(503) : json(200, source.find((entry) => entry.id === restored.id)!, { ETag: committed ? '"8"' : '"7"' }),
      [`POST ${donePath.replace('/i-1', '/z-restored')}`]: () => {
        if (!committed) {
          committed = true;
          source[source.findIndex((entry) => entry.id === restored.id)] = { ...restored, attentionOn: '2027-01-01' };
          throw new Error('server committed; response lost');
        }
        return json(201, receipt);
      },
      [`PATCH ${base}/items/z-restored/completions/c-restored`]: () => {
        source[source.findIndex((entry) => entry.id === restored.id)] = restored;
        return json(200, { ...receipt, undoneAt: '2026-01-02T00:00:00Z', undoneByUserId: 'u-1' });
      },
    });
    app();
    const needs = (await screen.findByRole('heading', { level: 2, name: /Needs attention/ })).closest('section')!;
    await userEvent.click(within(needs).getByRole('button', { name: 'Show more (1 remaining)' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Done: Restored repeating item' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    // The failed read refreshed Home: the committed item now renders in Coming up.
    const upcoming = (await screen.findByRole('heading', { level: 2, name: /Coming up/ })).closest('section')!;
    await waitFor(() => expect(within(upcoming).getByRole('button', { name: 'Done: Restored repeating item' })).toBeInTheDocument());
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    const restoredHeading = screen.getByRole('heading', { level: 2, name: /Needs attention/ });
    await waitFor(() => expect(document.activeElement).toBe(restoredHeading));
    expect(screen.getByRole('heading', { level: 2, name: /Coming up/ })).not.toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Done: Restored repeating item' })).not.toBeInTheDocument();
    expect(requestsOf(fake.requests, 'POST', `${base}/items/z-restored/completions`)).toHaveLength(2);
    expect(requestsOf(fake.requests, 'PATCH', `${base}/items/z-restored/completions/c-restored`)).toHaveLength(1);
  });

  it('restores the row and focuses its Done action after undo', async () => {
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, [item()]),
      [subjectList]: subjects,
      [`GET ${base}/items/i-1`]: () => {
        const mutations = requestsOf(fake.requests, 'POST', donePath).length + requestsOf(fake.requests, 'PATCH', `${donePath}/c-focus`).length;
        return json(200, item(), { ETag: mutations === 0 ? '"7"' : '"8"' });
      },
      [`POST ${donePath}`]: json(201, { id: 'c-focus', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null }),
      [`PATCH ${donePath}/c-focus`]: json(200, { id: 'c-focus', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: '2026-01-01T00:00:00Z', undoneByUserId: 'u-1' }),
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    const done = await screen.findByRole('button', { name: /Done:/ });
    await waitFor(() => expect(done).toHaveFocus());
    const gets = requestsOf(fake.requests, 'GET', `${base}/items/i-1`);
    const patch = requestsOf(fake.requests, 'PATCH', `${donePath}/c-focus`)[0]!;
    expect(gets).toHaveLength(2);
    expect(patch.headers.get('If-Match')).toBe('"8"');
  });

  it('focuses the restored Done action after undo even when the next frame precedes the busy re-render', async () => {
    // Production E2E saw a frame fire before React committed busy=false, so the still-disabled Done ignored focus().
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, [item()]),
      [subjectList]: subjects,
      [`GET ${base}/items/i-1`]: () => {
        const mutations = requestsOf(fake.requests, 'POST', donePath).length + requestsOf(fake.requests, 'PATCH', `${donePath}/c-frame`).length;
        return json(200, item(), { ETag: mutations === 0 ? '"7"' : '"8"' });
      },
      [`POST ${donePath}`]: json(201, { id: 'c-frame', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null }),
      [`PATCH ${donePath}/c-frame`]: json(200, { id: 'c-frame', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: '2026-01-01T00:00:00Z', undoneByUserId: 'u-1' }),
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    const undo = await screen.findByRole('button', { name: 'Undo' });
    const frame = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { callback(performance.now()); return 0; });
    try {
      await userEvent.click(undo);
      const done = await screen.findByRole('button', { name: /Done:/ });
      await waitFor(() => expect(done).toBeEnabled());
      await waitFor(() => expect(done).toHaveFocus());
    } finally { frame.mockRestore(); }
  });

  it('does not take focus back to the restored row when the user moved focus while undo was settling', async () => {
    let releasePatch: (() => void) | undefined;
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, [item()]),
      [subjectList]: subjects,
      [memberList]: memberPage(),
      [`GET ${base}/items/i-1`]: () => {
        const mutations = requestsOf(fake.requests, 'POST', donePath).length + requestsOf(fake.requests, 'PATCH', `${donePath}/c-moved`).length;
        return json(200, item(), { ETag: mutations === 0 ? '"7"' : '"8"' });
      },
      [`POST ${donePath}`]: json(201, { id: 'c-moved', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null }),
      [`PATCH ${donePath}/c-moved`]: () => new Promise<Response>((resolve) => { releasePatch = () => resolve(json(200, { id: 'c-moved', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: '2026-01-01T00:00:00Z', undoneByUserId: 'u-1' })); }),
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(releasePatch).toBeDefined());
    const add = screen.getByRole('button', { name: 'Add item' });
    add.focus();
    const summariesBefore = requestsOf(fake.requests, 'GET', `${base}/items/summary`).length;
    await act(async () => releasePatch!());
    // Undo's own refresh must have run and busy must have cleared (focus restore runs then) before focus is judged.
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`).length).toBeGreaterThan(summariesBefore));
    await waitFor(() => expect(screen.getByRole('button', { name: /Done:/ })).toBeEnabled());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(add).toHaveFocus();
  });

  it('keeps the same Add button focused when Undo repopulates empty Home', async () => {
    let completed = false;
    let releaseUndo: (() => void) | undefined;
    const receipt = { id: 'c-empty-undo', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null };
    installFakeServer({
      ...routes,
      ...itemRoutes(base, () => completed ? [] : [item()]),
      [subjectList]: subjects,
      [`GET ${base}/items/i-1`]: () => json(200, item(), { ETag: completed ? '"8"' : '"7"' }),
      [`POST ${donePath}`]: () => { completed = true; return json(201, receipt); },
      [`PATCH ${donePath}/c-empty-undo`]: () => new Promise<Response>((resolve) => {
        releaseUndo = () => { completed = false; resolve(json(200, { ...receipt, undoneAt: '2026-01-02T00:00:00Z', undoneByUserId: 'u-1' })); };
      }),
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    await screen.findByText('Nothing needs attention right now.');
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(releaseUndo).toBeDefined());
    const add = screen.getByRole('button', { name: 'Add item' });
    add.focus();
    await act(async () => releaseUndo!());
    await screen.findByRole('link', { name: 'Open item Renew passport' });
    // Focus restore runs once busy clears; judge focus only after the restored Done is enabled.
    await waitFor(() => expect(screen.getByRole('button', { name: /Done:/ })).toBeEnabled());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(screen.getByRole('button', { name: /^Add item$/ })).toBe(add);
    expect(add).toHaveFocus();
  });

  it('keeps Add focused when completing the last item makes Home empty', async () => {
    let done = false;
    let releaseCompletion: (() => void) | undefined;
    const receipt = { id: 'c-empty-done', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null };
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, () => done ? [] : [item()]),
      [subjectList]: subjects,
      [`GET ${base}/items/i-1`]: json(200, item(), { ETag: '"7"' }),
      [`POST ${donePath}`]: () => new Promise<Response>((resolve) => {
        releaseCompletion = () => { done = true; resolve(json(201, receipt)); };
      }),
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    await waitFor(() => expect(releaseCompletion).toBeDefined());
    const add = screen.getByRole('button', { name: /^Add item$/ });
    add.focus();
    const summariesBefore = requestsOf(fake.requests, 'GET', `${base}/items/summary`).length;
    await act(async () => releaseCompletion!());
    await screen.findByText('Nothing needs attention right now.');
    await screen.findByRole('button', { name: 'Undo' });
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`).length).toBeGreaterThan(summariesBefore));
    expect(screen.getByRole('button', { name: /^Add item$/ })).toBe(add);
    expect(add).toHaveFocus();
  });

  it('does not move focus to a late completion notice when the user moved focus while Done was settling', async () => {
    let releasePost: (() => void) | undefined;
    installFakeServer({
      ...routes,
      ...itemRoutes(base, [item()]),
      [subjectList]: subjects,
      [memberList]: memberPage(),
      [`GET ${base}/items/i-1`]: json(200, item(), { ETag: '"7"' }),
      [`POST ${donePath}`]: () => new Promise<Response>((resolve) => { releasePost = () => resolve(json(201, { id: 'c-late', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null })); }),
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    await waitFor(() => expect(releasePost).toBeDefined());
    const add = screen.getByRole('button', { name: 'Add item' });
    add.focus();
    await act(async () => releasePost!());
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeVisible();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(add).toHaveFocus();
  });

  it.each(['complete', 'undo'] as const)('holds All items reads while a Home %s is still reading its fresh ETag', async (action) => {
    let done = false;
    let holdItemRead = action === 'complete';
    let releaseRead: (() => void) | undefined;
    const completion = (undoneAt: string | null) => json(undoneAt ? 200 : 201, { id: 'c-hold', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt, undoneByUserId: undoneAt ? 'u-1' : null });
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, () => [item({ done })]),
      [subjectList]: subjects,
      [memberList]: memberPage(),
      [`GET ${base}/items/i-1`]: () => holdItemRead
        ? new Promise<Response>((resolve) => { releaseRead = () => resolve(json(200, item({ done }), { ETag: '"1"' })); })
        : json(200, item({ done }), { ETag: '"1"' }),
      [`POST ${donePath}`]: () => { done = true; return completion(null); },
      [`PATCH ${donePath}/c-hold`]: () => { done = false; return completion('2026-01-01T00:00:00Z'); },
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    if (action === 'undo') {
      await screen.findByRole('button', { name: 'Undo' });
      holdItemRead = true;
      await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    }
    await waitFor(() => expect(releaseRead).toBeDefined());
    const before = fake.requests.length;
    await userEvent.click(screen.getByRole('link', { name: 'All items' }));
    await screen.findByRole('heading', { name: 'All items' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fake.requests.slice(before).filter((request) => request.path === `${base}/items` || request.path === `${base}/items/summary`)).toHaveLength(0);

    await act(async () => releaseRead!());
    await waitFor(() => expect(fake.requests.slice(before).some((request) => request.path === `${base}/items/summary`)).toBe(true));
    const firstRead = fake.requests.slice(before).findIndex((request) => request.path === `${base}/items/summary`);
    const write = fake.requests.slice(before).findIndex((request) => action === 'complete' ? request.method === 'POST' : request.method === 'PATCH');
    expect(write).toBeGreaterThanOrEqual(0);
    expect(write).toBeLessThan(firstRead);
    expect(done).toBe(action === 'complete');
    if (action === 'complete') expect(await screen.findByRole('heading', { name: 'No items match.' })).toBeInTheDocument();
    else expect(await screen.findByRole('link', { name: 'Renew passport' })).toBeInTheDocument();
  });

  it('completes with fresh ETag and one idempotency key; retry reuses the key after network failure', async () => {
    let postCalls = 0;
    let itemReads = 0;
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, [item({ recurrence: { intervalValue: 1, intervalUnit: 'year', mode: 'fixed' } })]),
      [subjectList]: subjects,
      [`GET ${base}/items/i-1`]: () => json(200, item({ recurrence: { intervalValue: 1, intervalUnit: 'year', mode: 'fixed' } }), { ETag: `"${7 + itemReads++}"` }),
      [`POST ${donePath}`]: () => ++postCalls === 1 ? Promise.reject(new Error('network')) : json(201, { id: 'c-1', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: { intervalValue: 1, intervalUnit: 'year', mode: 'fixed' }, nextAttentionOn: '2027-01-01', createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null }),
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    expect(await screen.findByText('Couldn’t complete the action. Try again.')).toBeVisible();
    expect(requestsOf(fake.requests, 'POST', donePath)[0]!.headers.get('If-Match')).toBe('"7"');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Next time: Jan 1, 2027/)).toBeVisible();
    const posts = requestsOf(fake.requests, 'POST', donePath);
    expect(posts).toHaveLength(2);
    expect(JSON.parse(posts[0]!.body)).toEqual({});
    expect(posts[0]!.headers.get('If-Match')).toBe('"7"');
    expect(posts[1]!.headers.get('If-Match')).toBe('"8"');
    const key = posts[0]!.headers.get('Idempotency-Key')!;
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(posts[1]!.headers.get('Idempotency-Key')).toBe(key);
    const itemGets = requestsOf(fake.requests, 'GET', `${base}/items/i-1`);
    expect(itemGets).toHaveLength(2);
    expect(itemReads).toBe(2);
    expect(posts.map((request) => request.headers.get('If-Match'))).toEqual(['"7"', '"8"']);
    expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`).length).toBeGreaterThanOrEqual(2);
  });

  it('undoes latest completion with fresh ETag and exact body, then clears the notice', async () => {
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, [item()]),
      [subjectList]: subjects,
      [`GET ${base}/items/i-1`]: () => {
        const previousMutation = requestsOf(fake.requests, 'POST', donePath).length + requestsOf(fake.requests, 'PATCH', `${donePath}/c-undo`).length;
        return json(200, item(), { ETag: previousMutation === 0 ? '"9"' : '"10"' });
      },
      [`POST ${donePath}`]: json(201, { id: 'c-undo', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null }),
      [`PATCH ${donePath}/c-undo`]: json(200, { id: 'c-undo', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: '2026-01-01T00:00:00Z', undoneByUserId: 'u-1' }),
    });
    app();
    const doneButton = await screen.findByRole('button', { name: /Done:/ });
    await userEvent.click(doneButton);
    expect(await screen.findByText('“Renew passport” is done.')).toBeVisible();
    await waitFor(() => expect(screen.getByText('“Renew passport” is done.').closest('[tabindex="-1"]')).toHaveFocus());
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.queryByText('“Renew passport” is done.')).not.toBeInTheDocument());
    const patch = requestsOf(fake.requests, 'PATCH', `${donePath}/c-undo`)[0]!;
    expect(JSON.parse(patch.body)).toEqual({ undone: true });
    expect(patch.headers.get('If-Match')).toBe('"10"');
  });

  it.each([{ status: 412, message: 'This item changed. The list has been refreshed.' }, { status: 409, message: 'This item is already complete. The list has been refreshed.' }])('shows a calm $status completion notice and refreshes', async ({ status, message }) => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: (request) => request.query.get('archived') === 'true' ? json(200, { items: [], nextCursor: null }) : subjects, [`GET ${base}/items/i-1`]: json(200, item(), { ETag: '"3"' }), [`POST ${donePath}`]: status === 409 ? json(409, { type: 'about:blank', title: 'Conflict', status: 409, code: 'item_done' }) : json(status), 'GET /api/v1/auth/setup': json(200, { required: false }) });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    expect(await screen.findByText(new RegExp(message))).toBeVisible();
    expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`).length).toBeGreaterThanOrEqual(2);
    if (status === 409) expect(sessionStorage.getItem(`tendo.pendingCompletion:${session().userId}:${HOUSEHOLD_ID}:i-1`)).toBeNull();
  });

  it('clears the pending key when the item is gone during Done', async () => {
    installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: subjects, [`GET ${base}/items/i-1`]: json(404) });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    await screen.findByText('This item no longer exists. The list has been refreshed.');
    expect(sessionStorage.getItem(`tendo.pendingCompletion:${session().userId}:${HOUSEHOLD_ID}:i-1`)).toBeNull();
  });

  it('clears a pending item create on sign out', async () => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: () => Promise.reject(new Error('offline')), 'DELETE /api/v1/session': json(204), 'GET /api/v1/auth/setup': json(200, { required: false }) });
    app();
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Signout pending');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await screen.findByRole('button', { name: 'Check again' });
    expect(sessionStorage.getItem(`tendo.pendingItemCreate.v1:${session().userId}:${HOUSEHOLD_ID}`)).not.toBeNull();
    await userEvent.click(await findSignOut());
    await screen.findByRole('heading', { name: 'Welcome back' });
    expect(sessionStorage.getItem(`tendo.pendingItemCreate.v1:${session().userId}:${HOUSEHOLD_ID}`)).toBeNull();
    expect(requestsOf(fake.requests, 'DELETE', '/api/v1/session')).toHaveLength(1);
  });

  it('clears an item create attempt when the server returns 401', async () => {
    installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: json(401), 'GET /api/v1/auth/setup': json(200, { required: false }) });
    app();
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Expired session');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await screen.findByRole('heading', { name: 'Welcome back' });
    expect(sessionStorage.getItem(`tendo.pendingItemCreate.v1:${session().userId}:${HOUSEHOLD_ID}`)).toBeNull();
  });

  it('returns to sign-in on 401 while completing', async () => {
    installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: subjects, [`GET ${base}/items/i-1`]: json(401), 'GET /api/v1/auth/setup': json(200, { required: false }) });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeVisible();
  });

  it('a terminal 422 shows a calm notice without a retry action', async () => {
    installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: subjects, [`GET ${base}/items/i-1`]: json(200, item(), { ETag: '"7"' }), [`POST ${donePath}`]: json(422, { type: 'about:blank', title: 'Validation Failed', status: 422, code: 'future_date' }) });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    expect(await screen.findByText('A completion date cannot be in the future.')).toBeVisible();
    const notice = screen.getByText('A completion date cannot be in the future.').closest<HTMLElement>('[aria-live="polite"]')!;
    expect(within(notice).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(sessionStorage.getItem(`tendo.pendingCompletion:${session().userId}:${HOUSEHOLD_ID}:i-1`)).toBeNull();
  });

  it('removes Undo when the completion is no longer latest', async () => {
    let itemReads = 0;
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, [item()]),
      [subjectList]: subjects,
      [`GET ${base}/items/i-1`]: () => {
        const reads = itemReads++;
        return json(200, item(), { ETag: reads === 0 ? '"7"' : '"8"' });
      },
      [`POST ${donePath}`]: json(201, { id: 'c-old', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null }),
      [`PATCH ${donePath}/c-old`]: json(409, { type: 'about:blank', title: 'Conflict', status: 409, code: 'completion_not_latest' }),
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Only the latest completion can be undone.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    const patch = requestsOf(fake.requests, 'PATCH', `${donePath}/c-old`)[0]!;
    expect(patch.headers.get('If-Match')).toBe('"8"');
  });

  it('removes Undo and explains when the schedule changed after the completion (completion_superseded)', async () => {
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, [item()]),
      [subjectList]: subjects,
      [`GET ${base}/items/i-1`]: () => json(200, item(), { ETag: '"8"' }),
      [`POST ${donePath}`]: json(201, { id: 'c-old', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null }),
      [`PATCH ${donePath}/c-old`]: json(409, { type: 'about:blank', title: 'Conflict', status: 409, code: 'completion_superseded' }),
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('The date or state changed after this completion, so it can no longer be undone. The item is up to date.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    expect(requestsOf(fake.requests, 'PATCH', `${donePath}/c-old`)).toHaveLength(1);
  });

  it('drops Undo without a PATCH when the item is gone before Undo can read it', async () => {
    let itemReads = 0;
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, [item()]),
      [subjectList]: subjects,
      [`GET ${base}/items/i-1`]: () => itemReads++ === 0
        ? json(200, item(), { ETag: '"7"' })
        : json(404, { type: 'about:blank', title: 'Not Found', status: 404 }),
      [`POST ${donePath}`]: json(201, { id: 'c-old', itemId: 'i-1', completedOn: '2026-01-01', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-01T00:00:00Z', undoneAt: null, undoneByUserId: null }),
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    const undoButton = await screen.findByRole('button', { name: 'Undo' });
    const summaryReads = requestsOf(fake.requests, 'GET', `${base}/items/summary`).length;
    await userEvent.click(undoButton);
    expect(await screen.findByText('This item no longer exists. The list has been refreshed.')).toBeVisible();
    expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`).length).toBeGreaterThan(summaryReads);
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(itemReads).toBe(2);
    expect(fake.requests.filter((request) => request.method === 'PATCH')).toHaveLength(0);
  });

  it('accepts 4000 emoji in notes and blocks 4001 code points without a request', async () => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(),
      [`POST ${base}/items`]: (request) => json(201, item({ id: 'created-notes', notes: JSON.parse(request.body).notes })) });
    app();
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Emoji notes');
    await userEvent.click(within(form).getByRole('button', { name: 'Add notes (optional)' }));
    const notes = within(form).getByLabelText('Notes');
    // 4001 code points: the server limit counts code points, so this must be blocked before sending.
    await userEvent.click(notes);
    await userEvent.paste('😀'.repeat(4000) + 'x');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('These notes cannot be saved.');
    expect(notes).toHaveFocus();
    expect(notes).toHaveAttribute('aria-invalid', 'true');
    expect(requestsOf(fake.requests, 'POST', `${base}/items`)).toHaveLength(0);
    // 4000 emoji are 8000 UTF-16 code units but exactly 4000 code points, which the server accepts.
    await userEvent.type(notes, '{Backspace}');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'POST', `${base}/items`)).toHaveLength(1));
    expect(JSON.parse(requestsOf(fake.requests, 'POST', `${base}/items`)[0]!.body).notes).toBe('😀'.repeat(4000));
  });

  it('maps a notes 422 to the expanded, focused accessible notes field', async () => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: json(422, { type: 'about:blank', title: 'Validation Failed', status: 422, field: 'notes', code: 'invalid_characters' }) });
    app();
    await screen.findByRole('heading', { name: 'Home' });
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'A note');
    await userEvent.click(within(form).getByRole('button', { name: 'Add notes (optional)' }));
    const notes = within(form).getByLabelText('Notes');
    await userEvent.type(notes, 'details');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('These notes cannot be saved.');
    expect(notes).toHaveFocus();
    expect(notes).toHaveAttribute('aria-invalid', 'true');
    expect(notes.getAttribute('aria-describedby')).toBe(within(form).getByRole('alert').id);
    expect(requestsOf(fake.requests, 'POST', `${base}/items`)).toHaveLength(1);
    expect(JSON.parse(requestsOf(fake.requests, 'POST', `${base}/items`)[0]!.body)).toEqual({ title: 'A note', subjectId: 's-1', notes: 'details', recurrence: null });
  });

  it('resends the stored historical completion date verbatim after an uncertain create', async () => {
    let posts = 0;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: (request) => ++posts === 1 ? Promise.reject(new Error('offline')) : json(201, item({ title: JSON.parse(request.body).title })) });
    app();
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Historical retry');
    await userEvent.click(within(form).getByRole('switch', { name: 'Repeat' }));
    await userEvent.click(within(form).getByRole('button', { name: 'Add a previous completion' }));
    await userEvent.type(within(form).getByLabelText('Last completed on'), '2025-06-12');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await within(form).findByText('We couldn’t confirm this was saved.');
    const first = requestsOf(fake.requests, 'POST', `${base}/items`)[0]!;
    expect(JSON.parse(first.body).historicalCompletedOn).toBe('2025-06-12');
    await userEvent.click(within(form).getByRole('button', { name: 'Check again' }));
    await screen.findByText('“Historical retry” was added.');
    const postsSent = requestsOf(fake.requests, 'POST', `${base}/items`);
    expect(postsSent[1]!.body).toBe(first.body);
    expect(postsSent[1]!.headers.get('Idempotency-Key')).toBe(first.headers.get('Idempotency-Key'));
  });

  it('reveals historical completion only for repeating add forms and sends only the entered date', async () => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: (request) => json(201, item({ title: JSON.parse(request.body).title })) });
    app();
    const form = await openForm();
    expect(within(form).queryByRole('button', { name: 'Add a previous completion' })).not.toBeInTheDocument();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Service boiler');
    await userEvent.click(within(form).getByRole('switch', { name: 'Repeat' }));
    const disclosure = within(form).getByRole('button', { name: 'Add a previous completion' });
    await userEvent.click(disclosure);
    const previousDate = within(form).getByLabelText('Last completed on');
    expect(previousDate).toHaveValue('');
    expect(within(form).getByText("Enter the actual completion date. Tendo uses it to calculate the first attention date.")).toBeVisible();
    await userEvent.clear(previousDate);
    await userEvent.type(previousDate, '2025-06-12');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await screen.findByText('“Service boiler” was added.');
    expect(JSON.parse(requestsOf(fake.requests, 'POST', `${base}/items`)[0]!.body)).toEqual({ title: 'Service boiler', subjectId: 's-1', recurrence: { intervalValue: 1, intervalUnit: 'year', mode: 'fixed' }, historicalCompletedOn: '2025-06-12' });
  });

  it('omits a blank historical date and omits a previously entered date after Repeat is turned off', async () => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: (request) => json(201, item({ title: JSON.parse(request.body).title })) });
    app();
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Clean filter');
    await userEvent.click(within(form).getByRole('switch', { name: 'Repeat' }));
    await userEvent.click(within(form).getByRole('button', { name: 'Add a previous completion' }));
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await screen.findByText('“Clean filter” was added.');
    expect(JSON.parse(requestsOf(fake.requests, 'POST', `${base}/items`)[0]!.body)).not.toHaveProperty('historicalCompletedOn');

    cleanup();
    const second = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: (request) => json(201, item({ title: JSON.parse(request.body).title })) });
    app();
    const again = await openForm();
    await userEvent.type(within(again).getByLabelText('What needs doing?'), 'Clean filter');
    await userEvent.click(within(again).getByRole('switch', { name: 'Repeat' }));
    await userEvent.click(within(again).getByRole('button', { name: 'Add a previous completion' }));
    await userEvent.type(within(again).getByLabelText('Last completed on'), '2025-06-12');
    await userEvent.click(within(again).getByRole('button', { name: 'Hide previous completion' }));
    await userEvent.click(within(again).getByRole('button', { name: 'Add a previous completion' }));
    expect(within(again).getByLabelText('Last completed on')).toHaveValue('2025-06-12');
    await userEvent.click(within(again).getByRole('button', { name: 'Hide previous completion' }));
    await userEvent.click(within(again).getByRole('switch', { name: 'Repeat' }));
    await userEvent.click(within(again).getByRole('button', { name: 'Add item' }));
    await screen.findByText('“Clean filter” was added.');
    expect(JSON.parse(requestsOf(second.requests, 'POST', `${base}/items`)[0]!.body)).toEqual({ title: 'Clean filter', subjectId: 's-1', recurrence: null });
  });

  it.each([
    { code: 'conflicting_fields', message: 'Choose either a previous completion date or an attention date, not both.', attention: true },
    { code: 'future_date', message: 'A previous completion date cannot be in the future.', attention: false },
  ])('shows $code on the previous date, retaining both entered values', async ({ code, message, attention }) => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: json(422, { type: 'about:blank', title: 'Validation Failed', status: 422, field: 'historicalCompletedOn', code }) });
    app();
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Renew passport');
    if (attention) await userEvent.type(within(form).getByLabelText('When does this need attention?'), '2026-10-20');
    await userEvent.click(within(form).getByRole('switch', { name: 'Repeat' }));
    await userEvent.click(within(form).getByRole('button', { name: 'Add a previous completion' }));
    const previousDate = within(form).getByLabelText('Last completed on');
    await userEvent.type(previousDate, '2025-06-12');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent(message);
    expect(previousDate).toHaveFocus();
    expect(previousDate).toHaveAttribute('aria-invalid', 'true');
    const [hintId, errorId] = previousDate.getAttribute('aria-describedby')!.split(' ');
    expect(document.getElementById(hintId!)).toHaveTextContent("Enter the actual completion date. Tendo uses it to calculate the first attention date.");
    expect(errorId).toBe(within(form).getByRole('alert').id);
    expect(previousDate).toHaveAccessibleDescription(`Enter the actual completion date. Tendo uses it to calculate the first attention date. ${message}`);
    expect(previousDate).toHaveValue('2025-06-12');
    if (attention) expect(within(form).getByLabelText('When does this need attention?')).toHaveValue('2026-10-20');
    const body = JSON.parse(requestsOf(fake.requests, 'POST', `${base}/items`)[0]!.body);
    expect(body).toHaveProperty('historicalCompletedOn', '2025-06-12');
    if (attention) expect(body).toHaveProperty('attentionOn', '2026-10-20');
    else expect(body).not.toHaveProperty('attentionOn');
  });

  it('shows only populated groups, each named once with its quiet summary count', async () => {
    const entries = [item({ id: 'overview-needs', title: 'Overview needs' }), item({ id: 'overview-progress', title: 'Overview progress', workflowState: 'in_progress' }), item({ id: 'overview-upcoming', title: 'Overview upcoming', attention: 'upcoming', attentionOn: '2027-01-01' })];
    installFakeServer({ ...routes, ...itemRoutes(base, entries, { evaluatedOn: '2026-01-15' }), [subjectList]: subjectPages, [memberList]: memberPage() });
    app();
    await screen.findByText('Overview needs');
    const main = screen.getByRole('main');
    expect([...main.querySelectorAll('[data-group-heading]')].map((heading) => heading.textContent))
      .toEqual(['Needs attention 1 item', 'In progress 1 item', 'Coming up 1 item']);
    for (const group of ['needs', 'inProgress', 'upcoming']) {
      const heading = main.querySelector(`[data-group-heading="${group}"]`)!;
      expect(heading).toHaveAttribute('tabindex', '-1');
      expect(heading.tagName).toBe('H2');
      // The state is said once, as a quiet label; no dot, tile or in-row pill repeats it.
      expect(heading).toHaveClass('uppercase');
      expect(heading.querySelector('span[aria-hidden="true"]')).toBeNull();
    }
    expect(main.querySelector('[data-group-heading="waiting"]')).toBeNull();
    expect(main.querySelector('[data-group-heading="paused"]')).toBeNull();
    // The old in-page filter row is gone, so the shell navigation is the only navigation left.
    expect(screen.getAllByRole('navigation')).toHaveLength(1);
    // Adding closes back to the same list, with the headings still there.
    await userEvent.click(screen.getByRole('button', { name: 'Add item' }));
    const addForm = await screen.findByRole('form', { name: 'Add an item' });
    await userEvent.click(within(addForm).getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Needs attention 1 item' })).toBeVisible();
  });

  it('localizes the group headings and counts to Czech', async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['cs-CZ']);
    const entries = [item({ id: 'overview-cs-needs' }), item({ id: 'overview-cs-upcoming', attention: 'upcoming', attentionOn: '2027-01-01' })];
    installFakeServer({ ...routes, ...itemRoutes(base, entries, { evaluatedOn: '2026-01-15' }), [subjectList]: subjects });
    app();
    await screen.findAllByText('Renew passport');
    const main = screen.getByRole('main');
    expect(within(main).getByRole('heading', { level: 2, name: 'K vyřízení 1 položka' })).toBeVisible();
    expect(within(main).getByRole('heading', { level: 2, name: 'Naplánováno 1 položka' })).toBeVisible();
    expect(within(main).getByRole('heading', { level: 1, name: 'Přehled' })).toBeVisible();
  });

  it('renders a single populated group without any extra overview chrome', async () => {
    installFakeServer({ ...routes, ...itemRoutes(base, [item({ id: 'overview-only' })], { evaluatedOn: '2026-01-15' }), [subjectList]: subjects });
    app();
    await screen.findByText('Renew passport');
    const main = screen.getByRole('main');
    expect(within(main).getAllByRole('heading', { level: 2 })).toHaveLength(1);
    expect(within(main).queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('shows server summary counts and requests only populated groups with exact attention query params', async () => {
    const entries = Array.from({ length: 101 }, (_, index) => item({ id: `old-${index}`, title: `Created ${index}`, attention: 'upcoming', attentionOn: '2027-01-01' }));
    entries.push(item({ id: 'late-needs', title: 'Late needs item', attention: 'needs_attention', attentionOn: null }));
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, entries, { evaluatedOn: '2026-01-15' }), [subjectList]: subjects });
    app();
    await screen.findByText('Late needs item');
    const requests = requestsOf(fake.requests, 'GET', `${base}/items`);
    expect(requests).toHaveLength(2);
    expect(requests.map((request) => Object.fromEntries(request.query.entries()))).toEqual([
      { limit: '25', sort: 'attention_on', attentionDate: '2026-01-15', workflowState: 'open', attention: 'needs_attention', mineOrUnassigned: 'true' },
      { limit: '25', sort: 'attention_on', attentionDate: '2026-01-15', workflowState: 'open', attention: 'upcoming', mineOrUnassigned: 'true' },
    ]);
    expect(screen.getByRole('heading', { level: 2, name: 'Coming up 101 items' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: 'Needs attention 1 item' })).toBeVisible();
    expect(Object.fromEntries(requestsOf(fake.requests, 'GET', `${base}/items/summary`)[0]!.query.entries())).toEqual({ mineOrUnassigned: 'true' });
  });

  it.each([false, true])('does not steal focus from another group while Show more resolves (final page %s)', async (finalPage) => {
    const aItems = Array.from({ length: finalPage ? 26 : 51 }, (_, index) => item({ id: `focus-a-${index}`, title: `Focus A ${index}` }));
    const bItems = Array.from({ length: 27 }, (_, index) => item({ id: `focus-b-${index}`, title: `Focus B ${index}`, workflowState: 'in_progress' }));
    const source = [...aItems, ...bItems];
    let resolveA!: (response: Response) => void;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, source), [subjectList]: subjects,
      [`GET ${base}/items`]: (request) => {
        if (request.query.get('workflowState') === 'open' && request.query.has('cursor')) return new Promise<Response>((resolve) => { resolveA = resolve; });
        if (request.query.get('workflowState') === 'open') return json(200, { items: aItems.slice(0, 25), nextCursor: 'c:25' });
        if (request.query.get('workflowState') === 'in_progress') return json(200, { items: bItems.slice(0, 25), nextCursor: 'c:25' });
        return json(200, { items: [], nextCursor: null });
      },
    });
    app();
    await screen.findByText('Focus A 0');
    const sectionA = screen.getByRole('heading', { level: 2, name: /^Needs attention/ }).closest('section')!;
    const sectionB = screen.getByRole('heading', { level: 2, name: /^In progress/ }).closest('section')!;
    const buttonA = within(sectionA).getByRole('button', { name: /Show more/ });
    const buttonB = within(sectionB).getByRole('button', { name: /Show more/ });
    buttonA.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(buttonA).toHaveAttribute('aria-disabled', 'true'));
    buttonB.focus();
    await act(async () => resolveA(json(200, { items: finalPage ? aItems.slice(25) : aItems.slice(25, 50), nextCursor: finalPage ? null : 'c:50' })));
    await waitFor(() => expect(buttonB).toHaveFocus());
    expect(requestsOf(fake.requests, 'GET', `${base}/items`).filter((request) => request.query.has('cursor'))).toHaveLength(1);
  });

  it('blocks repeated click and Enter activation while a group page is loading', async () => {
    const entries = Array.from({ length: 27 }, (_, index) => item({ id: `repeat-${index}`, title: `Repeat ${index}` }));
    let resolvePage!: (response: Response) => void;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, entries), [subjectList]: subjects,
      [`GET ${base}/items`]: (request) => request.query.has('cursor') ? new Promise<Response>((resolve) => { resolvePage = resolve; }) : itemRoutes(base, entries)[`GET ${base}/items`]!(request),
    });
    app();
    await screen.findByText('Repeat 0');
    const button = screen.getByRole('button', { name: 'Show more (2 remaining)' });
    await userEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
    await userEvent.click(button);
    button.focus();
    await userEvent.keyboard('{Enter}');
    expect(requestsOf(fake.requests, 'GET', `${base}/items`).filter((request) => request.query.has('cursor'))).toHaveLength(1);
    await act(async () => resolvePage(json(200, { items: entries.slice(25), nextCursor: null })));
  });

  it('Done refresh moves a repeating item into a still-populated Coming up group', async () => {
    const completed = item({ recurrence: { intervalValue: 1, intervalUnit: 'year', mode: 'fixed' } });
    const alreadyUpcoming = item({ id: 'existing-up', title: 'Existing upcoming', attention: 'upcoming', attentionOn: '2027-02-01' });
    let completedNow = false;
    const source = () => [
      ...(completedNow ? [item({ ...completed, attention: 'upcoming', attentionOn: '2027-01-15' })] : [completed]),
      alreadyUpcoming,
    ];
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, source), [subjectList]: subjects,
      [`GET ${base}/items/i-1`]: json(200, completed, { ETag: '"7"' }),
      [`POST ${donePath}`]: () => { completedNow = true; return json(201, { id: 'c-moving', itemId: 'i-1', completedOn: '2026-01-15', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: completed.recurrence, nextAttentionOn: '2027-01-15', createdAt: '2026-01-15T00:00:00Z', undoneAt: null, undoneByUserId: null }); },
    });
    app();
    await screen.findByText('Renew passport');
    await userEvent.click(within(screen.getByText('Renew passport').closest('li')!).getByRole('button', { name: /Done:/ }));
    await screen.findByText('Renew passport');
    const heading = screen.getByRole('heading', { level: 2, name: 'Coming up 2 items' });
    expect(heading.closest('section')).toHaveTextContent('Existing upcoming');
    expect(heading.closest('section')).toHaveTextContent('Renew passport');
    const summaries = requestsOf(fake.requests, 'GET', `${base}/items/summary`);
    expect(summaries).toHaveLength(2);
    const upcoming = requestsOf(fake.requests, 'GET', `${base}/items`).find((request) => request.query.get('attention') === 'upcoming' && request.query.has('attentionDate'))!;
    expect(Object.fromEntries(upcoming.query.entries())).toEqual({ limit: '25', sort: 'attention_on', attentionDate: '2026-01-15', workflowState: 'open', attention: 'upcoming', mineOrUnassigned: 'true' });
  });

  it('deduplicates a continuation page containing an already loaded ID and updates page-two remaining count', async () => {
    const entries = Array.from({ length: 52 }, (_, index) => item({ id: `dedup-${index}`, title: `Dedup ${index}` }));
    let page = 0;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, entries), [subjectList]: subjects,
      [`GET ${base}/items`]: (request) => {
        if (!request.query.has('cursor')) return json(200, { items: entries.slice(0, 25), nextCursor: 'c:25' });
        if (request.query.get('cursor') === 'c:25') { page++; return json(200, { items: [entries[24]!, ...entries.slice(25, 49)], nextCursor: 'c:49' }); }
        page++; return json(200, { items: entries.slice(49), nextCursor: null });
      },
    });
    app();
    await screen.findByText('Dedup 0');
    let needs = screen.getByRole('heading', { level: 2, name: 'Needs attention 52 items' }).closest('section')!;
    await userEvent.click(within(needs).getByRole('button', { name: 'Show more (27 remaining)' }));
    await screen.findByText('Dedup 48');
    expect(within(needs).getAllByRole('listitem')).toHaveLength(49);
    expect(within(needs).getAllByText('Dedup 24')).toHaveLength(1);
    await userEvent.click(within(needs).getByRole('button', { name: 'Show more (3 remaining)' }));
    await screen.findByText('Dedup 51');
    needs = screen.getByRole('heading', { level: 2, name: 'Needs attention 52 items' }).closest('section')!;
    expect(within(needs).getAllByRole('listitem')).toHaveLength(52);
    expect(page).toBe(2);
    expect(requestsOf(fake.requests, 'GET', `${base}/items`).filter((request) => request.query.has('cursor'))).toHaveLength(2);
  });

  it('restarts a stale first page once with the fresh evaluatedOn and renders rows', async () => {
    let summaries = 0;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: subjects,
      [`GET ${base}/items/summary`]: () => json(200, { evaluatedOn: ++summaries === 1 ? '2026-01-15' : '2026-01-16', total: 1, needsAttention: 1, inProgress: 0, waiting: 0, upcoming: 0, paused: 0 }),
      [`GET ${base}/items`]: (request) => request.query.get('attentionDate') === '2026-01-15' ? json(400, { status: 400, code: 'invalid_query', parameter: 'attentionDate' }) : json(200, { items: [item()], nextCursor: null }),
    });
    app();
    await screen.findByText('Renew passport');
    const requests = requestsOf(fake.requests, 'GET', `${base}/items`);
    expect(requests.map((request) => request.query.get('attentionDate'))).toEqual(['2026-01-15', '2026-01-16']);
    expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`)).toHaveLength(2);
  });

  it('fails after the second stale first-page response without making a third attempt', async () => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: subjects,
      [`GET ${base}/items/summary`]: (request) => json(200, { evaluatedOn: request.query.get('unused') ?? '2026-01-15', total: 1, needsAttention: 1, inProgress: 0, waiting: 0, upcoming: 0, paused: 0 }),
      [`GET ${base}/items`]: () => json(400, { status: 400, code: 'invalid_query', parameter: 'attentionDate' }),
    });
    app();
    await screen.findByText('This couldn’t be loaded. Try again in a moment.');
    expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`)).toHaveLength(2);
    expect(requestsOf(fake.requests, 'GET', `${base}/items`)).toHaveLength(2);
  });

  it('stale during Show more starts one fresh load and recovers', async () => {
    const entries = Array.from({ length: 27 }, (_, index) => item({ id: `stale-more-${index}`, title: `Stale more ${index}` }));
    let firstCursor = true;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, entries), [subjectList]: subjects,
      [`GET ${base}/items`]: (request) => {
        if (request.query.has('cursor') && firstCursor) { firstCursor = false; return json(400, { status: 400, code: 'invalid_query', parameter: 'cursor' }); }
        return itemRoutes(base, entries)[`GET ${base}/items`]!(request);
      },
    });
    app();
    await screen.findByText('Stale more 0');
    await userEvent.click(screen.getByRole('button', { name: 'Show more (2 remaining)' }));
    await screen.findByText('Stale more 26');
    expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`)).toHaveLength(2);
    expect(requestsOf(fake.requests, 'GET', `${base}/items`)).toHaveLength(3);
  });

  it('stale during Show more then stale on fresh load reports error with exact request counts', async () => {
    const entries = Array.from({ length: 27 }, (_, index) => item({ id: `stale-error-${index}`, title: `Stale error ${index}` }));
    let listCalls = 0;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, entries), [subjectList]: subjects,
      [`GET ${base}/items`]: (request) => { listCalls++; if (request.query.has('cursor')) return json(400, { status: 400, code: 'invalid_query', parameter: 'cursor' }); if (listCalls > 2) return json(400, { status: 400, code: 'invalid_query', parameter: 'attentionDate' }); return itemRoutes(base, entries)[`GET ${base}/items`]!(request); },
    });
    app();
    await screen.findByText('Stale error 0');
    await userEvent.click(screen.getByRole('button', { name: 'Show more (2 remaining)' }));
    await screen.findByText('This couldn’t be loaded. Try again in a moment.');
    expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`)).toHaveLength(2);
    expect(requestsOf(fake.requests, 'GET', `${base}/items`)).toHaveLength(3);
  });

  it('signs out before restarting when group batch contains both stale and unauthorized results', async () => {
    let lists = 0;
    let summaries = 0;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item(), item({ id: 'up', attention: 'upcoming', attentionOn: '2027-01-01' })]), [subjectList]: subjects,
      [`GET ${base}/items/summary`]: () => { summaries++; return json(200, { evaluatedOn: '2026-01-15', total: 2, needsAttention: 1, upcoming: 1, inProgress: 0, waiting: 0, paused: 0, done: 0, archived: 0 }); },
      [`GET ${base}/items`]: (request) => { lists++; return request.query.get('attention') === 'upcoming' ? json(400, { status: 400, code: 'invalid_query', parameter: 'attentionDate' }) : json(401); },
    });
    const unsigned = await import('../../features/auth/sessionApi');
    vi.spyOn(unsigned, 'fetchSession').mockResolvedValue({ kind: 'signedIn', session: session() });
    render(<I18nProvider><App /></I18nProvider>);
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/items`)).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Welcome back' })).toBeVisible());
    expect(summaries).toBe(1);
    expect(lists).toBe(2);
    expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`)).toHaveLength(1);
  });

  it('shows load failure without partial rows and retries successfully', async () => {
    let calls = 0;
    installFakeServer({ ...routes, ...itemRoutes(base, [item(), item({ id: 'other', workflowState: 'in_progress', attention: 'needs_attention' })]), [subjectList]: subjects,
      [`GET ${base}/items`]: (request) => request.query.get('workflowState') === 'in_progress' && calls++ === 0 ? json(503) : json(200, { items: request.query.get('workflowState') === 'in_progress' ? [item({ id: 'other', workflowState: 'in_progress', attention: 'needs_attention' })] : [item()], nextCursor: null }),
    });
    app();
    await screen.findByText('This couldn’t be loaded. Try again in a moment.');
    expect(screen.queryByText('Renew passport')).not.toBeInTheDocument();
    expect(within(screen.getByRole('main')).queryByRole('button', { name: 'Add item' })).not.toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]!);
    await waitFor(() => expect(within(screen.getByRole('main')).getAllByRole('listitem')).toHaveLength(2));
    expect(within(screen.getByRole('main')).getByRole('button', { name: 'Add item' })).toBeVisible();
    const rows = within(screen.getByRole('main')).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    rows.forEach((row) => expect(row).toHaveTextContent('Renew passport'));
  });

  it('keeps Show more focus during loading, then moves to the heading on the final page', async () => {
    const entries = Array.from({ length: 51 }, (_, index) => item({ id: `focus-${index}`, title: `Focus ${index}`, attention: 'upcoming', attentionOn: '2027-01-01' }));
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, entries), [subjectList]: subjects });
    app();
    await screen.findByText('Focus 0');
    const heading = screen.getByRole('heading', { level: 2, name: 'Coming up 51 items' });
    const button = screen.getByRole('button', { name: 'Show more (26 remaining)' });
    button.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Show more (1 remaining)' })).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.queryByRole('link', { name: /See all/ })).not.toBeInTheDocument();
    expect(requestsOf(fake.requests, 'GET', `${base}/items`).filter((request) => request.query.has('cursor'))).toHaveLength(2);
  });

  it.each([false, true])('keeps group B focus when group A resolves (final page: %s)', async (finalPage) => {
    const entries = [
      ...Array.from({ length: finalPage ? 26 : 51 }, (_, index) => item({ id: `a-${index}`, title: `Group A ${index}`, attention: 'needs_attention', attentionOn: null })),
      ...Array.from({ length: 27 }, (_, index) => item({ id: `b-${index}`, title: `Group B ${index}`, workflowState: 'in_progress', attention: 'needs_attention' })),
    ];
    let releaseA!: (response: Response) => void;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, entries), [subjectList]: subjects,
      [`GET ${base}/items`]: (request) => request.query.get('workflowState') === 'open' && request.query.has('cursor') ? new Promise<Response>((resolve) => { releaseA = resolve; }) : itemRoutes(base, entries)[`GET ${base}/items`]!(request),
    });
    app();
    await screen.findByText('Group A 0');
    const sectionA = screen.getByRole('heading', { level: 2, name: /^Needs attention/ }).closest('section')!;
    const sectionB = screen.getByRole('heading', { level: 2, name: /^In progress/ }).closest('section')!;
    const buttonA = within(sectionA).getByRole('button', { name: /Show more/ });
    const buttonB = within(sectionB).getByRole('button', { name: /Show more/ });
    buttonA.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(buttonA).toHaveAttribute('aria-disabled', 'true'));
    buttonB.focus();
    await act(async () => releaseA(json(200, { items: finalPage ? [{ ...entries[0]!, id: 'a-25', title: 'Group A 25' }] : entries.slice(25, 50), nextCursor: finalPage ? null : 'c:50' })));
    await waitFor(() => expect(buttonB).toHaveFocus());
    expect(requestsOf(fake.requests, 'GET', `${base}/items`).filter((request) => request.query.has('cursor'))).toHaveLength(1);
  });

  it('ignores a deferred summary 401 after navigating away from home', async () => {
    let resolveSummary!: (response: Response) => void;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjects, [`GET ${base}/items/summary`]: () => new Promise<Response>((resolve) => { resolveSummary = resolve; }) });
    app();
    await waitFor(() => expect(resolveSummary).toBeDefined());
    await userEvent.click(screen.getByRole('link', { name: 'People and things' }));
    await act(async () => resolveSummary(json(401)));
    expect(await screen.findByRole('heading', { level: 1, name: 'People and things' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Welcome back' })).not.toBeInTheDocument();
    expect(requestsOf(fake.requests, 'GET', `${base}/items`)).toHaveLength(0);
  });

  it('aborts the home summary still on its way when the reader leaves Home, and its late answer never lands', async () => {
    let resolveSummary!: (response: Response) => void;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: subjects, [`GET ${base}/items/summary`]: () => new Promise<Response>((resolve) => { resolveSummary = resolve; }) });
    app();
    await waitFor(() => expect(resolveSummary).toBeDefined());
    const summary = requestsOf(fake.requests, 'GET', `${base}/items/summary`)[0]!;
    await userEvent.click(screen.getByRole('link', { name: 'People and things' }));
    expect(summary.signal.aborted, 'the home summary read is aborted when Home unmounts').toBe(true);
    await act(async () => resolveSummary(json(200, { evaluatedOn: '2026-01-15', total: 1, needsAttention: 1, inProgress: 0, waiting: 0, upcoming: 0, paused: 0, done: 0, archived: 0 })));
    expect(screen.queryByRole('link', { name: 'Renew passport' })).not.toBeInTheDocument();
    expect(requestsOf(fake.requests, 'GET', `${base}/items`)).toHaveLength(0);
  });

  it('ignores a deferred group 401 after navigating away from home', async () => {
    let resolveItems!: (response: Response) => void;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: subjects, [`GET ${base}/items`]: () => new Promise<Response>((resolve) => { resolveItems = resolve; }) });
    app();
    await waitFor(() => expect(resolveItems).toBeDefined());
    await userEvent.click(screen.getByRole('link', { name: 'People and things' }));
    await act(async () => resolveItems(json(401)));
    expect(await screen.findByRole('heading', { level: 1, name: 'People and things' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Welcome back' })).not.toBeInTheDocument();
    expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`)).toHaveLength(1);
  });

  it('clears a stale Show more request on a newer failed load and ignores its late page', async () => {
    const entries = Array.from({ length: 27 }, (_, index) => item({ id: index === 0 ? 'i-1' : `race-${index}`, title: `Race ${index}` }));
    let releaseMore!: (response: Response) => void;
    let failReload = false;
    let readCalls = 0;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, entries), [subjectList]: subjects,
      [`GET ${base}/items`]: (request) => {
        if (request.query.has('cursor')) return new Promise<Response>((resolve) => { releaseMore = resolve; });
        if (failReload && ++readCalls === 1) return json(503);
        return itemRoutes(base, entries)[`GET ${base}/items`]!(request);
      },
      [`GET ${base}/items/i-1`]: json(200, item(), { ETag: '"7"' }),
      [`POST ${donePath}`]: json(201, { id: 'c-race', itemId: 'i-1', completedOn: '2026-01-15', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-15T00:00:00Z', undoneAt: null, undoneByUserId: null }),
    });
    app();
    await screen.findByText('Race 0');
    const more = screen.getByRole('button', { name: 'Show more (2 remaining)' });
    await userEvent.click(more);
    await waitFor(() => expect(more).toHaveAttribute('aria-disabled', 'true'));
    failReload = true;
    await userEvent.click(within(screen.getByText('Race 0').closest('li')!).getByRole('button', { name: 'Done: Race 0' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`)).toHaveLength(2));
    await act(async () => releaseMore(json(200, { items: entries.slice(25), nextCursor: null })));
    await waitFor(() => expect(more).toHaveAttribute('aria-disabled', 'false'));
    expect(within(more.closest('section')!).getAllByRole('listitem')).toHaveLength(25);
    await userEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]!);
    await screen.findByText('Race 26');
  });

  it('ignores a deferred Show more 401 after navigating away from home', async () => {
    const entries = Array.from({ length: 27 }, (_, index) => item({ id: `more401-${index}`, title: `More401 ${index}` }));
    let resolveMore!: (response: Response) => void;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, entries), [subjectList]: subjects, [`GET ${base}/items`]: (request) => request.query.has('cursor') ? new Promise<Response>((resolve) => { resolveMore = resolve; }) : itemRoutes(base, entries)[`GET ${base}/items`]!(request) });
    app();
    await screen.findByText('More401 0');
    await userEvent.click(screen.getByRole('button', { name: 'Show more (2 remaining)' }));
    await waitFor(() => expect(resolveMore).toBeDefined());
    await userEvent.click(screen.getByRole('link', { name: 'People and things' }));
    await act(async () => resolveMore(json(401)));
    expect(await screen.findByRole('heading', { level: 1, name: 'People and things' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Welcome back' })).not.toBeInTheDocument();
    expect(requestsOf(fake.requests, 'GET', `${base}/items`)).toHaveLength(2);
  });

  it('drops stale pagination response after a newer generation finishes', async () => {
    const entries = Array.from({ length: 27 }, (_, index) => item({ id: index === 0 ? 'i-1' : `generation-${index}`, title: `Generation ${index}` }));
    let resolveMore!: (response: Response) => void;
    let done = false;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, entries), [subjectList]: subjects,
      [`GET ${base}/items`]: (request) => request.query.has('cursor') ? new Promise<Response>((resolve) => { resolveMore = resolve; }) : json(200, { items: done ? entries.filter((entry) => entry.id !== 'i-1').slice(0, 25) : entries.slice(0, 25), nextCursor: 'c:25' }),
      [`GET ${base}/items/summary`]: () => json(200, { evaluatedOn: '2026-01-15', total: done ? 26 : 27, needsAttention: done ? 26 : 27, inProgress: 0, waiting: 0, upcoming: 0, paused: 0, done: 0, archived: 0 }),
      [`GET ${base}/items/i-1`]: json(200, item(), { ETag: '"7"' }),
      [`POST ${donePath}`]: () => { done = true; return json(201, { id: 'c-old-refresh', itemId: 'i-1', completedOn: '2026-01-15', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-15T00:00:00Z', undoneAt: null, undoneByUserId: null }); },
    });
    app();
    await screen.findByText('Generation 0');
    const more = screen.getByRole('button', { name: 'Show more (2 remaining)' });
    await userEvent.click(more);
    await waitFor(() => expect(more).toHaveAttribute('aria-disabled', 'true'));
    await userEvent.click(within(screen.getByText('Generation 0').closest('li')!).getByRole('button', { name: 'Done: Generation 0' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`)).toHaveLength(2));
    await act(async () => resolveMore(json(200, { items: entries.slice(25), nextCursor: null })));
    expect(within(more.closest('section')!).getAllByRole('listitem')).toHaveLength(25);
    expect(more).toHaveAttribute('aria-disabled', 'false');
  });

  it('calls the sign-out flow when the summary request is unauthorized', async () => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjects, [`GET ${base}/items/summary`]: json(401) });
    const sessionApi = await import('../../features/auth/sessionApi');
    vi.spyOn(sessionApi, 'fetchSession').mockResolvedValue({ kind: 'signedIn', session: session() });
    app();
    await screen.findByRole('heading', { name: 'Welcome back' });
    expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`)).toHaveLength(1);
  });

  it('uses the summary zero counts to render the empty state', async () => {
    installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjects });
    app();
    expect(await screen.findByText('Nothing needs attention right now.')).toBeVisible();
    const main = screen.getByRole('main');
    expect(within(main).getByText(/Use Add item to get started\./)).toBeVisible();
    expect(within(main).getAllByRole('button', { name: 'Add item' })).toHaveLength(1);
  });

  it('shows the empty-home add guidance in Czech', async () => {
    localStorage.setItem('tendo.locale', 'cs');
    installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjects });
    app();
    await screen.findByRole('heading', { name: 'Přehled' });
    const main = screen.getByRole('main');
    expect(await within(main).findByText(/Začněte přidáním položky\./)).toBeVisible();
    expect(within(main).getAllByRole('button', { name: 'Přidat položku' })).toHaveLength(1);
  });

  it.each([{ count: 1, expected: '1 položka' }, { count: 3, expected: '3 položky' }, { count: 5, expected: '5 položek' }])('pluralizes Czech summary count $count', async ({ count, expected }) => {
    localStorage.setItem('tendo.locale', 'cs');
    const entries = Array.from({ length: count }, (_, index) => item({ id: `cs-${index}`, title: `Czech ${index}` }));
    installFakeServer({ ...routes, ...itemRoutes(base, entries), [subjectList]: subjects });
    app();
    expect(await screen.findByRole('heading', { level: 2, name: `K vyřízení ${expected}` })).toBeVisible();
  });

  it('reloads summary and groups after Done mutation', async () => {
    let done = false;
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: subjects,
      [`GET ${base}/items/summary`]: () => json(200, { evaluatedOn: '2026-01-15', total: done ? 0 : 1, needsAttention: done ? 0 : 1, inProgress: 0, waiting: 0, upcoming: 0, paused: 0 }),
      [`GET ${base}/items`]: () => json(200, { items: done ? [] : [item()], nextCursor: null }),
      [`GET ${base}/items/i-1`]: json(200, item(), { ETag: '"7"' }),
      [`POST ${donePath}`]: () => { done = true; return json(201, { id: 'c-done', itemId: 'i-1', completedOn: '2026-01-15', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-15T00:00:00Z', undoneAt: null, undoneByUserId: null }); },
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: /Done:/ }));
    await screen.findByText('Nothing needs attention right now.');
    expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`)).toHaveLength(2);
  });

  it('creates an item and focuses Add after success', async () => {
    const fake = installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages, [memberList]: memberPage(), [`POST ${base}/items`]: (request) => json(201, item({ title: JSON.parse(request.body).title })) });
    app();
    await screen.findByRole('heading', { name: 'Home' });
    const form = await openForm();
    await userEvent.type(within(form).getByLabelText('What needs doing?'), 'Call dentist');
    await userEvent.click(within(form).getByRole('button', { name: 'Add item' }));
    await screen.findByText('“Call dentist” was added.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add item' })).toHaveFocus());
    expect(requestsOf(fake.requests, 'POST', `${base}/items`)).toHaveLength(1);
  });

  it('offers exactly one Add entry point, on the headline row', async () => {
    installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: subjectPages, [memberList]: memberPage() });
    app();
    const add = await screen.findByRole('button', { name: 'Add item' });
    const heading = screen.getByRole('heading', { level: 1, name: 'Home' });
    const main = screen.getByRole('main');
    expect(within(main).getAllByRole('button', { name: 'Add item' })).toHaveLength(1);
    // The one Add sits on the headline line; there is no second promo row offering the same form.
    const row = heading.parentElement!;
    expect(row).toHaveClass('flex');
    expect(row).toContainElement(add);
    expect(main.querySelectorAll('[data-add-row], [data-add-item-row]')).toHaveLength(0);
    expect(within(main).queryByRole('link', { name: /^Add item$/ })).not.toBeInTheDocument();
  });

  it('gives each Home control a real 44 px element box', async () => {
    installFakeServer({ ...routes, ...itemRoutes(base, [item()]), [subjectList]: subjectPages, [memberList]: memberPage() });
    app();
    const title = await screen.findByRole('link', { name: 'Open item Renew passport' });
    const row = title.closest('li')!;
    const done = within(row).getByRole('button', { name: 'Done: Renew passport' });
    // The controls are their own 44 px boxes; neither relies on an invisible padded hit area.
    // At least 44 px each way: a 56 px column at least 44 px tall below lg, a 44 px tall pill from lg.
    expect(done).toHaveClass('w-14', 'min-h-11');
    expect(done.className).not.toContain('before:');
    // The row itself is the target: the title has no minimum height of its own, and the link's stretched
    // pseudo-element covers the whole row instead.
    expect(title.className).not.toContain('min-h-11');
    expect(title.className).toContain('after:absolute');
    expect(title.className).toContain('after:inset-0');
    expect(row.className).toContain('relative');
    // The completion box sits above the stretched link so its own clicks never open the item.
    expect(done.className).toContain('z-10');
    expect(within(screen.getByRole('main')).getByRole('button', { name: 'Add item' }).className).toContain('min-h-11');
    for (const link of within(screen.getByRole('navigation', { name: 'Household navigation' })).getAllByRole('link')) {
      expect(link.className, `${link.textContent} is a full 44 px tall target`).toContain('min-h-14');
    }
  });

  it('keeps the rows on screen while a completion refresh reloads them', async () => {
    let releaseSummary!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => { releaseSummary = resolve; });
    let summaryCalls = 0;
    const summary = () => json(200, { evaluatedOn: '2026-01-15', total: 1, needsAttention: 1, inProgress: 0, waiting: 0, upcoming: 0, paused: 0, done: 0, archived: 0 });
    installFakeServer({
      ...routes,
      ...itemRoutes(base, [item({ id: 'i-1', title: 'Renew passport' })]),
      // The refresh that follows Done waits on the summary; the list must stay readable meanwhile.
      [`GET ${base}/items/summary`]: () => (++summaryCalls === 2 ? held : summary()),
      [subjectList]: subjectPages,
      [memberList]: memberPage(),
      [`GET ${base}/items/i-1`]: json(200, item({ id: 'i-1', title: 'Renew passport' }), { ETag: '"7"' }),
      [`POST ${donePath}`]: json(201, { id: 'c-held', itemId: 'i-1', completedOn: '2026-01-15', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-15T00:00:00Z', undoneAt: null, undoneByUserId: null }),
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: 'Done: Renew passport' }));
    await waitFor(() => expect(summaryCalls).toBe(2));
    const main = screen.getByRole('main');
    // The completion refresh is in flight — the notice arrives only after it settles — and no skeletons replace the
    // rows, so a reader far down a long list keeps their place instead of being thrown back to the top.
    expect(main.querySelector('[aria-busy="true"]')).toBeNull();
    expect(main.querySelectorAll('li[data-item-id]')).toHaveLength(1);
    expect(within(main).getByText('Renew passport')).toBeVisible();
    await act(async () => { releaseSummary(summary()); });
    await screen.findByText('“Renew passport” is done.');
    expect(main.querySelectorAll('li[data-item-id]')).toHaveLength(1);
  });

  it('floats the Done notice above the list and Dismiss leaves the rows in place', async () => {
    const fake = installFakeServer({
      ...routes,
      ...itemRoutes(base, [item({ id: 'i-1', title: 'Renew passport' }), item({ id: 'i-2', title: 'Second row', workflowState: 'in_progress' })]),
      [subjectList]: subjectPages,
      [memberList]: memberPage(),
      [`GET ${base}/items/i-1`]: json(200, item({ id: 'i-1', title: 'Renew passport' }), { ETag: '"7"' }),
      [`POST ${donePath}`]: json(201, { id: 'c-notice', itemId: 'i-1', completedOn: '2026-01-15', completedByUserId: 'u-1', cycleAttentionOn: null, recurrence: null, nextAttentionOn: null, createdAt: '2026-01-15T00:00:00Z', undoneAt: null, undoneByUserId: null }),
    });
    app();
    await userEvent.click(await screen.findByRole('button', { name: 'Done: Renew passport' }));
    const status = (await screen.findByText('“Renew passport” is done.')).closest<HTMLElement>('[role="status"]')!;
    const notice = status.closest<HTMLElement>('[data-items-notice]')!;
    // The notice floats over the page: it is not part of the group list, so Done never shifts the rows down.
    expect(notice.closest('[data-home-layout="list"]')).toBeNull();
    expect(status.closest('.fixed')).not.toBeNull();
    expect(within(status).getByRole('button', { name: 'Dismiss' })).toBeVisible();
    // The card itself blocks clicks: its text can never press a row it covers. Only the positioning wrapper is
    // transparent to pointers.
    expect(status.className).toContain('pointer-events-auto');
    expect(status.className).not.toContain('pointer-events-none');
    expect(status.parentElement?.className).toContain('pointer-events-none');
    // On short viewports the bottom bar is put in flow, relative, and still ends the page, so the card keeps its 5.5rem lift there
    // (no short override) and clears the bar at maximum scroll as well; the shell's base scroll margin matches it.
    expect(status.parentElement?.className).toContain('bottom-[calc(5.5rem+env(safe-area-inset-bottom))]');
    expect(status.parentElement?.className).not.toMatch(/short:bottom-/);
    expect(within(status).getByRole('button', { name: 'Dismiss' })).toBeEnabled();
    // While it is shown, the page reserves the card's height (72 px floor + 12 px gap without layout) as
    // clearance, so a focused control below it is never hidden.
    expect(document.documentElement.style.getPropertyValue('--notice-clearance')).toBe('84px');
    expect(screen.getByRole('main').querySelectorAll('li[data-item-id]')).toHaveLength(2);
    await userEvent.click(within(status).getByRole('button', { name: 'Dismiss' }));
    expect(notice.querySelector('[role="status"]')).toBeNull();
    expect(screen.queryByText('“Renew passport” is done.')).not.toBeInTheDocument();
    // The extra clearance goes away with the card, so a short page never keeps phantom space.
    expect(document.documentElement.style.getPropertyValue('--notice-clearance')).toBe('');
    // Dismiss retires the notice and hands focus back to the row control that produced it.
    await waitFor(() => expect(within(screen.getByRole('main')).getByRole('button', { name: 'Done: Renew passport' })).toHaveFocus());
    expect(screen.getByRole('main').querySelectorAll('li[data-item-id]')).toHaveLength(2);
    expect(requestsOf(fake.requests, 'POST', donePath)).toHaveLength(1);
  });

  it('shows previous completion labels in Czech', async () => {
    localStorage.setItem('tendo.locale', 'cs');
    installFakeServer({ ...routes, ...itemRoutes(base, []), [subjectList]: subjectPages });
    app();
    await screen.findByRole('heading', { name: 'Přehled' });
    await userEvent.click(await screen.findByRole('button', { name: 'Přidat položku' }));
    const form = await screen.findByRole('form', { name: 'Přidat položku' });
    await userEvent.click(within(form).getByRole('switch', { name: 'Opakovat' }));
    await userEvent.click(within(form).getByRole('button', { name: 'Zadat poslední dokončení' }));
    expect(within(form).getByLabelText('Datum posledního dokončení')).toBeVisible();
    expect(within(form).getByText('Zadejte skutečné datum dokončení. Tendo podle něj vypočítá, od kdy je potřeba položku znovu řešit.')).toBeVisible();
  });
});
