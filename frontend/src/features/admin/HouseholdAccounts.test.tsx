import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { I18nProvider } from '../../i18n';
import { HOUSEHOLD_ID, household, installFakeServer, json, memberHousehold, session, type RecordedRequest } from '../../test/fakeServer';
import { itemRoutes } from '../../test/fakeItems';
import { accountPage, adminMembersRoutes, memberPage, membersOf } from '../../test/membersAdminRoutes';
import { chooseRowAction, menuTriggerOf, openMenu, rowAction, rowOf } from '../../test/accountRows';
import type { components } from '../../../../api/generated/api';

type Account = components['schemas']['Account'];
const base = `/api/v1/households/${HOUSEHOLD_ID}`;
const accountsPath = `GET ${base}/accounts`;
const accountPath = (userId: string) => `GET ${base}/accounts/${userId}`;
const changePath = (userId: string) => `PATCH ${base}/accounts/${userId}`;
const owner: Account = { userId: session().userId, login: 'anna', role: 'admin', signInMethods: { password: true, oidc: false }, passwordReset: null };
const petr: Account = { userId: '0198a2f0-0000-7000-8000-000000000002', login: 'petr', role: 'member', signInMethods: { password: false, oidc: true }, passwordReset: null };
const both: Account = { userId: '0198a2f0-0000-7000-8000-000000000003', login: 'jana', role: 'member', signInMethods: { password: true, oidc: true }, passwordReset: null };
const localMember: Account = { userId: '0198a2f0-0000-7000-8000-000000000004', login: 'marta', role: 'member', signInMethods: { password: true, oidc: false }, passwordReset: null };

const forbidden = () => json(403, { type: 'about:blank', title: 'Forbidden', status: 403, code: 'admin_required' });

/** Renders the app at the Members page, where an administrator manages the household's accounts. */
function app(path = '/members') {
  window.history.replaceState(null, '', path);
  return render(<I18nProvider><App /></I18nProvider>);
}
function nav() {
  return screen.getByRole('navigation', { name: 'Household navigation' });
}
/** The admin view's own heading on the Members page. */
const membersHeading = () => screen.findByRole('heading', { level: 1, name: 'Household members' });

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
  localStorage.removeItem('tendo.locale');
});

