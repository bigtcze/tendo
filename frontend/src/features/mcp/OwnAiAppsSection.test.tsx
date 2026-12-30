import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { components } from '../../../../api/generated/api';
import { App } from '../../app/App';
import { I18nProvider } from '../../i18n';
import cs from '../../i18n/locales/cs.json' with { type: 'json' };
import { HOUSEHOLD_ID, household, installFakeServer, json, session, type RecordedRequest } from '../../test/fakeServer';
import { itemRoutes } from '../../test/fakeItems';
import { SignedInQueryProvider } from '../../lib/queryClient';
import { OwnAiAppsSection } from './OwnAiAppsSection';
import { isOwnAiAppsRelevant } from './useOwnAiApps';

type Permissions = components['schemas']['McpPersonalPermissions'];
type Permission = Permissions['read'];
type Update = components['schemas']['McpPersonalPermissionsUpdate'];

const USER_ID = '0198a2f0-0000-7000-8000-000000000001';
const OTHER_ID = '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b62';
const path = '/api/v1/mcp/permissions';
const READ = `GET ${path}`;
const SAVE = `PUT ${path}`;

/** One permission as the server reports it: the most specific explicit value wins. */
function permission(change: Partial<Pick<Permission, 'personal' | 'household' | 'instance'>> = {}): Permission {
  const { personal = 'inherit', household: home = 'inherit', instance = 'allow' } = change;
  if (personal !== 'inherit') return { personal, household: home, instance, effective: personal, source: 'personal' };
  if (home !== 'inherit') return { personal, household: home, instance, effective: home, source: 'household' };
  return { personal, household: home, instance, effective: instance, source: 'instance' };
}
const permissions = (change: Partial<Permissions> = {}): Permissions => ({
  available: true, householdId: HOUSEHOLD_ID, read: permission(), write: permission(), ...change,
});
const answer = (body: Permissions, version: number) => json(200, body, { ETag: `"${version}"` });
const problem = (status: number, code?: string) => json(status, { type: 'about:blank', title: 'x', status, ...(code ? { code } : {}) });
/** The server's answer to a save: the stored values resolved over what the household and installation give. */
const stored = (req: RecordedRequest, base: Permissions = permissions()): Permissions => {
  const body = JSON.parse(req.body) as Update;
  return { ...base, read: permission({ ...base.read, personal: body.read }), write: permission({ ...base.write, personal: body.write }) };
};

const onSignedOut = vi.fn();
function renders(routes: Parameters<typeof installFakeServer>[0], householdId: string | null = HOUSEHOLD_ID) {
  const fake = installFakeServer(routes);
  const view = render(<I18nProvider><SignedInQueryProvider><OwnAiAppsSection viewerId={USER_ID} householdId={householdId} onSignedOut={onSignedOut} /></SignedInQueryProvider></I18nProvider>);
  return { fake, view };
}
const heading = () => screen.findByRole('heading', { level: 2, name: 'AI apps' });
const group = (name: 'Read' | 'Change') => screen.getByRole('group', { name });
const choice = (name: 'Read' | 'Change', value: 'Inherit' | 'Allow' | 'Deny') => within(group(name)).getByRole('radio', { name: value });
const now = (name: 'Read' | 'Change') => group(name).querySelector('[data-permission-now]');
const saveButton = () => screen.getByRole('button', { name: 'Save' });
const saves = (fake: ReturnType<typeof installFakeServer>) => fake.requests.filter((r) => r.method === 'PUT');
const reads = (fake: ReturnType<typeof installFakeServer>) => fake.requests.filter((r) => r.method === 'GET' && r.path === path);
/** Lets a read run through fetch, the JSON and the settle, so "nothing shown" is an answer and not a pending one. */
async function settled() {
  for (let i = 0; i < 5; i += 1) await act(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));
}

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
  onSignedOut.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.removeItem('tendo.locale');
  window.history.replaceState(null, '', '/');
});

