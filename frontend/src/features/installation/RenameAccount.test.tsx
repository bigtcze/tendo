import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { I18nProvider } from '../../i18n';
import { HOUSEHOLD_ID, household, instanceAdminSession, installFakeServer, json, session } from '../../test/fakeServer';
import { itemRoutes } from '../../test/fakeItems';
import type { components } from '../../../../api/generated/api';

type DirectoryAccount = components['schemas']['DirectoryAccount'];

const base = `/api/v1/households/${HOUSEHOLD_ID}`;
const directoryPath = 'GET /api/v1/admin/accounts';
const renamePath = 'PATCH /api/v1/admin/accounts/0198a2f0-0000-7000-8000-000000000002';
const problem = (status: number, code?: string, field?: string) =>
  json(status, { type: 'about:blank', title: 'x', status, ...(code ? { code } : {}), ...(field ? { field } : {}) });

const anna: DirectoryAccount = { userId: session().userId, login: 'anna', loginRenameable: true };
const petr: DirectoryAccount = { userId: '0198a2f0-0000-7000-8000-000000000002', login: 'petr', loginRenameable: true };
const jana: DirectoryAccount = { userId: '0198a2f0-0000-7000-8000-000000000003', login: 'jana', loginRenameable: false };

function renderAt(routes: Parameters<typeof installFakeServer>[0], viewer = instanceAdminSession()) {
  const fake = installFakeServer({
    'GET /api/v1/session': json(200, viewer),
    [`GET ${base}`]: json(200, household),
    ...itemRoutes(base, []),
    ...routes,
  });
  window.history.replaceState(null, '', '/admin/accounts');
  render(
    <I18nProvider>
      <App />
    </I18nProvider>,
  );
  return fake;
}

const logins = () => [...screen.getByRole('main').querySelectorAll('[data-install-login]')].map((node) => node.textContent);
const renames = (fake: ReturnType<typeof installFakeServer>) =>
  fake.requests.filter((request) => request.method === 'PATCH' && request.path.startsWith('/api/v1/admin/accounts/'));
const directoryReads = (fake: ReturnType<typeof installFakeServer>) =>
  fake.requests.filter((request) => request.method === 'GET' && request.path === '/api/v1/admin/accounts').length;
const renameTrigger = (login: string) => screen.getByRole('button', { name: `Change username: ${login}` });

/** Opens the rename dialog through the row's own action and returns its username field. */
async function openFor(login: string) {
  await userEvent.click(renameTrigger(login));
  const dialog = await screen.findByRole('dialog');
  return { dialog, field: within(dialog).getByLabelText('New username') };
}
const submitButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: 'Change username' });

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.removeItem('tendo.locale');
});

