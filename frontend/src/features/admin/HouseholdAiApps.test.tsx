import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { components } from '../../../../api/generated/api';
import { App } from '../../app/App';
import { I18nProvider } from '../../i18n';
import cs from '../../i18n/locales/cs.json' with { type: 'json' };
import { HOUSEHOLD_ID, household, installFakeServer, json, memberHousehold, session, type RecordedRequest } from '../../test/fakeServer';
import { itemRoutes } from '../../test/fakeItems';
import { adminMembersRoutes, memberPage } from '../../test/membersAdminRoutes';

type Permissions = components['schemas']['HouseholdMcpPermissions'];
type Permission = Permissions['read'];
type Account = components['schemas']['Account'];

const base = `/api/v1/households/${HOUSEHOLD_ID}`;
const READ = `GET ${base}/mcp-permissions`;
const SAVE = `PUT ${base}/mcp-permissions`;
const owner: Account = {
  userId: session().userId,
  login: 'anna',
  role: 'admin',
  signInMethods: { password: true, oidc: false },
  passwordReset: null,
};
const problem = (status: number, code?: string) => json(status, { type: 'about:blank', title: 'x', status, ...(code ? { code } : {}) });
const permission = (value: Permission['value'] = 'inherit', instance: Permission['instance'] = 'allow'): Permission => ({
  value,
  instance,
  effective: value === 'inherit' ? instance : value,
});
const permissions = (change: Partial<Permissions> = {}): Permissions => ({ read: permission(), write: permission(), ...change });
const answer = (body: Permissions, version: number) => json(200, body, { ETag: `"${version}"` });

function renderMembers(overrides: Record<string, unknown> = {}) {
  const fake = installFakeServer(adminMembersRoutes(household, [owner], { ...itemRoutes(base, []), ...overrides }));
  render(
    <I18nProvider>
      <App />
    </I18nProvider>,
  );
  return fake;
}
const section = () => screen.findByRole('region', { name: 'AI apps' });
const group = (name: 'Read' | 'Change') => screen.getByRole('group', { name });
const choice = (name: 'Read' | 'Change', value: 'Inherit' | 'Allow' | 'Deny') => within(group(name)).getByRole('radio', { name: value });
const now = (name: 'Read' | 'Change') => group(name).querySelector('[data-permission-now]');
const saveButton = async () => within(await section()).findByRole('button', { name: 'Save' });
const saves = (fake: { requests: RecordedRequest[] }) => fake.requests.filter((r) => r.method === 'PUT');

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
  window.history.replaceState(null, '', '/members');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.removeItem('tendo.locale');
  window.history.replaceState(null, '', '/');
});

