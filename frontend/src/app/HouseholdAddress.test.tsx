import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { I18nProvider } from '../i18n';
import { HOUSEHOLD_ID, household, installFakeServer, json, session, type RecordedRequest } from '../test/fakeServer';
import { itemRoutes } from '../test/fakeItems';
import { App } from './App';

const OTHER_ID = '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b62';
const ITEM_ID = '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b70';
const otherHousehold = { ...household, id: OTHER_ID, name: 'Chalupa' };
const otherSession = { ...session(), defaultHouseholdId: OTHER_ID };
const item = {
  id: ITEM_ID, subjectId: 's-1', responsibleUserId: null, title: 'Renew passport', notes: null, attentionOn: null,
  recurrence: null, workflowState: 'open', attention: 'needs_attention', archived: false, done: false, lastCompletedOn: null,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
} as const;

type Routes = Parameters<typeof installFakeServer>[0];

/** The reader is a member of two households; the session names Veselí as the active one. */
function routes(overrides: Routes = {}): Routes {
  return {
    'GET /api/v1/session': json(200, session()),
    'PATCH /api/v1/session': json(200, otherSession),
    [`GET /api/v1/households/${HOUSEHOLD_ID}`]: json(200, household),
    [`GET /api/v1/households/${OTHER_ID}`]: json(200, otherHousehold),
    'GET /api/v1/households': json(200, { items: [household, otherHousehold], nextCursor: null }),
    [`GET /api/v1/households/${HOUSEHOLD_ID}/items/${ITEM_ID}`]: json(404),
    [`GET /api/v1/households/${OTHER_ID}/items/${ITEM_ID}`]: json(200, item, { ETag: '"1"' }),
    ...itemRoutes(`/api/v1/households/${HOUSEHOLD_ID}`, []),
    ...itemRoutes(`/api/v1/households/${OTHER_ID}`, [item]),
    ...overrides,
  };
}

const problem = (status: number) => json(status, { type: 'about:blank', title: 'x', status });
const patches = (requests: RecordedRequest[]) => requests.filter((request) => request.method === 'PATCH');
/** Requests that name the household the reader left behind. */
const readsOld = (requests: RecordedRequest[]) => requests.filter((request) => request.path.startsWith(`/api/v1/households/${HOUSEHOLD_ID}`));