describe('Members admin view', () => {
  it('lists accounts with roles and sign-in methods for an administrator, with the Members entry in the rail', async () => {
    installFakeServer(adminMembersRoutes(household, [owner, petr, both], itemRoutes(base, [])));
    app('/');
    await waitFor(() => expect(within(nav()).getByRole('link', { name: 'Household members' })).toHaveAttribute('href', '/members'));
    await userEvent.click(within(nav()).getByRole('link', { name: 'Household members' }));
    expect(await membersHeading()).toHaveFocus();
    expect(window.location.pathname).toBe('/members');

    const main = screen.getByRole('main');
    const rows = await waitFor(() => {
      const found = main.querySelectorAll('li[data-account-id]');
      expect(found).toHaveLength(3);
      return found;
    });
    expect(rows[0]).toHaveTextContent('anna');
    expect(rows[0]).toHaveTextContent('(you)');
    expect(rows[0]).toHaveTextContent('Household administrator');
    expect(rows[0]).toHaveTextContent('Password');
    expect(rows[1]).toHaveTextContent('petr');
    expect(rows[1]).not.toHaveTextContent('(you)');
    expect(rows[1]).toHaveTextContent('Member');
    expect(rows[1]).toHaveTextContent('Single sign-on');
    expect(rows[2]).toHaveTextContent('Password and single sign-on');
    expect(await rowAction('petr', 'Make household administrator')).toHaveTextContent('Make household administrator');
    expect(within(rowOf('anna')).getByRole('button', { name: 'Actions for anna' })).toBeVisible();
    expect(main).toHaveTextContent('Household administrators manage members, invitations and household settings. Members use the household.');
  });

  it('promotes a member by reading a fresh version and quoting it exactly in the change, then updates the row', async () => {
    const promoted: Account = { ...petr, role: 'admin' };
    // Starts as the sole administrator, so the owner's demotion is disabled; the household re-read after the
    // accepted promotion says two admins, so the same control and its explanation must come back.
    let householdReads = 0;
    const fake = installFakeServer(adminMembersRoutes(household, [owner, petr], {
      [`GET ${base}`]: () => json(200, { ...household, adminCount: ++householdReads === 1 ? 1 : 2 }),
      ...itemRoutes(base, []),
      [accountPath(petr.userId)]: json(200, petr, { ETag: '"7"' }),
      [changePath(petr.userId)]: json(200, promoted, { ETag: '"8"' }),
    }));
    app();
    await waitFor(() => expect(rowOf('petr')).toBeVisible());
    await waitFor(async () => expect(await rowAction('anna', 'Make member')).toHaveAttribute('aria-disabled', 'true'));
    expect(await rowAction('anna', 'Leave household')).toHaveAttribute('aria-disabled', 'true');

    await chooseRowAction('petr', 'Make household administrator');
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Make petr a household administrator?');
    expect(dialog).toHaveTextContent('Household administrators can invite people, manage invitations, change roles and help with passwords.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Make household administrator' }));

    const notice = await screen.findByText('petr is now a household administrator.');
    expect(notice).toBeVisible();
    // Closing the dialog returns focus to the control that opened it; the live region speaks the result.
    expect(within(rowOf('petr')).getByRole('button', { name: 'Actions for petr' })).toHaveFocus();
    expect(screen.queryByRole('dialog', { name: 'Make petr a household administrator?' })).not.toBeInTheDocument();
    await waitFor(() => expect(rowOf('petr')).toHaveTextContent('Household administrator'));
    // Re-enable: with a second administrator the owner's demotion and removal are offered again, and the reason is gone.
    await waitFor(async () => expect(await rowAction('anna', 'Make member')).toHaveAttribute('aria-disabled', 'false'));
    expect(await rowAction('anna', 'Leave household')).toHaveAttribute('aria-disabled', 'false');
    expect(screen.queryByText('A household needs at least one household administrator. Make someone else a household administrator first.')).not.toBeInTheDocument();
    expect(await rowAction('anna', 'Make member')).not.toHaveAttribute('aria-describedby');
    expect(await rowAction('anna', 'Leave household')).not.toHaveAttribute('aria-describedby');

    const read = fake.requests.find((request) => request.method === 'GET' && request.path === `${base}/accounts/${petr.userId}`);
    const change = fake.requests.find((request) => request.method === 'PATCH' && request.path === `${base}/accounts/${petr.userId}`);
    expect(read).toBeDefined();
    expect(change?.headers.get('If-Match')).toBe('"7"');
    expect(JSON.parse(change!.body)).toEqual({ role: 'admin' });
    // The fresh read must precede the change it authorizes.
    expect(fake.requests.indexOf(read!)).toBeLessThan(fake.requests.indexOf(change!));
  });

  it('disables demoting the only administrator with a visible reason, and sends no request', async () => {
    const fake = installFakeServer(adminMembersRoutes({ ...household, adminCount: 1 }, [owner, petr], itemRoutes(base, [])));
    app();
    await waitFor(() => expect(rowOf('anna')).toBeVisible());

    const demote = await rowAction('anna', 'Make member');
    expect(demote).toHaveAttribute('aria-disabled', 'true');
    // The reason is on screen (not hover-only) and is what the disabled control describes.
    const reason = screen.getByText('A household needs at least one household administrator. Make someone else a household administrator first.');
    expect(reason).toBeVisible();
    expect(demote).toHaveAttribute('aria-describedby', reason.id);
    // A promotion of someone else stays enabled: it adds an administrator.
    expect(await rowAction('petr', 'Make household administrator')).toHaveAttribute('aria-disabled', 'false');
    expect(fake.requests.some((request) => request.method === 'PATCH')).toBe(false);
  });

  it('leaves the controls enabled while the household admin count is unknown', async () => {
    installFakeServer(adminMembersRoutes(household, [owner, petr], itemRoutes(base, [])));
    app();
    await waitFor(() => expect(rowOf('anna')).toBeVisible());

    expect(await rowAction('anna', 'Make member')).toHaveAttribute('aria-disabled', 'false');
    expect(screen.queryByText('A household needs at least one household administrator. Make someone else a household administrator first.')).not.toBeInTheDocument();
  });

  it('keeps demoting enabled when the household has two administrators', async () => {
    installFakeServer(adminMembersRoutes({ ...household, adminCount: 2 }, [owner, petr], itemRoutes(base, [])));
    app();
    await waitFor(() => expect(rowOf('anna')).toBeVisible());

    expect(await rowAction('anna', 'Make member')).toHaveAttribute('aria-disabled', 'false');
  });

  it('re-reads the household when the Members page opens, so an administrator added elsewhere enables the controls', async () => {
    // The shell read the household before another administrator was added: its first read says one administrator.
    let householdReads = 0;
    const promotedElsewhere: Account = { ...petr, role: 'admin' };
    installFakeServer(adminMembersRoutes(household, [owner, promotedElsewhere], {
      [`GET ${base}`]: () => json(200, { ...household, adminCount: ++householdReads === 1 ? 1 : 2 }),
      ...itemRoutes(base, []),
    }));
    app('/');
    await waitFor(() => expect(within(nav()).getByRole('link', { name: 'Household members' })).toHaveAttribute('href', '/members'));
    await userEvent.click(within(nav()).getByRole('link', { name: 'Household members' }));
    await waitFor(() => expect(rowOf('petr')).toBeVisible());

    // The account list shows two administrators, so both rows' demotion and removal are offered again.
    await waitFor(async () => expect(await rowAction('anna', 'Make member')).toHaveAttribute('aria-disabled', 'false'));
    expect(await rowAction('anna', 'Leave household')).toHaveAttribute('aria-disabled', 'false');
    expect(await rowAction('petr', 'Make member')).toHaveAttribute('aria-disabled', 'false');
    expect(await rowAction('petr', 'Remove from household')).toHaveAttribute('aria-disabled', 'false');
    expect(screen.queryByText('A household needs at least one household administrator. Make someone else a household administrator first.')).not.toBeInTheDocument();
  });

  it('refreshes the household after a last-admin refusal so the stale count is corrected', async () => {
    let householdReads = 0;
    const fake = installFakeServer(adminMembersRoutes(household, [owner, petr], {
      // The stale read still says two admins; the refreshed read says one.
      [`GET ${base}`]: () => json(200, { ...household, adminCount: ++householdReads === 1 ? 2 : 1 }),
      ...itemRoutes(base, []),
      [accountPath(owner.userId)]: json(200, owner, { ETag: '"2"' }),
      [changePath(owner.userId)]: json(409, { type: 'about:blank', title: 'Conflict', status: 409, code: 'last_admin' }),
    }));
    app();
    await waitFor(() => expect(rowOf('anna')).toBeVisible());
    expect(await rowAction('anna', 'Make member')).toHaveAttribute('aria-disabled', 'false');

    await chooseRowAction('anna', 'Make member');
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Make member' }));

    // The refusal's notice says the reason; after the refresh the row says it too, so the notice region is checked on its own.
    const notice = await screen.findByText('A household needs at least one household administrator. Make someone else a household administrator first.', { selector: '[role="status"] *' });
    expect(notice).toBeVisible();
    await waitFor(async () => expect(await rowAction('anna', 'Make member')).toHaveAttribute('aria-disabled', 'true'));
    expect(fake.requests.filter((request) => request.method === 'GET' && request.path === base)).toHaveLength(2);
  });

  it('explains that a household needs an administrator and leaves the role untouched', async () => {
    const fake = installFakeServer(adminMembersRoutes(household, [owner, petr], {
      ...itemRoutes(base, []),
      [accountPath(owner.userId)]: json(200, owner, { ETag: '"2"' }),
      [changePath(owner.userId)]: json(409, { type: 'about:blank', title: 'Conflict', status: 409, code: 'last_admin' }),
    }));
    app();
    await waitFor(() => expect(rowOf('anna')).toBeVisible());

    await chooseRowAction('anna', 'Make member');
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('You’ll lose access to managing this household. A household always needs at least one household administrator.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Make member' }));

    expect(await screen.findByText('A household needs at least one household administrator. Make someone else a household administrator first.')).toBeVisible();
    expect(rowOf('anna')).toHaveTextContent('Household administrator');
    // A refused change re-reads nothing: the list was read once, when the page opened.
    expect(fake.requests.filter((request) => request.method === 'GET' && request.path === `${base}/accounts`)).toHaveLength(1);
  });

  it('reloads the page and says the account changed elsewhere when the version is stale', async () => {
    let listCalls = 0;
    const renamed: Account = { ...petr, login: 'petr_novak' };
    const fake = installFakeServer(adminMembersRoutes(household, [owner, petr], {
      [accountsPath]: () => accountPage(++listCalls === 1 ? [owner, petr] : [owner, renamed]),
      ...itemRoutes(base, []),
      [accountPath(petr.userId)]: json(200, petr, { ETag: '"3"' }),
      [changePath(petr.userId)]: json(412, { type: 'about:blank', title: 'Precondition Failed', status: 412, code: 'precondition_failed' }),
    }));
    app();
    await waitFor(() => expect(rowOf('petr')).toBeVisible());
    await chooseRowAction('petr', 'Make household administrator');
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Make household administrator' }));

    expect(await screen.findByText('This account was changed elsewhere. The list has been refreshed. Check the current role and try again.')).toBeVisible();
    await waitFor(() => expect(listCalls).toBe(2));
    expect(rowOf('petr_novak')).toHaveTextContent('Member');
    expect(fake.requests.filter((request) => request.method === 'GET' && request.path === `${base}/accounts`)).toHaveLength(2);
  });

  it('demoting yourself speaks the closed-admin notice and drops the admin view for the member view', async () => {
    let viewer = household;
    let members = [owner, { ...petr, role: 'admin' as const }];
    installFakeServer(adminMembersRoutes(household, members, {
      [`GET ${base}`]: () => json(200, viewer),
      ...itemRoutes(base, []),
      [accountsPath]: () => (viewer === memberHousehold ? forbidden() : accountPage(members)),
      [accountPath(owner.userId)]: json(200, owner, { ETag: '"4"' }),
      [changePath(owner.userId)]: () => {
        viewer = memberHousehold;
        members = [{ ...owner, role: 'member' }, { ...petr, role: 'admin' }];
        return json(200, { ...owner, role: 'member' }, { ETag: '"5"' });
      },
    }));
    app();
    await waitFor(() => expect(rowOf('anna')).toBeVisible());

    await chooseRowAction('anna', 'Make member');
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Make member' }));

    expect(await screen.findByText('You’re now a member and can no longer manage this household.')).toBeVisible();
    // The demotion names the closed administration, never the ordinary promotion notice.
    expect(screen.queryByText('anna is now a household administrator.')).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 1, name: 'Household members' })).toBeVisible();
    expect(screen.getByRole('main').querySelectorAll('li[data-account-id]')).toHaveLength(0);
  });

  it('promotes the viewer through a stale member row instead of closing the admin view', async () => {
    // The list is one render behind: it still says the viewer is a member, so it offers a promotion on their own row.
    const staleSelf: Account = { ...owner, role: 'member' };
    const promotedSelf: Account = { ...owner, role: 'admin' };
    // Role discovery still says administrator (the viewer was promoted on the server), so the admin view opens.
    const fake = installFakeServer(adminMembersRoutes(household, [staleSelf, petr], {
      [`GET ${base}/members`]: memberPage([{ userId: owner.userId, login: 'anna', role: 'admin' }, { userId: petr.userId, login: 'petr', role: 'member' }]),
      ...itemRoutes(base, []),
      [accountPath(owner.userId)]: json(200, staleSelf, { ETag: '"11"' }),
      [changePath(owner.userId)]: json(200, promotedSelf, { ETag: '"12"' }),
    }));
    app();
    await waitFor(() => expect(rowOf('anna')).toHaveTextContent('Member'));

    await chooseRowAction('anna', 'Make household administrator');
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Make anna a household administrator?');
    // Promoting yourself keeps the admin view, so the demotion warning would be a lie here.
    expect(dialog).not.toHaveTextContent('You’ll lose access to managing this household.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Make household administrator' }));

    // Regression: an accepted self change used to mark the admin view forbidden and speak the demotion notice
    // for every outcome, so a promotion closed the screen the viewer still administers.
    expect(await screen.findByText('anna is now a household administrator.')).toBeVisible();
    expect(screen.queryByText('You’re now a member and can no longer manage this household.')).not.toBeInTheDocument();
    await waitFor(() => expect(rowOf('anna')).toHaveTextContent('Household administrator'));
    expect(screen.getByRole('main').querySelectorAll('li[data-account-id]')).toHaveLength(2);
    // The household is re-read after the accepted change (its admin count moved), and the re-read still says admin:
    // the viewer's role is not misread as a demotion, so the admin view stays open.
    await waitFor(() => expect(fake.requests.filter((request) => request.method === 'GET' && request.path === base)).toHaveLength(2));
    expect(screen.getByRole('main').querySelectorAll('li[data-account-id]')).toHaveLength(2);

    const change = fake.requests.find((request) => request.method === 'PATCH' && request.path === `${base}/accounts/${owner.userId}`);
    expect(change?.headers.get('If-Match')).toBe('"11"');
    expect(JSON.parse(change!.body)).toEqual({ role: 'admin' });
  });

  it('disables the role control and the dialog while a change is in flight', async () => {
    let release!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => { release = resolve; });
    installFakeServer(adminMembersRoutes(household, [owner, petr], {
      ...itemRoutes(base, []),
      [accountPath(petr.userId)]: json(200, petr, { ETag: '"9"' }),
      [changePath(petr.userId)]: () => held,
    }));
    app();
    await waitFor(() => expect(rowOf('petr')).toBeVisible());
    await chooseRowAction('petr', 'Make household administrator');
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Make household administrator' }));

    const saving = await within(dialog).findByRole('button', { name: 'Saving…' });
    expect(saving).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    // While the change is in flight each row's menu is locked: its trigger reads as disabled and will not open.
    expect(menuTriggerOf('anna')).toHaveAttribute('aria-disabled', 'true');
    expect(menuTriggerOf('petr')).toHaveAttribute('aria-disabled', 'true');

    release(json(200, { ...petr, role: 'admin' }, { ETag: '"10"' }));
    expect(await screen.findByText('petr is now a household administrator.')).toBeVisible();
    expect(await rowAction('petr', 'Make member')).toHaveAttribute('aria-disabled', 'false');
  });

  it('returns to sign-in when the account list reports an ended session', async () => {
    installFakeServer({
      ...adminMembersRoutes(household, [owner, petr]),
      [accountsPath]: json(401, { type: 'about:blank', title: 'Unauthorized', status: 401 }),
      'GET /api/v1/auth/setup': json(200, { required: false }),
      'GET /api/v1/auth/oidc': json(200, { enabled: false }),
    });
    app();
    expect(await screen.findByLabelText('Password')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('You were signed out. Sign in again to continue. Saved changes are kept.');
  });

  it('re-reads the viewer role when the server refuses the list, dropping the Members admin view for the member view', async () => {
    let householdCalls = 0;
    let refused = false;
    const fake = installFakeServer(adminMembersRoutes(household, [owner, petr], {
      [`GET ${base}`]: () => json(200, ++householdCalls === 1 ? household : memberHousehold),
      [`GET ${base}/members`]: () => memberPage(membersOf([owner, petr]).map((m) => ({ ...m, role: refused ? 'member' : m.role }))),
      ...itemRoutes(base, []),
      // Another admin demoted the viewer just now: the accounts list refuses, and the viewer is a member from then on.
      [accountsPath]: () => { refused = true; return forbidden(); },
    }));
    app();

    // The authoritative refusal rewrites the hint: the admin view goes, and the member list takes its place.
    await waitFor(() => expect(screen.getByRole('main').querySelectorAll('li[data-account-id]')).toHaveLength(0));
    expect(await screen.findByRole('list', { name: 'Members' })).toBeVisible();
    expect(fake.requests.filter((request) => request.method === 'GET' && request.path === base)).toHaveLength(2);
    // The lost administration is announced, and the announcement holds focus: it is not dropped to the page body.
    const lost = await screen.findByText('You’re no longer an administrator of this household.');
    await waitFor(() => expect(lost.closest('[role="status"]')).toHaveFocus());
  });

  it('says the person is gone and reloads the page when the fresh account read returns 404', async () => {
    let listCalls = 0;
    const fake = installFakeServer(adminMembersRoutes(household, [owner, petr], {
      [accountsPath]: () => accountPage(++listCalls === 1 ? [owner, petr] : [owner]),
      ...itemRoutes(base, []),
      [accountPath(petr.userId)]: json(404, { type: 'about:blank', title: 'Not Found', status: 404, code: 'not_found' }),
    }));
    app();
    await waitFor(() => expect(rowOf('petr')).toBeVisible());
    await chooseRowAction('petr', 'Make household administrator');
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Make household administrator' }));

    expect(await screen.findByText('That person is no longer a member of this household. The list has been refreshed.')).toBeVisible();
    await waitFor(() => expect(listCalls).toBe(2));
    await waitFor(() => expect(screen.getByRole('main').querySelectorAll('li[data-account-id]')).toHaveLength(1));
    expect(fake.requests.filter((request) => request.method === 'PATCH' && request.path === `${base}/accounts/${petr.userId}`)).toHaveLength(0);
  });

  it('drops to the member view and announces lost access when the fresh account read is refused', async () => {
    let refused = false;
    installFakeServer(adminMembersRoutes(household, [owner, petr], {
      [`GET ${base}/members`]: () => memberPage(membersOf([owner, petr]).map((m) => ({ ...m, role: refused ? 'member' : m.role }))),
      ...itemRoutes(base, []),
      [accountPath(petr.userId)]: () => { refused = true; return forbidden(); },
    }));
    app();
    await waitFor(() => expect(rowOf('petr')).toBeVisible());
    await chooseRowAction('petr', 'Make household administrator');
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Make household administrator' }));

    expect(await screen.findByText('You’re no longer an administrator of this household.')).toBeVisible();
    expect(await screen.findByRole('list', { name: 'Members' })).toBeVisible();
    expect(screen.getByRole('main').querySelectorAll('li[data-account-id]')).toHaveLength(0);
  });

  it('keeps the list and speaks the common failure when the fresh account read fails', async () => {
    installFakeServer(adminMembersRoutes(household, [owner, petr], {
      ...itemRoutes(base, []),
      [accountPath(petr.userId)]: json(500, { type: 'about:blank', title: 'Unavailable', status: 500 }),
    }));
    app();
    await waitFor(() => expect(rowOf('petr')).toBeVisible());
    await chooseRowAction('petr', 'Make household administrator');
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Make household administrator' }));

    expect(await screen.findByText('Couldn’t update the account. Try again.')).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(rowOf('petr')).toHaveTextContent('Member');
  });

  it('says the person is gone and reloads the page when the change returns 404', async () => {
    let listCalls = 0;
    installFakeServer(adminMembersRoutes(household, [owner, petr], {
      [accountsPath]: () => accountPage(++listCalls === 1 ? [owner, petr] : [owner]),
      ...itemRoutes(base, []),
      [accountPath(petr.userId)]: json(200, petr, { ETag: '"6"' }),
      [changePath(petr.userId)]: json(404, { type: 'about:blank', title: 'Not Found', status: 404, code: 'not_found' }),
    }));
    app();
    await waitFor(() => expect(rowOf('petr')).toBeVisible());
    await chooseRowAction('petr', 'Make household administrator');
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Make household administrator' }));

    expect(await screen.findByText('That person is no longer a member of this household. The list has been refreshed.')).toBeVisible();
    await waitFor(() => expect(listCalls).toBe(2));
    await waitFor(() => expect(screen.getByRole('main').querySelectorAll('li[data-account-id]')).toHaveLength(1));
  });

  it('keeps the list and speaks the common failure when the change loses the network', async () => {
    installFakeServer(adminMembersRoutes(household, [owner, petr], {
      ...itemRoutes(base, []),
      [accountPath(petr.userId)]: json(200, petr, { ETag: '"6"' }),
      [changePath(petr.userId)]: () => Promise.reject(new Error('offline')),
    }));
    app();
    await waitFor(() => expect(rowOf('petr')).toBeVisible());
    await chooseRowAction('petr', 'Make household administrator');
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Make household administrator' }));

    expect(await screen.findByText('Couldn’t update the account. Try again.')).toBeVisible();
    expect(rowOf('petr')).toHaveTextContent('Member');
    expect(await rowAction('petr', 'Make household administrator')).toHaveAttribute('aria-disabled', 'false');
  });

  it('keeps the current page and offers an inline retry when a pager load fails', async () => {
    let failNextPage = true;
    const fake = installFakeServer(adminMembersRoutes(household, [owner, petr], {
      ...itemRoutes(base, []),
      [accountsPath]: (request: RecordedRequest) => {
        if (!request.query.get('cursor')) return accountPage([owner, petr], 'page-2');
        if (failNextPage) return json(503, { type: 'about:blank', title: 'Unavailable', status: 503, code: 'unavailable' });
        return accountPage([both]);
      },
    }));
    app();
    await waitFor(() => expect(rowOf('petr')).toBeVisible());
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Members' })).getByRole('button', { name: 'Next page' }));

    // The failed page keeps the rows already on screen and offers a retry instead of jumping back to page one.
    expect(await screen.findByText('Accounts couldn’t be loaded. Try again in a moment.')).toBeVisible();
    expect(rowOf('anna')).toBeVisible();
    expect(rowOf('petr')).toBeVisible();
    expect(within(screen.getByRole('navigation', { name: 'Members' })).getByText('Page 1')).toBeVisible();

    failNextPage = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(rowOf('jana')).toBeVisible());
    expect(screen.queryByText('Accounts couldn’t be loaded. Try again in a moment.')).not.toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Members' })).getByText('Page 2')).toBeVisible();
    expect(fake.requests.filter((request) => request.method === 'GET' && request.path === `${base}/accounts` && request.query.get('cursor') === 'page-2')).toHaveLength(2);
  });

  it('offers password reset only where a local password exists and the account is someone else', async () => {
    installFakeServer(adminMembersRoutes(household, [owner, petr, both, localMember], itemRoutes(base, [])));
    app();
    await waitFor(() => expect(rowOf('petr')).toBeVisible());

    // The viewer's own row never offers it, even with a local password.
    expect(within(rowOf('anna')).queryByRole('button', { name: /Reset password/ })).not.toBeInTheDocument();
    // Single sign-on only: a calm explanation instead of an action that could never work.
    expect(within(rowOf('petr')).queryByRole('button', { name: /Reset password/ })).not.toBeInTheDocument();
    expect(rowOf('petr')).toHaveTextContent('This account signs in with single sign-on, so there’s no password to reset.');
    // Password only and password plus single sign-on both qualify.
    expect(await rowAction('marta', 'Reset password')).toBeVisible();
    expect(await rowAction('jana', 'Reset password')).toBeVisible();
  });

  it('issues a one-time reset link, copies it, and drops it from memory when the dialog closes', async () => {
    const token = 'A'.repeat(43);
    const expiresAt = '2030-01-02T10:30:00Z';
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } as unknown as Clipboard });
    const fake = installFakeServer(adminMembersRoutes(household, [owner, both], {
      ...itemRoutes(base, []),
      [`POST ${base}/accounts/${both.userId}/password-reset`]: json(201, { token, createdAt: '2030-01-01T10:30:00Z', expiresAt }),
    }));
    app();
    await waitFor(() => expect(rowOf('jana')).toBeVisible());

    await chooseRowAction('jana', 'Reset password');
    const confirm = await screen.findByRole('dialog');
    expect(confirm).toHaveTextContent('Reset the password for jana?');
    expect(confirm).toHaveTextContent('The current password keeps working until the link is used.');
    expect(confirm).toHaveTextContent('Using the link signs them out on every device.');
    expect(confirm).toHaveTextContent('The link works once and expires after 24 hours.');
    expect(confirm).toHaveTextContent('You won’t see or choose their new password.');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Create link' }));

    const linkDialog = await screen.findByRole('dialog', { name: 'Reset link for jana' });
    const link = `${window.location.origin}/reset-password#${token}`;
    const linkField = within(linkDialog).getByRole('textbox', { name: 'Reset link' }) as HTMLInputElement;
    expect(linkField).toHaveValue(link);
    expect(linkField).toHaveAttribute('readonly');
    // 16 px like every field, so iOS Safari does not zoom the dialog when the link takes focus.
    expect(linkField).toHaveClass('text-control');
    expect(linkField.className).not.toMatch(/\btext-(small|label|meta|micro|sm|xs)\b/);
    // Focus lands on the one-time link after the dialog opens, and the field selects itself for copying.
    await waitFor(() => expect(linkField).toHaveFocus());
    expect(linkField.selectionStart).toBe(0);
    expect(linkField.selectionEnd).toBe(link.length);
    expect(linkDialog).toHaveTextContent('This link works once and expires');
    const issue = fake.requests.find((request) => request.method === 'POST' && request.path === `${base}/accounts/${both.userId}/password-reset`);
    expect(issue?.body).toBe('{}');
    expect(rowOf('jana')).toHaveTextContent('Reset link active until');
    expect(await rowAction('jana', 'Create new link')).toBeVisible();

    await userEvent.click(within(linkDialog).getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(link);
    await waitFor(() => expect(within(linkDialog).getByRole('button', { name: 'Copied' })).toBeVisible());
    expect(linkDialog).toHaveTextContent('Reset link copied.');

    await userEvent.click(within(linkDialog).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog', { name: 'Reset link for jana' })).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue(link)).not.toBeInTheDocument();
    expect(window.location.href).not.toContain(token);
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(token);
    expect(document.body.textContent).not.toContain(token);
  });

  it('selects the link and explains the manual copy when the clipboard is unavailable', async () => {
    const token = 'C'.repeat(43);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async () => { throw new Error('blocked'); }) } as unknown as Clipboard,
    });
    installFakeServer(adminMembersRoutes(household, [owner, both], {
      ...itemRoutes(base, []),
      [`POST ${base}/accounts/${both.userId}/password-reset`]: json(201, {
        token, createdAt: '2030-01-01T10:30:00Z', expiresAt: '2030-01-02T10:30:00Z',
      }),
    }));
    app();
    await waitFor(() => expect(rowOf('jana')).toBeVisible());
    await chooseRowAction('jana', 'Reset password');
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Create link' }));

    const linkDialog = await screen.findByRole('dialog', { name: 'Reset link for jana' });
    const field = within(linkDialog).getByRole('textbox', { name: 'Reset link' }) as HTMLInputElement;
    await userEvent.click(within(linkDialog).getByRole('button', { name: 'Copy' }));

    expect(await within(linkDialog).findByText('The link could not be copied. It is selected so you can copy it manually.')).toBeVisible();
    expect(field).toHaveFocus();
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(field.value.length);
    expect(within(linkDialog).getByRole('button', { name: 'Copy' })).toBeVisible();
  });

  it('keeps the active-link note on the viewer’s own row but offers no cancel the server would refuse', async () => {
    const viewerReset: Account = {
      ...owner,
      passwordReset: { createdAt: '2030-01-01T10:30:00Z', expiresAt: '2030-01-02T10:30:00Z' },
    };
    installFakeServer(adminMembersRoutes(household, [viewerReset, both], itemRoutes(base, [])));
    app();
    await waitFor(() => expect(rowOf('anna')).toBeVisible());

    // The pending reset shows its expiry in the same format the Members page uses for the locale (English here).
    expect(rowOf('anna')).toHaveTextContent(`Reset link active until ${new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date('2030-01-02T10:30:00Z'))}`);
    // The viewer's own row offers no reset, renew or cancel rows, only the role and leave actions.
    const ownMenu = await openMenu('anna');
    expect(within(ownMenu).queryByRole('button', { name: /Reset password|Create new link|Cancel reset link/ })).not.toBeInTheDocument();
    expect(within(ownMenu).getByRole('button', { name: 'Make member' })).toBeVisible();
    // Someone else's outstanding link still has both actions.
    expect(await rowAction('jana', 'Reset password')).toBeVisible();
  });

  it('shows an outstanding link, replaces it, and cancels it without touching the account', async () => {
    const outstanding: Account = { ...both, passwordReset: { createdAt: '2030-01-01T10:30:00Z', expiresAt: '2030-01-02T10:30:00Z' } };
    const fake = installFakeServer(adminMembersRoutes(household, [owner, outstanding], {
      ...itemRoutes(base, []),
      [`DELETE ${base}/accounts/${both.userId}/password-reset`]: json(204),
    }));
    app();
    await waitFor(() => expect(rowOf('jana')).toBeVisible());
    expect(rowOf('jana')).toHaveTextContent('Reset link active until');
    expect(await rowAction('jana', 'Create new link')).toBeVisible();

    await chooseRowAction('jana', 'Create new link');
    const renew = await screen.findByRole('dialog');
    expect(renew).toHaveTextContent('Replace the reset link for jana?');
    expect(renew).toHaveTextContent('The existing link stops working as soon as you create the new one.');
    await userEvent.click(within(renew).getByRole('button', { name: 'Cancel' }));

    await chooseRowAction('jana', 'Cancel reset link');
    expect(await screen.findByText('The reset link for jana was canceled.')).toBeVisible();
    await waitFor(() => expect(rowOf('jana')).not.toHaveTextContent('Reset link active until'));
    expect(await rowAction('jana', 'Reset password')).toBeVisible();
    expect(fake.requests.filter((request) => request.method === 'DELETE' && request.path === `${base}/accounts/${both.userId}/password-reset`)).toHaveLength(1);
    expect(fake.requests.some((request) => request.method === 'PATCH')).toBe(false);
  });

  it.each([
    [409, 'cannot_reset_self', 'You can’t reset your own password here. Use Account to change it.'],
    [409, 'password_reset_not_permitted', 'You can’t reset jana’s password. They belong to a household you don’t administer, are an instance administrator, or haven’t joined any household themselves (they were added directly).'],
    [404, 'not_found', 'That person is no longer a member of this household. The list has been refreshed.'],
    [429, 'rate_limited', 'Too many reset links were created. Wait a moment, then try again.'],
    [503, 'unavailable', 'The reset link couldn’t be created. Try again in a moment.'],
  ])('speaks the calm outcome for a %i reset issue refusal', async (status, code, message) => {
    installFakeServer(adminMembersRoutes(household, [owner, both], {
      ...itemRoutes(base, []),
      [`POST ${base}/accounts/${both.userId}/password-reset`]: json(status, { type: 'about:blank', title: 'x', status, code }),
    }));
    app();
    await waitFor(() => expect(rowOf('jana')).toBeVisible());
    await chooseRowAction('jana', 'Reset password');
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Create link' }));

    expect(await screen.findByText(message)).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(rowOf('jana')).not.toHaveTextContent('Reset link active until');
    expect(await rowAction('jana', 'Reset password')).toHaveAttribute('aria-disabled', 'false');
  });

  it('reloads the list when the account turns out to have no local password after all', async () => {
    let listCalls = 0;
    installFakeServer(adminMembersRoutes(household, [owner, both], {
      [accountsPath]: () => accountPage(++listCalls === 1 ? [owner, both] : [owner, petr]),
      ...itemRoutes(base, []),
      [`POST ${base}/accounts/${both.userId}/password-reset`]: json(409, { type: 'about:blank', title: 'Conflict', status: 409, code: 'no_local_password' }),
    }));
    app();
    await waitFor(() => expect(rowOf('jana')).toBeVisible());
    await chooseRowAction('jana', 'Reset password');
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Create link' }));

    expect(await screen.findByText('jana signs in with single sign-on, so there’s no password to reset.')).toBeVisible();
    await waitFor(() => expect(listCalls).toBe(2));
    expect(rowOf('petr')).toHaveTextContent('This account signs in with single sign-on');
  });

  it('re-reads the viewer role and drops the admin view when a reset is refused as a member', async () => {
    let householdCalls = 0;
    let refused = false;
    installFakeServer(adminMembersRoutes(household, [owner, both], {
      [`GET ${base}/members`]: () => memberPage(membersOf([owner, both]).map((m) => ({ ...m, role: refused ? 'member' : m.role }))),
      [`GET ${base}`]: () => json(200, ++householdCalls === 1 ? household : memberHousehold),
      ...itemRoutes(base, []),
      [`POST ${base}/accounts/${both.userId}/password-reset`]: () => { refused = true; return forbidden(); },
    }));
    app();
    await waitFor(() => expect(rowOf('jana')).toBeVisible());
    await chooseRowAction('jana', 'Reset password');
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Create link' }));

    expect(await screen.findByRole('list', { name: 'Members' })).toBeVisible();
    expect(screen.getByRole('main').querySelectorAll('li[data-account-id]')).toHaveLength(0);
  });

  it('drops to the member view and announces lost access when cancelling a link is refused', async () => {
    const outstanding: Account = { ...both, passwordReset: { createdAt: '2030-01-01T10:30:00Z', expiresAt: '2030-01-02T10:30:00Z' } };
    let refused = false;
    installFakeServer(adminMembersRoutes(household, [owner, outstanding], {
      ...itemRoutes(base, []),
      [`DELETE ${base}/accounts/${both.userId}/password-reset`]: () => { refused = true; return forbidden(); },
      [`GET ${base}/members`]: () => memberPage(membersOf([owner, outstanding]).map((m) => ({ ...m, role: refused ? 'member' : m.role }))),
    }));
    app();
    await waitFor(() => expect(rowOf('jana')).toBeVisible());
    await chooseRowAction('jana', 'Cancel reset link');

    expect(await screen.findByText('You’re no longer an administrator of this household.')).toBeVisible();
    expect(await screen.findByRole('list', { name: 'Members' })).toBeVisible();
    expect(screen.getByRole('main').querySelectorAll('li[data-account-id]')).toHaveLength(0);
  });

  it('says why a reset link for a directly added member cannot be cancelled, and keeps administration', async () => {
    const outstanding: Account = { ...both, passwordReset: { createdAt: '2030-01-01T10:30:00Z', expiresAt: '2030-01-02T10:30:00Z' } };
    installFakeServer(adminMembersRoutes(household, [owner, outstanding], {
      ...itemRoutes(base, []),
      [`DELETE ${base}/accounts/${both.userId}/password-reset`]: json(409, { type: 'about:blank', title: 'x', status: 409, code: 'password_reset_not_permitted' }),
    }));
    app();
    await waitFor(() => expect(rowOf('jana')).toBeVisible());
    await chooseRowAction('jana', 'Cancel reset link');

    expect(await screen.findByText(/You can’t cancel jana’s reset link\. They were added to this household directly/)).toBeVisible();
    expect(rowOf('jana')).toBeVisible();
  });

  it('renders the Czech Members admin view', async () => {
    localStorage.setItem('tendo.locale', 'cs');
    installFakeServer(adminMembersRoutes(household, [owner, petr], itemRoutes(base, [])));
    app();
    expect(await screen.findByRole('heading', { level: 1, name: 'Členové domácnosti' })).toBeVisible();
    await waitFor(() => expect(rowOf('petr')).toHaveTextContent('Člen'));
    expect(rowOf('anna')).toHaveTextContent('Správce domácnosti');
    expect(await rowAction('petr', 'Nastavit jako správce domácnosti')).toHaveTextContent('Nastavit jako správce domácnosti');
    // Membership actions speak Czech too: removal for someone else, leaving for the viewer's own row.
    expect(await rowAction('petr', 'Odebrat z domácnosti')).toHaveTextContent('Odebrat z domácnosti');
    expect(await rowAction('anna', 'Opustit domácnost')).toHaveTextContent('Opustit domácnost');
    expect(screen.getByRole('main')).toHaveTextContent('Heslo');
    expect(screen.getByRole('main')).toHaveTextContent('Jednotné přihlášení');
  });
});