describe('renaming an installation account login', () => {
  it('offers the rename only on renameable rows, and starts with the current login', async () => {
    renderAt({ [directoryPath]: json(200, { items: [anna, petr, jana], nextCursor: null }) });
    await waitFor(() => expect(logins()).toEqual(['anna', 'petr', 'jana']));

    expect(renameTrigger('petr')).toBeEnabled();
    expect(renameTrigger('anna')).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Change username: jana' })).not.toBeInTheDocument();

    const { dialog, field } = await openFor('petr');
    expect(dialog).toHaveTextContent('Change petr’s username?');
    expect(field).toHaveValue('petr');
    expect(field).toHaveAttribute('autocapitalize', 'none');
    // Nothing is sent until the reader changes the login.
    expect(submitButton(dialog)).toBeDisabled();
  });

  it('renames only the login, keeps the account in the list, and reads the list again', async () => {
    let reads = 0;
    const fake = renderAt({
      [directoryPath]: () => json(200, { items: ++reads === 1 ? [anna, petr] : [anna, { ...petr, login: 'petra' }], nextCursor: null }),
      [renamePath]: json(200, { userId: petr.userId, login: 'petra' }),
    });
    await waitFor(() => expect(logins()).toEqual(['anna', 'petr']));
    const { dialog, field } = await openFor('petr');

    await userEvent.clear(field);
    await userEvent.type(field, 'petra');
    await userEvent.click(submitButton(dialog));

    expect(await screen.findByText('petra is now this account’s username.')).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const [request] = renames(fake);
    expect(JSON.parse(request.body)).toEqual({ login: 'petra', currentLogin: 'petr' });
    await waitFor(() => expect(logins()).toEqual(['anna', 'petra']));
    expect(reads).toBe(2);
  });

  it('keeps the dialog and what was typed when the new login is taken', async () => {
    const fake = renderAt({
      [directoryPath]: json(200, { items: [anna, petr], nextCursor: null }),
      [renamePath]: problem(409, 'login_unavailable'),
    });
    await waitFor(() => expect(logins()).toEqual(['anna', 'petr']));
    const { dialog, field } = await openFor('petr');
    await userEvent.clear(field);
    await userEvent.type(field, 'anna');

    await userEvent.click(submitButton(dialog));
    expect(await within(dialog).findByText('Another account already uses this username.')).toBeVisible();
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveValue('anna');
    expect(directoryReads(fake)).toBe(1);

    // Typing corrects the answer about the field.
    await userEvent.type(field, 'x');
    expect(field).toHaveAttribute('aria-invalid', 'false');
  });

  it('answers an invalid login on the field it is about', async () => {
    renderAt({
      [directoryPath]: json(200, { items: [petr], nextCursor: null }),
      [renamePath]: problem(422, 'invalid_format', 'login'),
    });
    await waitFor(() => expect(logins()).toEqual(['petr']));
    const { dialog, field } = await openFor('petr');
    await userEvent.clear(field);
    await userEvent.type(field, 'P');

    await userEvent.click(submitButton(dialog));
    expect(
      await within(dialog).findByText(
        '3 to 64 characters: lowercase letters a–z without accents, digits, dots, hyphens or underscores. Start with a letter or digit.',
      ),
    ).toBeVisible();
    await waitFor(() => expect(field).toHaveFocus());
  });

  it('closes and refreshes when the stored login moved on since the list was read', async () => {
    let reads = 0;
    renderAt({
      [directoryPath]: () => json(200, { items: ++reads === 1 ? [petr] : [{ ...petr, login: 'petra' }], nextCursor: null }),
      [renamePath]: problem(409, 'login_changed'),
    });
    await waitFor(() => expect(logins()).toEqual(['petr']));
    const { dialog, field } = await openFor('petr');
    await userEvent.clear(field);
    await userEvent.type(field, 'pavel');

    await userEvent.click(submitButton(dialog));
    expect(
      await screen.findByText('That account’s username has changed since the list was read. The list has been refreshed.'),
    ).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(logins()).toEqual(['petra']));
    expect(reads).toBe(2);
  });

  it('closes and refreshes when the account has a Tendo password, since retrying cannot succeed', async () => {
    const fake = renderAt({
      [directoryPath]: json(200, { items: [petr], nextCursor: null }),
      [renamePath]: problem(409, 'login_not_renameable'),
    });
    await waitFor(() => expect(logins()).toEqual(['petr']));
    const { dialog, field } = await openFor('petr');
    await userEvent.clear(field);
    await userEvent.type(field, 'pavel');

    await userEvent.click(submitButton(dialog));
    expect(
      await screen.findByText('That account has a Tendo password, so its username can’t be changed here. The list has been refreshed.'),
    ).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(renames(fake)).toHaveLength(1);
    expect(directoryReads(fake)).toBeGreaterThanOrEqual(2);
  });

  it('submits with Enter in the field and sends nothing while the login is unchanged', async () => {
    const fake = renderAt({
      [directoryPath]: json(200, { items: [petr], nextCursor: null }),
      [renamePath]: json(200, { userId: petr.userId, login: 'petra' }),
    });
    await waitFor(() => expect(logins()).toEqual(['petr']));
    const { dialog, field } = await openFor('petr');

    // Enter on the unchanged login is a no-op: nothing is sent.
    await userEvent.type(field, '{Enter}');
    expect(renames(fake)).toHaveLength(0);
    expect(dialog).toBeVisible();

    await userEvent.clear(field);
    await userEvent.type(field, 'petra{Enter}');
    expect(await screen.findByText('petra is now this account’s username.')).toBeVisible();
    expect(renames(fake)).toHaveLength(1);
  });

  it('keeps the field focusable and read-only while saving, and does not drop focus', async () => {
    let release: (value: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    renderAt({
      [directoryPath]: json(200, { items: [petr], nextCursor: null }),
      [renamePath]: () => pending,
    });
    await waitFor(() => expect(logins()).toEqual(['petr']));
    const { dialog, field } = await openFor('petr');
    await userEvent.clear(field);
    await userEvent.type(field, 'petra');
    await userEvent.click(submitButton(dialog));

    await waitFor(() => expect(field).toHaveAttribute('readonly'));
    expect(within(dialog).getByRole('button', { name: 'Saving…' })).toHaveAttribute('aria-disabled', 'true');
    release(json(200, { userId: petr.userId, login: 'petra' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows the username rule as a hint tied to the field, and the same rule on an invalid answer', async () => {
    renderAt({
      [directoryPath]: json(200, { items: [petr], nextCursor: null }),
      [renamePath]: problem(422, 'invalid_format', 'login'),
    });
    await waitFor(() => expect(logins()).toEqual(['petr']));
    const { dialog, field } = await openFor('petr');
    const rule =
      '3 to 64 characters: lowercase letters a–z without accents, digits, dots, hyphens or underscores. Start with a letter or digit.';
    expect(field).toHaveAccessibleDescription(rule);
    await userEvent.clear(field);
    await userEvent.type(field, 'P');
    await userEvent.click(submitButton(dialog));
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(rule);
  });

  it('moves focus to the list heading when the renamed account no longer matches the search', async () => {
    renderAt({
      [directoryPath]: json(200, { items: [petr], nextCursor: null }),
      [renamePath]: json(200, { userId: petr.userId, login: 'pavel' }),
    });
    await waitFor(() => expect(logins()).toEqual(['petr']));
    // A search for petr: the rename to pavel takes the row out of the filtered list.
    const queryField = screen.getByLabelText('Username', { exact: true });
    await userEvent.type(queryField, 'petr');
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(logins()).toEqual(['petr']));

    const { field } = await openFor('petr');
    await userEvent.clear(field);
    await userEvent.type(field, 'pavel{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Accounts' })).toHaveFocus());
  });

  it('says the account is gone and refreshes the list when it no longer exists', async () => {
    let reads = 0;
    renderAt({
      [directoryPath]: () => json(200, { items: ++reads === 1 ? [petr] : [], nextCursor: null }),
      [renamePath]: problem(404),
    });
    await waitFor(() => expect(logins()).toEqual(['petr']));
    const { dialog, field } = await openFor('petr');
    await userEvent.clear(field);
    await userEvent.type(field, 'pavel');

    await userEvent.click(submitButton(dialog));
    expect(await screen.findByText('That account no longer exists. The list has been refreshed.')).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(logins()).toEqual([]));
  });

  it('asks the shell to read the viewer’s own session after renaming their own account', async () => {
    let sessionReads = 0;
    renderAt({
      'GET /api/v1/session': () => {
        sessionReads += 1;
        return json(200, sessionReads === 1 ? instanceAdminSession() : { ...instanceAdminSession(), login: 'anka' });
      },
      [directoryPath]: () => json(200, { items: [anna], nextCursor: null }),
      [`PATCH /api/v1/admin/accounts/${anna.userId}`]: json(200, { userId: anna.userId, login: 'anka' }),
    });
    await waitFor(() => expect(logins()).toEqual(['anna']));
    await userEvent.click(renameTrigger('anna'));
    const dialog = await screen.findByRole('dialog');
    const field = within(dialog).getByLabelText('New username');
    await userEvent.clear(field);
    await userEvent.type(field, 'anka');
    await userEvent.click(submitButton(dialog));

    expect(await screen.findByText('anka is now this account’s username.')).toBeVisible();
    await waitFor(() => expect(sessionReads).toBeGreaterThanOrEqual(2));
    // The shell's own account control names the login it shows, so it must now be the new one.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Account: anka' })).toBeInTheDocument());
  });
});
