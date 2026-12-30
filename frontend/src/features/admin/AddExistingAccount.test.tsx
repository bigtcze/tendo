import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { components } from '../../../../api/generated/api';
import { App } from '../../app/App';
import { I18nProvider } from '../../i18n';
import { HOUSEHOLD_ID, household, installFakeServer, json, session, type RecordedRequest } from '../../test/fakeServer';
import { itemRoutes } from '../../test/fakeItems';
import { rowOf } from '../../test/accountRows';
import { accountPage, adminMembersRoutes } from '../../test/membersAdminRoutes';

type Account = components['schemas']['Account'];
const base = `/api/v1/households/${HOUSEHOLD_ID}`;
const ADD = `POST ${base}/accounts`;
const owner: Account = {
  userId: session().userId,
  login: 'anna',
  role: 'admin',
  signInMethods: { password: true, oidc: false },
  passwordReset: null,
};
const petr: Account = {
  userId: '0198a2f0-0000-7000-8000-000000000002',
  login: 'petr',
  role: 'member',
  signInMethods: { password: true, oidc: false },
  passwordReset: null,
};
const problem = (status: number, code: string) => json(status, { type: 'about:blank', title: 'x', status, code });

function renderMembers(overrides: Record<string, unknown> = {}) {
  const fake = installFakeServer(adminMembersRoutes(household, [owner], { ...itemRoutes(base, []), ...overrides }));
  window.history.replaceState(null, '', '/members');
  render(
    <I18nProvider>
      <App />
    </I18nProvider>,
  );
  return fake;
}
const addButton = () => screen.findByRole('button', { name: 'Add existing account' });
async function submit(login: string) {
  await userEvent.click(await addButton());
  const dialog = await screen.findByRole('dialog');
  await userEvent.type(within(dialog).getByRole('textbox', { name: 'Username' }), login);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add to household' }));
  return dialog;
}
const count = (requests: RecordedRequest[], method: string, path: string) =>
  requests.filter((request) => request.method === method && request.path === path).length;

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('adding an existing account on Members', () => {
  it('sends the exact username, then shows the new member and reads the household counts again', async () => {
    let listed = [owner];
    const fake = renderMembers({
      [`GET ${base}/accounts`]: () => accountPage(listed),
      [ADD]: () => {
        listed = [owner, petr];
        return json(201, petr, { ETag: '"1"' });
      },
    });
    await addButton();
    const householdReads = count(fake.requests, 'GET', base);
    await submit('  petr ');

    expect(await screen.findByText('petr was added to this household.')).toBeVisible();
    await waitFor(() => expect(rowOf('petr')).toHaveTextContent('Member'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(count(fake.requests, 'GET', base)).toBeGreaterThan(householdReads));
    const post = fake.requests.find((request) => request.method === 'POST');
    expect(JSON.parse(post!.body)).toEqual({ login: 'petr' });
  });

  it('says an account that is already a member was already there', async () => {
    renderMembers({ [ADD]: json(200, petr, { ETag: '"3"' }) });
    await submit('petr');
    expect(await screen.findByText('petr already belongs to this household.')).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each([
    [404, 'account_not_found', 'No account with this username can be added. Check the spelling.'],
    [409, 'already_member', 'petr is already a household administrator here.'],
    [429, 'rate_limited', 'Too many attempts. Try again later; it can take up to an hour.'],
    [503, 'unavailable', 'Couldn’t add the account. Try again.'],
  ])('keeps the dialog and the username on %i %s', async (status, code, message) => {
    renderMembers({ [ADD]: problem(status, code) });
    const dialog = await submit('petr');

    const field = within(dialog).getByRole('textbox', { name: 'Username' });
    await waitFor(() => expect(field).toHaveAccessibleDescription(expect.stringContaining(message)));
    expect(field).toHaveValue('petr');
    expect(field).toHaveFocus();
    // Typing again drops the refusal of the previous username.
    await userEvent.type(field, 'a');
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('is not offered while anyone can create an account, and says why', async () => {
    const fake = renderMembers({ 'GET /api/v1/auth/registration': json(200, { enabled: true }) });
    await waitFor(() => expect(rowOf('anna')).toBeVisible());
    await waitFor(() => expect(count(fake.requests, 'GET', '/api/v1/auth/registration')).toBe(1));
    expect(await screen.findByText(/while anyone can create an account.*Use an invitation link instead\./)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Add existing account' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create invitation link' })).toBeEnabled();
  });

  it('withdraws the action when the server says registration is open', async () => {
    renderMembers({ [ADD]: problem(409, 'direct_assignment_unavailable') });
    await submit('petr');
    expect(await screen.findByText(/Use an invitation link instead\./)).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add existing account' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create invitation link' })).toBeEnabled();
    // With its button gone, focus lands on the notice that says why, not on the document.
    await waitFor(() => expect(document.activeElement).toHaveTextContent('Use an invitation link instead.'));
  });

  it('leaves administration when the role was lost while the dialog was open', async () => {
    let lost = false;
    renderMembers({
      [`GET ${base}/accounts`]: () => (lost ? problem(403, 'admin_required') : accountPage([owner])),
      [`GET ${base}`]: () => json(200, lost ? { ...household, viewerRole: 'member' } : household),
      [ADD]: () => {
        lost = true;
        return problem(403, 'admin_required');
      },
    });
    await submit('petr');
    expect(await screen.findByText('You’re no longer a household administrator here.')).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add existing account' })).not.toBeInTheDocument();
  });

  it('returns to sign-in when the session has ended', async () => {
    renderMembers({ [ADD]: problem(401, 'unauthenticated') });
    await submit('petr');
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeVisible();
  });
});