describe('household AI apps on the Members admin view', () => {
  it('shows what applies, who decides it and the household’s choice for each permission', async () => {
    renderMembers({ [READ]: answer(permissions({ read: permission('deny'), write: permission('inherit', 'deny') }), 2) });
    const region = await section();
    await within(region).findByRole('group', { name: 'Read' });
    expect(region).toHaveTextContent(`Choose what members’ AI apps may do in ${household.name}.`);
    expect(now('Read')).toHaveTextContent('Not allowed. From the household setting.');
    expect(now('Change')).toHaveTextContent('Not allowed. From the Tendo default.');
    expect(choice('Read', 'Deny')).toBeChecked();
    expect(choice('Change', 'Inherit')).toBeChecked();
    expect(choice('Read', 'Inherit')).toHaveAccessibleDescription(
      'Follows each member’s own default. The Tendo default allows this; individual accounts can be set differently.',
    );
    expect(choice('Change', 'Inherit')).toHaveAccessibleDescription(
      'Follows each member’s own default. The Tendo default doesn’t allow this; individual accounts can be set differently.',
    );
    expect(region).not.toHaveTextContent(/tendo:|scope|polic|MCP|maximum|ETag/i);
  });

  it('saves both values with the version they were read at, and shows what the server answered', async () => {
    const fake = renderMembers({
      [READ]: answer(permissions(), 1),
      [SAVE]: answer(permissions({ write: permission('allow') }), 2),
    });
    await userEvent.click(await saveButton());
    await userEvent.click(choice('Change', 'Allow'));
    await userEvent.click(await saveButton());
    // The page's one notice host says it and takes the focus the disabled Save button gave up.
    const saved = await screen.findByText('AI app settings saved for this household.');
    expect(screen.getByRole('status')).toContainElement(saved);
    await waitFor(() => expect(screen.getByRole('status')).toHaveFocus());
    const request = saves(fake).at(-1)!;
    expect(request.path).toBe(`${base}/mcp-permissions`);
    expect(JSON.parse(request.body)).toEqual({ read: 'inherit', write: 'allow' });
    expect(request.headers.get('If-Match')).toBe('"2"');
    expect(saves(fake)[0]!.headers.get('If-Match')).toBe('"1"');
    expect(now('Change')).toHaveTextContent('Allowed. From the household setting.');
  });

  it('reads again after another administrator saved in between, and says so', async () => {
    let version = 1;
    renderMembers({
      [READ]: () => answer(permissions(version === 1 ? {} : { read: permission('deny') }), version),
      [SAVE]: () => {
        version = 2;
        return problem(412, 'precondition_failed');
      },
    });
    await saveButton();
    await userEvent.click(choice('Change', 'Deny'));
    await userEvent.click(await saveButton());
    expect(await screen.findByText(/Someone else changed this household’s AI app settings/)).toBeVisible();
    expect(choice('Read', 'Deny')).toBeChecked();
    expect(choice('Change', 'Inherit')).toBeChecked();
  });

  it('says a failed save beside the button and keeps the edit', async () => {
    renderMembers({ [READ]: answer(permissions(), 1), [SAVE]: problem(503, 'unavailable') });
    await saveButton();
    await userEvent.click(choice('Change', 'Deny'));
    await userEvent.click(await saveButton());
    const failed = await screen.findByText('The settings couldn’t be saved. Try again in a moment.');
    expect(within(await section()).getByRole('alert')).toContainElement(failed);
    expect(choice('Change', 'Deny')).toBeChecked();
  });

  it('ends administration when the server says the viewer is no longer an administrator', async () => {
    let member = false;
    renderMembers({
      [`GET ${base}`]: () => json(200, member ? memberHousehold : household),
      [`GET ${base}/members`]: () => memberPage([{ userId: owner.userId, login: owner.login, role: member ? 'member' : 'admin' }]),
      [READ]: answer(permissions(), 1),
      [SAVE]: () => {
        member = true;
        return problem(403, 'admin_required');
      },
    });
    await userEvent.click(await saveButton());
    await waitFor(() => expect(screen.queryByRole('region', { name: 'AI apps' })).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Rename household' })).not.toBeInTheDocument();
  });

  it('offers a retry when the settings could not be read, without hiding the rest of the page', async () => {
    let failing = true;
    renderMembers({ [READ]: () => (failing ? problem(503, 'unavailable') : answer(permissions(), 1)) });
    const region = await section();
    expect(await within(region).findByText('This household’s AI app settings couldn’t be loaded. Try again in a moment.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Rename household' })).toBeVisible();
    failing = false;
    await userEvent.click(within(region).getByRole('button', { name: 'Try again' }));
    expect(await within(region).findByRole('group', { name: 'Read' })).toBeVisible();
  });

  it('gives a member no controls and reads nothing for them', async () => {
    const fake = installFakeServer(
      adminMembersRoutes(memberHousehold, [], {
        [`GET ${base}/members`]: memberPage([{ userId: owner.userId, login: owner.login, role: 'member' }]),
        [`GET ${base}/accounts`]: problem(403, 'admin_required'),
        ...itemRoutes(base, []),
      }),
    );
    render(
      <I18nProvider>
        <App />
      </I18nProvider>,
    );
    await screen.findByText(owner.login, { selector: 'li *' });
    expect(screen.queryByRole('region', { name: 'AI apps' })).not.toBeInTheDocument();
    expect(fake.requests.filter((r) => r.path.endsWith('/mcp-permissions'))).toHaveLength(0);
  });

  it('speaks Czech', async () => {
    localStorage.setItem('tendo.locale', 'cs');
    renderMembers({ [READ]: answer(permissions(), 1) });
    const region = await screen.findByRole('region', { name: cs['aiApps.title'] });
    const read = await within(region).findByRole('group', { name: cs['aiApps.access.read'] });
    expect(within(read).getByRole('radio', { name: cs['aiApps.permission.inherit'] })).toBeChecked();
    expect(region).toHaveTextContent(`${cs['aiApps.permission.allowed']} ${cs['aiApps.permission.source.instance']}`);
  });
});