describe('own AI apps on Account', () => {
  it('shows nothing where AI apps cannot be used and the person has no own value', async () => {
    const { fake, view } = renders({ [READ]: answer(permissions({ available: false }), 1) });
    await waitFor(() => expect(reads(fake)).toHaveLength(1));
    await settled();
    expect(view.container).toBeEmptyDOMElement();
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  const denied = permission({ instance: 'deny' });
  it.each([
    ['available, nothing chosen', permissions(), true],
    ['available, but the installation denies both', permissions({ read: denied, write: denied }), true],
    ['unavailable, nothing chosen', permissions({ available: false }), false],
    ['unavailable, only the household has a value', permissions({ available: false, read: permission({ household: 'allow' }) }), false],
    ['unavailable, own Deny', permissions({ available: false, read: permission({ personal: 'deny' }) }), true],
    ['unavailable, own Allow', permissions({ available: false, write: permission({ personal: 'allow' }) }), true],
  ])('applies to the account when %s: %s', (_name, value, expected) => {
    expect(isOwnAiAppsRelevant(value)).toBe(expected);
  });

  it('hands a signed-out read to the app and shows nothing', async () => {
    const { view } = renders({ [READ]: problem(401, 'unauthenticated') });
    await waitFor(() => expect(onSignedOut).toHaveBeenCalledTimes(1));
    await settled();
    expect(view.container).toBeEmptyDOMElement();
  });

  it('says a refused read could not be loaded, without a retry', async () => {
    renders({ [READ]: problem(403, 'forbidden') });
    expect(await screen.findByText('Your AI app settings couldn’t be loaded.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('shows what applies, who decides it and the own choice for each permission in plain words', async () => {
    const { fake } = renders({
      [READ]: answer(permissions({ read: permission({ household: 'deny' }), write: permission({ personal: 'allow', instance: 'deny' }) }), 3),
    });
    const title = await heading();
    expect(title.closest('section')).toHaveAttribute('aria-labelledby', title.id);
    expect(reads(fake)[0]!.query.getAll('householdId')).toEqual([HOUSEHOLD_ID]);
    expect(screen.getByText(/Your choices apply in all your households/)).toBeVisible();
    expect(now('Read')).toHaveTextContent('Not allowed. From the household setting.');
    expect(now('Change')).toHaveTextContent('Allowed. From your own choice.');
    expect(group('Read')).toHaveAccessibleDescription(/View households.*Not allowed\. From the household setting\./);
    expect(choice('Read', 'Inherit')).toBeChecked();
    expect(choice('Read', 'Inherit')).toHaveAccessibleDescription('Follows each household. Here that means not allowed.');
    expect(choice('Change', 'Allow')).toBeChecked();
    expect(choice('Change', 'Allow')).toHaveAccessibleDescription('Allowed in all your households.');
    expect(choice('Change', 'Deny')).toHaveAccessibleDescription('Not allowed in any of your households.');
    expect(choice('Change', 'Inherit')).toHaveAccessibleDescription('Follows each household. Here that means not allowed.');
    // The old switch and checkboxes are gone: denying both permissions is how every app is stopped.
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('region', { name: 'AI apps' })).not.toHaveTextContent(/tendo:|scope|polic|MCP|override|maximum|ETag/i);
  });

  it('leaves the household out of the request and the words when the person has none', async () => {
    const { fake } = renders({ [READ]: answer(permissions({ householdId: null, write: permission({ instance: 'deny' }) }), 1) }, null);
    await heading();
    expect(reads(fake)[0]!.query.has('householdId')).toBe(false);
    expect(now('Change')).toHaveTextContent('Not allowed. From the default for your account.');
    expect(choice('Read', 'Inherit')).toHaveAccessibleDescription('Follows the default for your account, which allows this.');
    expect(choice('Change', 'Inherit')).toHaveAccessibleDescription('Follows the default for your account, which doesn’t allow this.');
    expect(screen.queryByText(/Showing what applies in/)).toBeNull();
  });

  it('says AI apps are unavailable while still letting the person change their own values', async () => {
    renders({ [READ]: answer(permissions({ available: false, read: permission({ personal: 'deny' }) }), 1) });
    await heading();
    expect(screen.getByText(/No app can use these permissions right now/)).toBeVisible();
    expect(choice('Read', 'Deny')).toBeChecked();
    expect(saveButton()).toBeEnabled();
  });

  it('saves both values with the version they were read at, and shows what the server answered', async () => {
    const { fake } = renders({ [READ]: answer(permissions(), 7), [SAVE]: (req) => answer(stored(req), 8) });
    await heading();
    await userEvent.click(choice('Change', 'Deny'));
    // Nothing is sent, and nothing claims to apply, before Save.
    expect(saves(fake)).toHaveLength(0);
    expect(now('Change')).toHaveTextContent('Allowed. From the default for your account.');
    await userEvent.click(saveButton());
    expect(await screen.findByText('Your AI app settings have been saved.')).toBeVisible();
    const [request] = saves(fake);
    expect(request!.headers.get('If-Match')).toBe('"7"');
    expect(request!.query.getAll('householdId')).toEqual([HOUSEHOLD_ID]);
    expect(JSON.parse(request!.body)).toEqual({ read: 'inherit', write: 'deny' });
    expect(now('Change')).toHaveTextContent('Not allowed. From your own choice.');

    // Denying both stops every app; the next save names the version the server just answered with.
    await userEvent.click(choice('Read', 'Deny'));
    await userEvent.click(saveButton());
    await waitFor(() => expect(saves(fake)).toHaveLength(2));
    expect(saves(fake)[1]!.headers.get('If-Match')).toBe('"8"');
    expect(JSON.parse(saves(fake)[1]!.body)).toEqual({ read: 'deny', write: 'deny' });
  });

  it('stays on screen after a save that makes it one the page would not show on arrival', async () => {
    const off = permissions({ available: false, read: permission({ personal: 'deny' }) });
    renders({ [READ]: answer(off, 2), [SAVE]: (req) => answer(stored(req, off), 3) });
    await heading();
    await userEvent.click(choice('Read', 'Inherit'));
    await userEvent.click(saveButton());
    expect(await screen.findByText('Your AI app settings have been saved.')).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: 'AI apps' })).toBeVisible();
    expect(choice('Read', 'Inherit')).toBeChecked();
  });

  it('reads again after someone else saved in between, and says so', async () => {
    let version = 1;
    const { fake } = renders({
      [READ]: () => answer(permissions(version === 1 ? {} : { read: permission({ personal: 'deny' }) }), version),
      [SAVE]: () => { version = 2; return problem(412, 'precondition_failed'); },
    });
    await heading();
    await userEvent.click(choice('Change', 'Allow'));
    await userEvent.click(saveButton());
    expect(await screen.findByText(/changed elsewhere/)).toBeVisible();
    expect(reads(fake)).toHaveLength(2);
    expect(choice('Read', 'Deny')).toBeChecked();
    expect(choice('Change', 'Inherit')).toBeChecked();
  });

  it('says a save refused for coming too often changed nothing, and keeps the edit', async () => {
    renders({ [READ]: answer(permissions(), 1), [SAVE]: problem(429, 'rate_limited') });
    await heading();
    await userEvent.click(choice('Change', 'Deny'));
    await userEvent.click(saveButton());
    expect(await screen.findByText('Too many save attempts. Nothing was changed. Try again in a minute.')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('Too many save attempts.');
    expect(choice('Change', 'Deny')).toBeChecked();
    expect(saveButton()).toBeEnabled();
  });

  it('answers an unanswered save with the retryable message, and a refused one with its own', async () => {
    let next = problem(503, 'unavailable');
    renders({ [READ]: answer(permissions(), 1), [SAVE]: () => next.clone() });
    await heading();
    await userEvent.click(saveButton());
    expect(await screen.findByText('The settings couldn’t be saved. Try again in a moment.')).toBeVisible();
    for (const refused of [problem(422, 'invalid_value'), problem(403, 'forbidden')]) {
      next = refused;
      await userEvent.click(saveButton());
      expect(await screen.findByText('The settings couldn’t be saved, and nothing was changed.')).toBeVisible();
    }
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it('hands a signed-out save to the app', async () => {
    renders({ [READ]: answer(permissions(), 1), [SAVE]: problem(401, 'unauthenticated') });
    await heading();
    await userEvent.click(saveButton());
    await waitFor(() => expect(onSignedOut).toHaveBeenCalledTimes(1));
  });

  it('sends one save however quickly Save is pressed twice', async () => {
    let release!: (response: Response) => void;
    const { fake } = renders({
      [READ]: answer(permissions(), 1),
      [SAVE]: () => new Promise<Response>((resolve) => { release = resolve; }),
    });
    await heading();
    const form = saveButton().closest('form')!;
    act(() => { form.requestSubmit(); form.requestSubmit(); });
    await waitFor(() => expect(saves(fake)).toHaveLength(1));
    await act(async () => { release(answer(permissions(), 2)); });
    expect(await screen.findByText('Your AI app settings have been saved.')).toBeVisible();
    expect(saves(fake)).toHaveLength(1);
  });

  it('offers a retry when the settings could not be read, and shows them once they can', async () => {
    let failing = true;
    renders({ [READ]: () => (failing ? problem(503, 'unavailable') : answer(permissions(), 1)) });
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.getByText('Your AI app settings couldn’t be loaded. Try again in a moment.')).toBeVisible();
    failing = false;
    await userEvent.click(retry);
    // The heading stays, so the section never empties under the reader while it reads again.
    expect(screen.getByRole('heading', { level: 2, name: 'AI apps' })).toBeVisible();
    expect(await screen.findByRole('group', { name: 'Read' })).toBeVisible();
  });

  it('reads again for the household the person switches to, and names it', async () => {
    const other = { ...household, id: OTHER_ID, name: 'Chalupa' };
    const fake = installFakeServer({
      'GET /api/v1/session': json(200, session()),
      'PATCH /api/v1/session': json(200, { ...session(), defaultHouseholdId: OTHER_ID }),
      'GET /api/v1/households': json(200, { items: [household, other], nextCursor: null }),
      [`GET /api/v1/households/${HOUSEHOLD_ID}`]: json(200, household),
      [`GET /api/v1/households/${OTHER_ID}`]: json(200, other),
      ...itemRoutes(`/api/v1/households/${HOUSEHOLD_ID}`, []),
      ...itemRoutes(`/api/v1/households/${OTHER_ID}`, []),
      'GET /api/v1/mcp/grants': json(200, { items: [], nextCursor: null }),
      [READ]: (req) => (req.query.get('householdId') === OTHER_ID
        ? answer(permissions({ householdId: OTHER_ID, read: permission({ household: 'deny' }) }), 1)
        : answer(permissions(), 1)),
    });
    window.history.replaceState(null, '', '/account');
    render(<I18nProvider><App /></I18nProvider>);
    expect(await screen.findByText(`Showing what applies in ${household.name}.`)).toBeVisible();
    expect(now('Read')).toHaveTextContent('Allowed. From the default for your account.');

    await userEvent.click(screen.getByRole('button', { name: `Household: ${household.name}` }));
    await userEvent.click(await screen.findByRole('button', { name: /Chalupa/ }));
    await waitFor(() => expect(window.location.pathname).toBe('/'));
    await userEvent.click((await screen.findAllByRole('link', { name: /Account/ }))[0]!);

    expect(await screen.findByText('Showing what applies in Chalupa.')).toBeVisible();
    await waitFor(() => expect(now('Read')).toHaveTextContent('Not allowed. From the household setting.'));
    expect(reads(fake).at(-1)!.query.getAll('householdId')).toEqual([OTHER_ID]);
  });

  it('speaks Czech', async () => {
    localStorage.setItem('tendo.locale', 'cs');
    renders({ [READ]: answer(permissions({ write: permission({ instance: 'deny' }) }), 1) });
    const title = await screen.findByRole('heading', { level: 2, name: cs['ownAiApps.title'] });
    const section = within(title.closest('section')!);
    const change = section.getByRole('group', { name: cs['aiApps.access.write'] });
    expect(within(change).getByRole('radio', { name: cs['aiApps.permission.inherit'] })).toBeChecked();
    expect(change.querySelector('[data-permission-now]')).toHaveTextContent(
      `${cs['aiApps.permission.denied']} ${cs['ownAiApps.source.instance']}`,
    );
  });
});
