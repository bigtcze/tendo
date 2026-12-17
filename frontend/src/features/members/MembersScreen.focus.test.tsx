import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { I18nProvider } from '../../i18n';
import { HOUSEHOLD_ID, emptyHome, household, installFakeServer, json, session, type RecordedRequest } from '../../test/fakeServer';

// Focus-ordering details of MembersScreen that the main screen suite does not pin.
const base = `/api/v1/households/${HOUSEHOLD_ID}`;
const members = () => [{ userId: session().userId, login: 'anna', role: 'admin' }, { userId: 'other', login: 'petr', role: 'member' }];
// The accounts API carries the same people plus each one's sign-in methods (the admin view reads it).
const accountRows = (rows: Array<{ userId: string; login: string; role: string }>) => rows.map((member) => ({ ...member, signInMethods: { password: true, oidc: false }, passwordReset: null }));
const accounts = () => accountRows(members());
const invitation = (id: string, status = 'pending') => ({ id, status, createdAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-08T00:00:00Z' });
const problem = (status: number) => json(status, { type: 'about:blank', title: 'x', status });
function deferred() {
  let release!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { release = resolve; });
  return { pending, release };
}
function defaults() {
  // Discovery still reads the members list to settle the viewer's role; the admin list itself reads the accounts.
  return { 'GET /api/v1/session': json(200, session()), [`GET ${base}`]: json(200, household), [`GET ${base}/members`]: json(200, { items: members(), nextCursor: null }), [`GET ${base}/accounts`]: json(200, { items: accounts(), nextCursor: null }), ...emptyHome };
}
async function openMembers() {
  render(<I18nProvider><App /></I18nProvider>);
  await userEvent.click(await screen.findByRole('link', { name: 'Household members' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Create invitation link' })).toBeEnabled());
}

beforeEach(() => { window.history.replaceState(null, '', '/'); vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('members screen focus ordering', () => {
  it('a failed member page never focuses the Members heading, even while focus stays on the pager', async () => {
    const memberPage = deferred();
    installFakeServer({
      ...defaults(),
      [`GET ${base}/accounts`]: (req: RecordedRequest) => req.query.get('cursor') === 'p2'
        ? memberPage.pending : json(200, { items: accounts(), nextCursor: 'p2' }),
      [`GET ${base}/invitations`]: json(200, { items: [], nextCursor: null }),
    });
    await openMembers();
    const heading = screen.getByRole('heading', { name: 'Members' });
    const headingFocus = vi.fn();
    heading.addEventListener('focus', headingFocus);
    await userEvent.click(within(screen.getByRole('region', { name: 'Members' })).getByRole('button', { name: 'Next page' }));
    await act(async () => { memberPage.release(problem(503)); await memberPage.pending; });
    expect(await screen.findByText('Accounts couldn’t be loaded. Try again in a moment.')).toBeVisible();
    expect(headingFocus).not.toHaveBeenCalled();
  });

  it('when both pages settle in one commit with no focused control, the Members heading wins', async () => {
    const memberPage = deferred();
    const invitationPage = deferred();
    installFakeServer({
      ...defaults(),
      [`GET ${base}/accounts`]: (req: RecordedRequest) => req.query.get('cursor') === 'm2'
        ? memberPage.pending : json(200, { items: accounts(), nextCursor: 'm2' }),
      [`GET ${base}/invitations`]: (req: RecordedRequest) => req.query.get('cursor') === 'i2'
        ? invitationPage.pending : json(200, { items: [invitation('one')], nextCursor: 'i2' }),
    });
    await openMembers();
    const memberHeading = screen.getByRole('heading', { name: 'Members' });
    await userEvent.click(within(screen.getByRole('region', { name: 'Members' })).getByRole('button', { name: 'Next page' }));
    await userEvent.click(within(screen.getByRole('region', { name: 'Invite someone' })).getByRole('button', { name: 'Next page' }));
    (document.activeElement as HTMLElement | null)?.blur();
    await act(async () => {
      memberPage.release(json(200, { items: accountRows([{ userId: 'member2', login: 'member_two', role: 'member' }]), nextCursor: null }));
      invitationPage.release(json(200, { items: [invitation('two', 'accepted')], nextCursor: null }));
      await Promise.all([memberPage.pending, invitationPage.pending]);
    });
    expect(await screen.findByText('member_two')).toBeVisible();
    expect(await screen.findByText('Accepted')).toBeVisible();
    expect(memberHeading).toHaveFocus();
  });

  it('when accounts is the latest activation and invitations settles first, the Invitations heading does not take focus from the accounts pager', async () => {
    const accountsPage = deferred();
    const invitationPage = deferred();
    installFakeServer({
      ...defaults(),
      [`GET ${base}/accounts`]: (req: RecordedRequest) => req.query.get('cursor') === 'm2'
        ? accountsPage.pending : json(200, { items: accounts(), nextCursor: 'm2' }),
      [`GET ${base}/invitations`]: (req: RecordedRequest) => req.query.get('cursor') === 'i2'
        ? invitationPage.pending : json(200, { items: [invitation('one')], nextCursor: 'i2' }),
    });
    await openMembers();
    const accountsNext = within(screen.getByRole('region', { name: 'Members' })).getByRole('button', { name: 'Next page' });
    await userEvent.click(within(screen.getByRole('region', { name: 'Invite someone' })).getByRole('button', { name: 'Next page' }));
    await userEvent.click(accountsNext);
    await act(async () => {
      invitationPage.release(json(200, { items: [invitation('two', 'accepted')], nextCursor: null }));
      await invitationPage.pending;
    });
    expect(await screen.findByText('Accepted')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Invitations' })).not.toHaveFocus();
    expect(accountsNext).toHaveFocus();
    await act(async () => {
      accountsPage.release(json(200, { items: accountRows([{ userId: 'member2', login: 'member_two', role: 'member' }]), nextCursor: null }));
      await accountsPage.pending;
    });
    expect(await screen.findByText('member_two')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Members' })).toHaveFocus();
  });

  it('two member-page activations batched before the busy commit apply only the newest response', async () => {
    const pages = [deferred(), deferred()];
    let pageCalls = 0;
    installFakeServer({
      ...defaults(),
      [`GET ${base}/accounts`]: (req: RecordedRequest) => req.query.get('cursor') === 'p2'
        ? pages[pageCalls++].pending : json(200, { items: accounts(), nextCursor: 'p2' }),
      [`GET ${base}/invitations`]: json(200, { items: [], nextCursor: null }),
    });
    await openMembers();
    const next = within(screen.getByRole('heading', { name: 'Members' }).parentElement!).getByRole('button', { name: 'Next page' });
    act(() => { next.click(); next.click(); });
    await waitFor(() => expect(pageCalls).toBe(2));
    await act(async () => {
      pages[1].release(json(200, { items: accountRows([{ userId: 'fresh', login: 'fresh_member', role: 'member' }]), nextCursor: null }));
      await pages[1].pending;
    });
    expect(await screen.findByText('fresh_member')).toBeVisible();
    await act(async () => {
      pages[0].release(json(200, { items: accountRows([{ userId: 'stale', login: 'stale_member', role: 'member' }]), nextCursor: null }));
      await pages[0].pending;
    });
    expect(screen.getByText('fresh_member')).toBeVisible();
    expect(screen.queryByText('stale_member')).not.toBeInTheDocument();
  });
});
