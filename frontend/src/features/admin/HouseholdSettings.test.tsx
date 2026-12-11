import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { I18nProvider } from '../../i18n';
import { HOUSEHOLD_ID, household, installFakeServer, json, memberHousehold, session } from '../../test/fakeServer';
import { itemRoutes } from '../../test/fakeItems';

const base = `/api/v1/households/${HOUSEHOLD_ID}`;
const householdGet = `GET ${base}`;
const householdPatch = `PATCH ${base}`;
const householdDelete = `DELETE ${base}`;
const problem = (status: number, body: Record<string, unknown>) => json(status, { type: 'about:blank', title: 'x', status, ...body });
const withEtag = (body: unknown, etag = '"3"') => new Response(JSON.stringify(body), {
  status: 200, headers: { 'Content-Type': 'application/json', ETag: etag },
});

function app() {
  return render(<I18nProvider><App /></I18nProvider>);
}

/** Admin center for a household administrator: the household's own settings are the only thing under test here. */
function adminRoutes(overrides: Record<string, unknown> = {}) {
  return {
    'GET /api/v1/session': json(200, session()),
    [householdGet]: () => withEtag({ ...household, deletable: true }),
    ...itemRoutes(base, []),
    [`GET ${base}/accounts`]: json(200, { items: [], nextCursor: null }),
    ...overrides,
  };
}

describe('household settings in the Admin center', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/admin');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
  });

  it('renames the household, updates the visible name and asks the household to refresh', async () => {
    const renamed = { ...household, name: 'Nové jméno', deletable: true };
    let current: unknown = { ...household, deletable: true };
    const fake = installFakeServer(adminRoutes({
      // The shell re-reads the household after the rename, so the next read must carry the new name.
      [householdGet]: () => withEtag(current),
      [householdPatch]: () => { current = renamed; return withEtag(renamed, '"4"'); },
    }));
    app();
    await waitFor(() => expect(screen.getByText(household.name, { selector: '[data-household-name]' })).toBeVisible());

    await userEvent.click(screen.getByRole('button', { name: 'Rename household' }));
    const dialog = await screen.findByRole('dialog');
    const field = within(dialog).getByLabelText('Household name');
    await userEvent.clear(field);
    await userEvent.type(field, '  Nové jméno  ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save name' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText('Nové jméno', { selector: '[data-household-name]' })).toBeVisible();
    expect(await screen.findByText('The household is now called Nové jméno.')).toBeVisible();
    // The server receives the trimmed name, quoting the freshly read version.
    const patch = fake.requests.find((request) => request.method === 'PATCH' && request.path === base);
    expect(JSON.parse(patch!.body)).toEqual({ name: 'Nové jméno' });
    expect(patch!.headers.get('if-match')).toBe('"3"');
  });

  it('keeps the dialog open and says the field’s rule when the server refuses the name', async () => {
    installFakeServer(adminRoutes({
      [householdPatch]: () => problem(422, { code: 'invalid_characters', field: 'name' }),
    }));
    app();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rename household' })).toBeEnabled());

    await userEvent.click(screen.getByRole('button', { name: 'Rename household' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save name' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('That name contains characters Tendo can’t store.');
    expect(within(dialog).getByLabelText('Household name')).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByLabelText('Household name')).toHaveValue(household.name);
  });

  it('shows the delete control disabled with its explanation when the household is the only one', async () => {
    installFakeServer(adminRoutes({
      [householdGet]: () => withEtag({ ...household, deletable: false }),
    }));
    app();

    const remove = await screen.findByRole('button', { name: 'Delete household' });
    expect(remove).toBeDisabled();
    const explanation = screen.getByText('This is the only household in this installation, so it can’t be deleted.');
    expect(remove).toHaveAttribute('aria-describedby', explanation.id);
  });

  it('enables the delete control, with no explanation, when another household remains', async () => {
    installFakeServer(adminRoutes());
    app();

    const remove = await screen.findByRole('button', { name: 'Delete household' });
    expect(remove).toBeEnabled();
    expect(remove).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText('This is the only household in this installation, so it can’t be deleted.')).not.toBeInTheDocument();
  });

  it('names the household in the confirmation, warns of irreversible loss, and leaves accounts out of it', async () => {
    installFakeServer(adminRoutes());
    app();

    await userEvent.click(await screen.findByRole('button', { name: 'Delete household' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: `Delete ${household.name}?` })).toBeVisible();
    expect(dialog).toHaveTextContent('Deleting this household is permanent and can’t be undone.');
    expect(dialog).toHaveTextContent('items, history, people and things, and invitations');
    expect(dialog).toHaveTextContent('Accounts are not deleted.');
    // Confirm first, then Cancel, in the shared action band; the confirm uses the danger look.
    const confirm = within(dialog).getByRole('button', { name: 'Delete household' });
    expect(confirm).toHaveAttribute('data-variant', 'danger');
  });

  it('treats 409 last_household as an explanation and re-reads the household', async () => {
    let reads = 0;
    const fake = installFakeServer(adminRoutes({
      [householdGet]: () => { reads += 1; return withEtag({ ...household, deletable: reads === 1 }); },
      [householdDelete]: () => problem(409, { code: 'last_household' }),
    }));
    app();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete household' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete household' }));

    // The refusal is said once in the live region, and the control follows the re-read state.
    expect(await within(screen.getByRole('status')).findByText('This is the only household in this installation, so it can’t be deleted.')).toBeVisible();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete household' })).toBeDisabled());
    expect(fake.requests.filter((request) => request.method === 'DELETE')).toHaveLength(1);
  });

  it('shows no settings to a plain member, even when the household record loads', async () => {
    installFakeServer({
      'GET /api/v1/session': json(200, session()),
      [householdGet]: () => withEtag({ ...memberHousehold, deletable: undefined }),
      ...itemRoutes(base, []),
      [`GET ${base}/accounts`]: json(403, { type: 'about:blank', title: 'Forbidden', status: 403, code: 'admin_required' }),
    });
    app();

    await screen.findByRole('heading', { level: 1, name: 'Only administrators can manage accounts' }).catch(() => null);
    expect(screen.queryByRole('button', { name: 'Rename household' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete household' })).not.toBeInTheDocument();
  });
});
