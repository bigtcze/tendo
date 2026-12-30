import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { I18nProvider } from '../../i18n';
import { HOUSEHOLD_ID, household, installFakeServer, json, memberHousehold, session } from '../../test/fakeServer';
import { itemRoutes } from '../../test/fakeItems';
import { adminMembersRoutes, memberPage, membersOf } from '../../test/membersAdminRoutes';
import type { components } from '../../../../api/generated/api';

type Account = components['schemas']['Account'];
const base = `/api/v1/households/${HOUSEHOLD_ID}`;
const householdGet = `GET ${base}`;
const householdPatch = `PATCH ${base}`;
const householdDelete = `DELETE ${base}`;
const owner: Account = { userId: session().userId, login: 'anna', role: 'admin', signInMethods: { password: true, oidc: false }, passwordReset: null };
const problem = (status: number, body: Record<string, unknown>) => json(status, { type: 'about:blank', title: 'x', status, ...body });
const withEtag = (body: unknown, etag = '"3"') => new Response(JSON.stringify(body), {
  status: 200, headers: { 'Content-Type': 'application/json', ETag: etag },
});

function app() {
  return render(<I18nProvider><App /></I18nProvider>);
}

/**
 * The Members page as a household administrator, where the household's own settings sit under the accounts. The
 * settings are the only thing under test here, so the household record and the item fixtures are the only extras.
 */
function adminRoutes(overrides: Record<string, unknown> = {}) {
  return adminMembersRoutes(household, [owner], {
    [householdGet]: () => withEtag({ ...household, deletable: true }),
    ...itemRoutes(base, []),
    ...overrides,
  });
}

describe('household settings on the Members admin view', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/members');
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

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The name contains unsupported characters. Use plain text.');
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
    expect(dialog).toHaveTextContent('This permanently deletes the household');
    expect(dialog).toHaveTextContent('items, history, people and things, and invitations');
    expect(dialog).toHaveTextContent('Members keep their accounts, sign-in methods and access to other households.');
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

  it('changes the time zone, shows the saved zone, and says so once', async () => {
    const changed = { ...household, timezone: 'America/New_York', deletable: true };
    let current: unknown = { ...household, deletable: true };
    const fake = installFakeServer(adminRoutes({
      [householdGet]: () => withEtag(current),
      [householdPatch]: () => { current = changed; return withEtag(changed, '"4"'); },
    }));
    app();
    await waitFor(() => expect(screen.getByText(/^Prague · /, { selector: '[data-household-timezone]' })).toBeVisible());

    await userEvent.click(screen.getByRole('button', { name: 'Change time zone' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.selectOptions(within(dialog).getByLabelText('Household time zone'), 'America/New_York');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save time zone' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText(/^New York · /, { selector: '[data-household-timezone]' })).toBeVisible();
    expect(await screen.findByText(/^The household time zone is now New York · /)).toBeVisible();
    // Only the zone is sent, quoting the freshly read version; the name is not part of the request.
    const patch = fake.requests.find((request) => request.method === 'PATCH' && request.path === base);
    expect(JSON.parse(patch!.body)).toEqual({ timezone: 'America/New_York' });
    expect(patch!.headers.get('if-match')).toBe('"3"');
  });

  it('keeps the zone dialog open and says the rule when the server refuses the zone', async () => {
    installFakeServer(adminRoutes({
      [householdPatch]: () => problem(422, { code: 'invalid_iana_timezone', field: 'timezone' }),
    }));
    app();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Change time zone' })).toBeEnabled());

    await userEvent.click(screen.getByRole('button', { name: 'Change time zone' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save time zone' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('That time zone is not available. Choose one from the list.');
    expect(within(dialog).getByLabelText('Household time zone')).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByLabelText('Household time zone')).toHaveValue('Europe/Prague');
  });

  it('shows no settings to a plain member, even when the household record loads', async () => {
    installFakeServer(adminMembersRoutes(memberHousehold, [{ ...owner, role: 'member' }], {
      [householdGet]: () => withEtag({ ...memberHousehold, deletable: undefined }),
      ...itemRoutes(base, []),
      // The members list says the viewer is a member, so the member view takes the page and no admin data loads.
      [`GET ${base}/members`]: memberPage(membersOf([{ ...owner, role: 'member' }])),
      [`GET ${base}/accounts`]: json(403, { type: 'about:blank', title: 'Forbidden', status: 403, code: 'admin_required' }),
    }));
    app();

    expect(await screen.findByRole('list', { name: 'Members' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Rename household' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete household' })).not.toBeInTheDocument();
  });
});