function renderApp(strict = false) {
  const tree = <I18nProvider><App /></I18nProvider>;
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  localStorage.removeItem('tendo.locale');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('household link in a reminder email', () => {
  it('removes the parameter on Home when it names the current household, sending no switch (PATCH)', async () => {
    window.history.replaceState(null, '', `/?household=${HOUSEHOLD_ID}&x=1`);
    const fake = installFakeServer(routes());
    renderApp();
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    await waitFor(() => expect(window.location.search).toBe('?x=1'));
    expect(patches(fake.requests)).toHaveLength(0);
  });

  it('treats an upper-case household id in the link as the lower-case id the server uses', async () => {
    // Without lower-casing, the upper-case id never equals the server's id, so the gate would stay closed.
    window.history.replaceState(null, '', `/?household=${HOUSEHOLD_ID.toUpperCase()}`);
    const fake = installFakeServer(routes());
    renderApp();
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(patches(fake.requests)).toHaveLength(0);
  });

  it('switches to the named household once, keeps the path and drops the parameter', async () => {
    window.history.replaceState(null, '', `/items/${ITEM_ID}?household=${OTHER_ID}`);
    const fake = installFakeServer(routes());
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: 'Renew passport' })).toBeVisible();
    expect(window.location.pathname).toBe(`/items/${ITEM_ID}`);
    expect(window.location.search).toBe('');
    expect(patches(fake.requests)).toHaveLength(1);
    expect(JSON.parse(patches(fake.requests)[0]!.body)).toEqual({ defaultHouseholdId: OTHER_ID });
  });

  it('issues no household read for the old household before the switch is adopted', async () => {
    window.history.replaceState(null, '', `/?household=${OTHER_ID}`);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    onTestFinished(() => release());
    const fake = installFakeServer(routes({
      'PATCH /api/v1/session': async () => { await gate; return json(200, otherSession); },
    }));
    renderApp();
    await waitFor(() => expect(patches(fake.requests)).toHaveLength(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(readsOld(fake.requests), 'nothing reads the old household while the switch is out').toHaveLength(0);
    expect(screen.queryByRole('heading', { level: 1, name: 'Home' })).not.toBeInTheDocument();

    release();
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    expect(readsOld(fake.requests).filter((request) => request.method === 'GET')).toHaveLength(0);
  });

  it('sends exactly one switch per visit, also under StrictMode', async () => {
    window.history.replaceState(null, '', `/?household=${OTHER_ID}`);
    const fake = installFakeServer(routes());
    renderApp(true);
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(patches(fake.requests)).toHaveLength(1);
  });

  it('shows the item as not found when the household is gone, keeps the current household, and reveals nothing', async () => {
    window.history.replaceState(null, '', `/items/${ITEM_ID}?household=${OTHER_ID}`);
    const fake = installFakeServer(routes({
      'PATCH /api/v1/session': json(422, { type: 'about:blank', title: 'Unprocessable', status: 422, code: 'invalid_reference', field: 'defaultHouseholdId' }),
    }));
    renderApp();
    // The item detail's own gone state: the item is not in the household the reader is using.
    expect(await screen.findByRole('heading', { name: 'Item no longer available' })).toBeVisible();
    expect(window.location.search).toBe('');
    expect(window.location.pathname).toBe(`/items/${ITEM_ID}`);
    expect(document.body).not.toHaveTextContent('Chalupa');
    expect(patches(fake.requests)).toHaveLength(1);
  });

  it('sends a second switch on an in-app visit to a link the server refused, and clears the parameter again', async () => {
    window.history.replaceState(null, '', `/items/${ITEM_ID}?household=${OTHER_ID}`);
    const fake = installFakeServer(routes({
      'PATCH /api/v1/session': () => json(422, { type: 'about:blank', title: 'Unprocessable', status: 422, code: 'invalid_reference', field: 'defaultHouseholdId' }),
    }));
    renderApp();
    expect(await screen.findByRole('heading', { name: 'Item no longer available' })).toBeVisible();
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(patches(fake.requests)).toHaveLength(1);

    // The same link is followed again inside the app, in the same mount.
    act(() => {
      window.history.pushState(null, '', `/items/${ITEM_ID}?household=${OTHER_ID}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(patches(fake.requests)).toHaveLength(2));
    await waitFor(() => expect(window.location.search).toBe(''));
  });

  it('signs out when the switch is refused as signed out', async () => {
    window.history.replaceState(null, '', `/?household=${OTHER_ID}`);
    installFakeServer(routes({ 'PATCH /api/v1/session': problem(401) }));
    renderApp();
    expect(await screen.findByText('You were signed out. Sign in again to continue. Saved changes are kept.')).toBeVisible();
  });

  it('offers a retryable error on a network or server failure, and Try again repeats the switch', async () => {
    window.history.replaceState(null, '', `/?household=${OTHER_ID}`);
    let attempts = 0;
    const fake = installFakeServer(routes({
      'PATCH /api/v1/session': () => {
        attempts += 1;
        return attempts === 1 ? problem(503) : json(200, otherSession);
      },
    }));
    renderApp();
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    expect(window.location.search).toBe('');
    expect(patches(fake.requests)).toHaveLength(2);
  });

  it('replaces the parameterized entry, so no history entry keeps the parameter for Back', async () => {
    window.history.replaceState(null, '', `/?household=${OTHER_ID}`);
    const lengthBefore = window.history.length;
    installFakeServer(routes());
    renderApp();
    await screen.findByRole('heading', { level: 1, name: 'Home' });
    await waitFor(() => expect(window.location.search).toBe(''));
    // A replace adds no entry: the only one for this visit is the cleaned address.
    expect(window.history.length).toBe(lengthBefore);
  });

  it('ignores the parameter on every other route', async () => {
    window.history.replaceState(null, '', `/account?household=${OTHER_ID}`);
    const fake = installFakeServer(routes({ 'GET /api/v1/auth/oidc': json(200, { enabled: false }) }));
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: 'Account settings' })).toBeVisible();
    expect(patches(fake.requests)).toHaveLength(0);
    expect(window.location.search).toBe(`?household=${OTHER_ID}`);
  });
});
