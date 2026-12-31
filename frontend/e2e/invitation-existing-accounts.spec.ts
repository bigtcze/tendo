import { expect, type Page } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { waitForSettledAnimations } from './motion';
import { accountMenu, chooseAccountRowAction, createInvitedAccount, escapeRegExp, formSignIn, homeHeadings, householdSelector, newAccountAcceptPath, openRowMenu, ownedHouseholdTest, required, signInSession, trackInFlightApiFetches, waitForSettledHome, waitForSettledHouseholdRequests } from './appPage';
import { expectNoAxeViolations } from './a11y';
import { pageLedger } from './pageLedger';

// n25 (G4): existing accounts accept invitations, an account joins a second household and switches between its
// households, invite tokens are shown once, and an invitation survives an OIDC first login. The spec owns a
// runner-seeded household (scripts/e2e_db_fixtures.py) whose administrator signs in with a local password; it reads
// neither the onboarding household nor any journey state. Into that household it brings four accounts: g4_member_e2e
// (a new account, which is then refused a second Join as already a member), the seeded existing_conflict_e2e (which
// keeps its administrator role in its own "Conflict household" and becomes a member here) and existing_free_e2e (no
// household before), and one OIDC first-login account (`member-…`, provider subject `invited-subject`). The runner
// checks the seeded accounts' final memberships and defaults against this household after the suite
// (assert_existing_invitation_accounts); nothing else reads them.
//
// The administrator page logs no failure (ownedHouseholdTest checks it). Each invited person has a signed-out browser
// with its own exact failure ledger. Besides the administrator's one sign-in per worker, it spends three local sign-in
// attempts (the new member's after acceptance and the two existing accounts' form sign-ins), each waiting out the
// shared throttle, and one of the five new-account invitation acceptances admitted per client IP and minute; that
// budget is shared with n7 (member-invitation.spec.ts), n7g/n7h and n7i (admin-membership-removal.spec.ts), so the
// acceptance waits out a throttle refusal too.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const foreignHouseholdId = required('E2E_FOREIGN_HOUSEHOLD_ID');
const conflictHouseholdId = required('E2E_CONFLICT_HOUSEHOLD_ID');
const householdId = required('E2E_INVITATION_JOIN_HOUSEHOLD_ID');
const adminLogin = required('E2E_INVITATION_JOIN_ADMIN_LOGIN');
// The fixture names each isolated household `<login> household`.
const householdName = `${adminLogin} household`;
const memberPassword = `${existingAccountPassword}-g4-member`;
const problem503 = { type: 'about:blank', title: 'Unavailable', status: 503, code: 'unavailable' };
// Every invited person starts signed out: ownedHouseholdTest's storageState would otherwise carry the administrator's
// session into their browsers too.
const signedOut = { cookies: [], origins: [] };

const test = ownedHouseholdTest(baseURL, adminLogin, existingAccountPassword);

test('n25. existing accounts accept invitations, join a second household, and invite tokens are shown once', async ({ page, browser }) => {
  // Includes room for the new member's acceptance, its sign-in after acceptance and the two form sign-ins to wait out
  // the shared acceptance or sign-in throttle's one-minute window.
  // Only earlier specs fill the per-IP sign-in and acceptance windows (one worker), so the first one-minute throttle
  // wait drains both and this test's own attempts stay within them; the budget covers that one wait.
  test.setTimeout(315_000);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
  await page.goto('/members');
  const invitationPath = `/api/v1/households/${householdId}/invitations`;
  type OwnerInvitation = { id: string; status: string };
  type HouseholdMember = { login: string; role: string };
  const listOwnerInvitations = async (secretToken?: string): Promise<OwnerInvitation[]> => {
    const invitations: OwnerInvitation[] = [];
    let cursor: string | undefined;
    do {
      const query = new URLSearchParams({ limit: '100', ...(cursor ? { cursor } : {}) });
      const response = await page.request.get(`${invitationPath}?${query}`);
      expect(response.status()).toBe(200);
      const body = await response.json() as { items: OwnerInvitation[]; nextCursor: string | null };
      if (secretToken) {
        expect(JSON.stringify(body)).not.toContain(secretToken);
        const assertNoTokenField = (value: unknown): void => {
          if (Array.isArray(value)) { value.forEach(assertNoTokenField); return; }
          if (value && typeof value === 'object') {
            expect(Object.keys(value)).not.toContain('token');
            Object.values(value).forEach(assertNoTokenField);
          }
        };
        assertNoTokenField(body);
      }
      invitations.push(...body.items);
      cursor = body.nextCursor ?? undefined;
    } while (cursor);
    return invitations;
  };
  const listOwnerMembers = async (): Promise<HouseholdMember[]> => {
    const members: HouseholdMember[] = [];
    let cursor: string | undefined;
    do {
      const query = new URLSearchParams({ limit: '100', ...(cursor ? { cursor } : {}) });
      const response = await page.request.get(`/api/v1/households/${householdId}/members?${query}`);
      expect(response.status()).toBe(200);
      const body = await response.json() as { items: HouseholdMember[]; nextCursor: string | null };
      members.push(...body.items);
      cursor = body.nextCursor ?? undefined;
    } while (cursor);
    return members;
  };
  const expectInvitationStatus = async (id: string, status: string) => {
    const invitation = (await listOwnerInvitations()).find(item => item.id === id);
    expect(invitation, `invitation ${id} is present in owner list`).toBeTruthy();
    expect(invitation!.status).toBe(status);
  };
  const createInvite = async () => {
    const before = new Set((await listOwnerInvitations()).map(invitation => invitation.id));
    await page.getByRole('button', { name: en['members.invite.action'] }).click();
    const field = page.getByRole('textbox', { name: en['members.invite.link'] });
    const link = await field.inputValue();
    expect(link.startsWith(`${baseURL}/invite#`)).toBe(true);
    expect(new URL(link).hash).toMatch(/^#[A-Za-z0-9_-]{43}$/);
    const token = new URL(link).hash.slice(1);
    const invitations = await listOwnerInvitations(token);
    const created = invitations.filter(invitation => !before.has(invitation.id));
    expect(created).toHaveLength(1);
    const id = created[0]!.id;
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
    await waitForSettledHouseholdRequests(page);
    await expect(page.getByRole('heading', { name: en['members.invitations.title'] })).toBeVisible();
    const inviteRows = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: en['members.invitation.revoke'] }) });
    if (await inviteRows.count()) await expect(inviteRows.first()).toBeVisible();
    else await expect(page.getByText(en['members.invitations.empty'], { exact: true })).toBeVisible();
    await expect(page.getByRole('textbox', { name: en['members.invite.link'] })).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(token);
    return { link, token, id };
  };
  const makeActor = async () => {
    const context = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'Europe/Prague', storageState: signedOut });
    const actor = await context.newPage();
    await trackInFlightApiFetches(actor);
    const issues: string[] = [];
    const failures: string[] = [];
    let acceptRefreshFailureActive = false;
    let invalidInviteFailureActive = false;
    actor.on('console', message => {
      if (message.type() !== 'error') return;
      const path = new URL(message.location().url || 'about:blank').pathname;
      // A sign-in the throttle refuses (429) is judged by the response ledger below, against the refusals waited out.
      // So is a new-account acceptance the acceptance throttle refuses (createInvitedAccount waits it out).
      if (path === newAccountAcceptPath && message.text().includes('status of 429')) return;
      if (path === '/api/v1/session' && (message.text().includes('status of 401') || message.text().includes('status of 429') || acceptRefreshFailureActive && message.text().includes('status of 503'))) return;
      if (path === '/api/v1/invitations/accept' && (message.text().includes('status of 409') || invalidInviteFailureActive && message.text().includes('status of 404'))) return;
      issues.push(`console: ${message.text()}`);
    });
    actor.on('pageerror', error => issues.push(`pageerror: ${error.message}`));
    actor.on('response', response => {
      const path = new URL(response.url()).pathname;
      const failure = `${response.request().method()} ${path} ${response.status()}`;
      if (response.status() >= 400 && !(failure === 'GET /api/v1/session 401')) failures.push(failure);
    });
    const throttleRefusals: string[] = [];
    return { context, actor, issues, failures, throttleRefusals, setAcceptRefreshFailureActive: (active: boolean) => { acceptRefreshFailureActive = active; }, setInvalidInviteFailureActive: (active: boolean) => { invalidInviteFailureActive = active; }, assertClean: (expectedFailures: string[]) => {
      expect(issues).toEqual([]);
      expect([...failures].sort()).toEqual([...expectedFailures, ...throttleRefusals].sort());
    } };
  };
  const signIntoExisting = async ({ actor, throttleRefusals }: { actor: Page; throttleRefusals: string[] }, loginName: string) => {
    await actor.goto('/');
    throttleRefusals.push(...await formSignIn(actor, loginName, existingAccountPassword));
    await expect(accountMenu(actor)).toBeVisible();
  };
  const member = await makeActor();
  try {
    const first = await createInvite();
    await member.actor.goto(first.link);
    await member.actor.locator('#invite-login').fill('g4_member_e2e');
    await member.actor.locator('#invite-password').fill(`${memberPassword}`);
    member.throttleRefusals.push(...await createInvitedAccount(member.actor, 'g4_member_e2e', `${memberPassword}`));
    await expect(member.actor.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
    const beforeResponse = await member.actor.request.get('/api/v1/session');
    expect(beforeResponse.status()).toBe(200);
    const before = await beforeResponse.json() as { defaultHouseholdId: string; login: string };
    expect(before).toMatchObject({ login: 'g4_member_e2e', defaultHouseholdId: householdId });
    const membersBeforeAlreadyMember = await listOwnerMembers();
    expect(membersBeforeAlreadyMember.filter(member => member.login === 'g4_member_e2e' && member.role === 'member')).toHaveLength(1);
    await page.goto('/members');
    await waitForSettledHouseholdRequests(page);
    await expect(page.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
    await expect(page.getByRole('heading', { name: en['members.invitations.title'] })).toBeVisible();
    await waitForSettledHouseholdRequests(page);
    // The settled list shows exactly what the API reports as visible (the screen hides expired invitations): its
    // first row, or the empty state. The rows may all be accepted, without a Revoke action; no earlier step is
    // assumed to have left a pending invitation in this household.
    const visibleInvitations = await page.request.get(`${invitationPath}?includeExpired=false`);
    expect(visibleInvitations.status()).toBe(200);
    const invitationHistory = page.getByRole('main').getByRole('list', { name: en['members.invitations.title'], exact: true });
    if (((await visibleInvitations.json()) as { items: OwnerInvitation[] }).items.length) await expect(invitationHistory.getByRole('listitem').first()).toBeVisible();
    else await expect(page.getByText(en['members.invitations.empty'], { exact: true })).toBeVisible();
    const memberInvite = await page.request.post(invitationPath, { headers: { Origin: baseURL, 'Idempotency-Key': `g4-n25-${crypto.randomUUID()}` }, data: {} });
    expect(memberInvite.status()).toBe(201);
    const memberInviteBody = await memberInvite.json() as { id: string; token: string };
    expect(memberInviteBody.id).toMatch(/^[0-9a-f-]{36}$/);
    const memberInviteLink = `${baseURL}/invite#${memberInviteBody.token}`;
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
    await expect(page.getByRole('heading', { name: en['members.invitations.title'] })).toBeVisible();
    await waitForSettledHouseholdRequests(page);
    const memberInviteRows = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: en['members.invitation.revoke'] }) });
    await expect(memberInviteRows.first()).toBeVisible();
    const ownerInvitations = await listOwnerInvitations(memberInviteBody.token);
    expect(ownerInvitations.some(invitation => invitation.id === memberInviteBody.id)).toBe(true);
    await expect(page.getByRole('textbox', { name: en['members.invite.link'] })).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(memberInviteBody.token);
    await member.actor.goto(memberInviteLink);
    await expect(member.actor.getByRole('heading', { level: 1, name: en['invite.signedIn.title'].replace('{{login}}', 'g4_member_e2e') })).toBeVisible();
    await member.actor.getByRole('button', { name: en['invite.join'] }).click();
    await expect(member.actor.getByRole('status')).toContainText(en['invite.error.alreadyMember']);
    await expect(member.actor.getByRole('link', { name: en['invite.home'] })).toBeVisible();
    const afterResponse = await member.actor.request.get('/api/v1/session');
    expect(afterResponse.status()).toBe(200);
    const afterSession = await afterResponse.json() as { defaultHouseholdId: string; login: string };
    expect(afterSession).toMatchObject({ login: before.login, defaultHouseholdId: before.defaultHouseholdId });
    await expectInvitationStatus(memberInviteBody.id, 'pending');
    const membersAfterAlreadyMember = await listOwnerMembers();
    expect(membersAfterAlreadyMember.filter(member => member.login === 'g4_member_e2e' && member.role === 'member')).toHaveLength(1);
    member.assertClean(['POST /api/v1/invitations/accept 409']);
  } finally { await member.context.close(); }

  // An existing account joins a second household: the invitation is a membership, not a conflict.
  const joinInvite = await createInvite();
  const joining = await makeActor();
  try {
    await signIntoExisting(joining, 'existing_conflict_e2e');
    await waitForSettledHome(joining.actor, 'Conflict household');
    await expect(joining.actor.getByRole('banner').getByRole('button', { name: en['header.menu'].replace('{{login}}', 'existing_conflict_e2e'), exact: true })).toBeVisible();
    const beforeJoinSession = await joining.actor.request.get('/api/v1/session');
    expect(beforeJoinSession.status()).toBe(200);
    expect((await beforeJoinSession.json() as { defaultHouseholdId: string }).defaultHouseholdId).toBe(conflictHouseholdId);
    // Before joining, the invited household is not reachable through this account's own browser context.
    expect((await joining.actor.request.get(`/api/v1/households/${householdId}/items`)).status()).toBe(404);
    await joining.actor.goto(joinInvite.link);
    await expect(joining.actor.getByRole('heading', { level: 1, name: en['invite.signedIn.title'].replace('{{login}}', 'existing_conflict_e2e') })).toBeVisible();
    await waitForSettledHouseholdRequests(joining.actor);
    const joinAcceptResponse = joining.actor.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/invitations/accept');
    await joining.actor.getByRole('button', { name: en['invite.join'] }).click();
    const joinAccept = await joinAcceptResponse;
    expect(joinAccept.status()).toBe(201);
    // The rebuilt session names the joined household, so Home and the shell header land there.
    await waitForSettledHome(joining.actor, householdName);
    const joinedSessionResponse = await joining.actor.request.get('/api/v1/session');
    expect(joinedSessionResponse.status()).toBe(200);
    expect((await joinedSessionResponse.json() as { defaultHouseholdId: string }).defaultHouseholdId).toBe(householdId);
    const householdsResponse = await joining.actor.request.get('/api/v1/households');
    expect(householdsResponse.status()).toBe(200);
    const householdList = await householdsResponse.json() as { items: Array<{ id: string; name: string; viewerRole: string }>; nextCursor: string | null };
    expect(householdList.items).toHaveLength(2);
    expect(householdList.nextCursor).toBeNull();
    // Each membership keeps its own independent role: admin in the original, member in the invited household.
    expect(householdList.items.find(item => item.id === conflictHouseholdId)).toMatchObject({ name: 'Conflict household', viewerRole: 'admin' });
    expect(householdList.items.find(item => item.id === householdId)).toMatchObject({ name: householdName, viewerRole: 'member' });
    // Membership is the only authorization input: the joined household's records are readable now.
    expect((await joining.actor.request.get(`/api/v1/households/${householdId}/items`)).status()).toBe(200);
    // The original membership still authorizes on its own: switching the default is a hint, not a revocation.
    const originalHousehold = await joining.actor.request.get(`/api/v1/households/${conflictHouseholdId}`);
    expect(originalHousehold.status()).toBe(200);
    expect(await originalHousehold.json()).toMatchObject({ id: conflictHouseholdId, viewerRole: 'admin' });
    await expectInvitationStatus(joinInvite.id, 'accepted');
    const listedJoinMembers = await listOwnerMembers();
    expect(listedJoinMembers.filter(member => member.login === 'existing_conflict_e2e' && member.role === 'member')).toHaveLength(1);
    await waitForSettledHouseholdRequests(joining.actor);

    // Switching households through the top bar: the panel lists both memberships, choosing the other one persists
    // the choice on the server and lands on that household's Home, even when it is chosen from another route.
    await joining.actor.goto('/members');
    await expect(joining.actor.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
    await waitForSettledHouseholdRequests(joining.actor);
    const joinedTrigger = joining.actor.getByRole('banner').getByRole('button', { name: householdSelector(householdName) });
    await joinedTrigger.click();
    const switchPanel = joining.actor.getByRole('group', { name: householdSelector(householdName) });
    await expect(switchPanel.locator('[aria-current="true"]')).toContainText(householdName);
    const conflictOption = switchPanel.getByRole('button', { name: 'Conflict household', exact: true });
    await expect(conflictOption).toBeVisible();
    await expect(switchPanel.getByRole('button', { name: householdName, exact: true }), 'the active household is not offered as a switch').toHaveCount(0);
    // Defensive: the switch panel lives in the header outside any entry animation; measure at rest like every target check.
    await waitForSettledAnimations(joining.actor);
    const switchBox = await conflictOption.boundingBox();
    expect(switchBox?.height ?? 0, 'household switch rows are 44 px touch targets').toBeGreaterThanOrEqual(44);
    const switchResponse = joining.actor.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === '/api/v1/session');
    const conflictItemsRead = joining.actor.waitForResponse(response => response.request().method() === 'GET' && new URL(response.url()).pathname.startsWith(`/api/v1/households/${conflictHouseholdId}/items`));
    await conflictOption.click();
    const switched = await switchResponse;
    expect(switched.status()).toBe(200);
    expect(switched.request().postDataJSON()).toEqual({ defaultHouseholdId: conflictHouseholdId });
    expect((await conflictItemsRead).status()).toBe(200);
    await waitForSettledHome(joining.actor, 'Conflict household');
    await expect(joining.actor).toHaveURL(`${baseURL}/`);
    await expect(joining.actor.getByRole('heading', { level: 1, name: homeHeadings })).toBeFocused();
    const switchedSession = await joining.actor.request.get('/api/v1/session');
    expect((await switchedSession.json() as { defaultHouseholdId: string }).defaultHouseholdId).toBe(conflictHouseholdId);
    // The choice is stored on the server, so a reload keeps the chosen household.
    await joining.actor.reload();
    await waitForSettledHome(joining.actor, 'Conflict household');

    // And back again with the keyboard alone: Enter opens the panel, Tab reaches the other household, Enter picks it.
    const conflictTrigger = joining.actor.getByRole('banner').getByRole('button', { name: householdSelector('Conflict household') });
    await conflictTrigger.focus();
    await joining.actor.keyboard.press('Enter');
    const backPanel = joining.actor.getByRole('group', { name: householdSelector('Conflict household') });
    const backOption = backPanel.getByRole('button', { name: householdName, exact: true });
    await expect(backOption).toBeVisible();
    await joining.actor.keyboard.press('Tab');
    await expect(backOption).toBeFocused();
    const backResponse = joining.actor.waitForResponse(response => response.request().method() === 'PATCH' && new URL(response.url()).pathname === '/api/v1/session');
    await joining.actor.keyboard.press('Enter');
    expect((await backResponse).status()).toBe(200);
    await waitForSettledHome(joining.actor, householdName);
    const backSession = await joining.actor.request.get('/api/v1/session');
    expect((await backSession.json() as { defaultHouseholdId: string }).defaultHouseholdId).toBe(householdId);
    // A reminder email links to an item of the household it is not using. The link names that household, the reader
    // is switched there, the item shows, and the parameter is gone from the address.
    const linkSuffix = crypto.randomUUID().slice(0, 8);
    const conflictSubject = await joining.actor.request.post(`/api/v1/households/${conflictHouseholdId}/subjects`, {
      headers: { Origin: baseURL, 'Idempotency-Key': `e2e-n25-link-subject-${linkSuffix}` }, data: { name: `Link ${linkSuffix}`, type: 'home' },
    });
    expect(conflictSubject.status()).toBe(201);
    const linkedSubjectId = (await conflictSubject.json() as { id: string }).id;
    const linkedItem = await joining.actor.request.post(`/api/v1/households/${conflictHouseholdId}/items`, {
      headers: { Origin: baseURL, 'Idempotency-Key': `e2e-n25-link-item-${linkSuffix}` }, data: { title: `Reminder link ${linkSuffix}`, subjectId: linkedSubjectId, recurrence: null },
    });
    expect(linkedItem.status()).toBe(201);
    const linkedItemId = (await linkedItem.json() as { id: string }).id;
    await joining.actor.goto(`/items/${linkedItemId}?household=${conflictHouseholdId}&x=kept`);
    await expect(joining.actor.getByRole('heading', { level: 1, name: `Reminder link ${linkSuffix}` })).toBeVisible();
    await expect(joining.actor).toHaveURL(`${baseURL}/items/${linkedItemId}?x=kept`);
    const linkedSession = await joining.actor.request.get('/api/v1/session');
    expect((await linkedSession.json() as { defaultHouseholdId: string }).defaultHouseholdId).toBe(conflictHouseholdId);
    // The email's Home link works the same way, and returns this journey to the household it started from.
    await joining.actor.goto(`/?household=${householdId}`);
    await waitForSettledHome(joining.actor, householdName);
    await expect(joining.actor).toHaveURL(`${baseURL}/`);
    // The server, not the panel, decides what may be chosen: a household this account does not belong to is refused
    // with the uniform 422 and the stored choice stays where it was.
    const foreignSwitch = await joining.actor.request.patch('/api/v1/session', { headers: { Origin: baseURL }, data: { defaultHouseholdId: foreignHouseholdId } });
    expect(foreignSwitch.status()).toBe(422);
    expect(await foreignSwitch.json()).toMatchObject({ code: 'invalid_reference', field: 'defaultHouseholdId' });
    const afterForeign = await joining.actor.request.get('/api/v1/session');
    expect((await afterForeign.json() as { defaultHouseholdId: string }).defaultHouseholdId).toBe(householdId);
    // Switching never changed either membership or its role.
    const afterSwitchList = await (await joining.actor.request.get('/api/v1/households')).json() as { items: Array<{ id: string; viewerRole: string }> };
    expect(afterSwitchList.items.map(item => [item.id, item.viewerRole]).sort()).toEqual([[conflictHouseholdId, 'admin'], [householdId, 'member']].sort());
    await waitForSettledHouseholdRequests(joining.actor);
    joining.assertClean([]);
  } finally { await joining.context.close(); }

  const freeInvite = await createInvite();
  const free = await makeActor();
  try {
    await signIntoExisting(free, 'existing_free_e2e');
    await expect(free.actor.getByRole('heading', { level: 1, name: en['home.noHousehold.title'] })).toBeVisible();
    await free.actor.goto(freeInvite.link);
    await expect(free.actor.getByRole('heading', { level: 1, name: en['invite.signedIn.title'].replace('{{login}}', 'existing_free_e2e') })).toBeVisible();
    await waitForSettledHouseholdRequests(free.actor);
    const sessionPath = '/api/v1/session';
    let injectedRefreshFailure = false;
    const freeFailuresBeforeRefresh = free.failures.length;
    const rejectFirstRefresh = async (route: import('@playwright/test').Route) => {
      if (route.request().method() === 'GET' && !injectedRefreshFailure) {
        injectedRefreshFailure = true;
        return route.fulfill({ status: 503, contentType: 'application/problem+json', body: JSON.stringify(problem503) });
      }
      return route.fallback();
    };
    await free.actor.route(new RegExp(`^${escapeRegExp(baseURL)}${escapeRegExp(sessionPath)}$`), rejectFirstRefresh);
    free.setAcceptRefreshFailureActive(true);
    const acceptResponsePromise = free.actor.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/invitations/accept');
    await free.actor.getByRole('button', { name: en['invite.join'], exact: true }).click();
    const acceptedResponse = await acceptResponsePromise;
    expect(acceptedResponse.status()).toBe(201);
    const acceptedNotice = free.actor.getByRole('status').filter({ hasText: en['invite.error.accepted'] });
    await expect(acceptedNotice).toBeVisible();
    await expect(acceptedNotice).toBeFocused();
    await expect(free.actor.getByRole('button', { name: en['invite.continue'], exact: true })).toBeVisible();
    await expectInvitationStatus(freeInvite.id, 'accepted');
    const joinedBeforeContinue = await listOwnerMembers();
    expect(joinedBeforeContinue.filter(member => member.login === 'existing_free_e2e' && member.role === 'member')).toHaveLength(1);
    free.setAcceptRefreshFailureActive(false);
    await free.actor.unroute(new RegExp(`^${escapeRegExp(baseURL)}${escapeRegExp(sessionPath)}$`), rejectFirstRefresh);
    const continueSessionPromise = free.actor.waitForResponse(response => response.request().method() === 'GET' && new URL(response.url()).pathname === sessionPath);
    await free.actor.getByRole('button', { name: en['invite.continue'], exact: true }).click();
    const continuedSessionResponse = await continueSessionPromise;
    expect(continuedSessionResponse.status()).toBe(200);
    await expect(free.actor.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
    expect(free.failures.slice(freeFailuresBeforeRefresh)).toEqual(['GET /api/v1/session 503']);
    const freeSession = await free.actor.request.get('/api/v1/session');
    expect(freeSession.status()).toBe(200);
    expect((await freeSession.json() as { defaultHouseholdId: string }).defaultHouseholdId).toBe(householdId);
    await free.actor.getByRole('link', { name: en['home.members'], exact: true }).click();
    await expect(free.actor.getByRole('listitem').filter({ hasText: 'existing_free_e2e' })).toContainText(en['members.role.member']);
    await free.actor.goto(freeInvite.link);
    await expect(free.actor.getByRole('heading', { level: 1, name: en['invite.signedIn.title'].replace('{{login}}', 'existing_free_e2e') })).toBeVisible();
    free.setInvalidInviteFailureActive(true);
    await free.actor.getByRole('button', { name: en['invite.join'] }).click();
    await expect(free.actor.getByRole('status')).toContainText(en['invite.error.invalid']);
    free.setInvalidInviteFailureActive(false);
    await expectInvitationStatus(freeInvite.id, 'accepted');
    const listedMembers = await listOwnerMembers();
    expect(listedMembers.find(member => member.login === 'existing_free_e2e')?.role).toBe('member');
    await waitForSettledHouseholdRequests(free.actor);
    free.assertClean(['GET /api/v1/session 503', 'POST /api/v1/invitations/accept 404']);
  } finally { await free.context.close(); }

  // A carried invitation survives the provider round trip: the first login joins the household directly.
  const provider = 'OIDC Smoke Provider';
  const issuer = process.env.E2E_OIDC_ISSUER;
  if (!issuer) throw new Error('E2E_OIDC_ISSUER is required; run scripts/e2e-smoke.sh');
  const carryInviteResponse = await page.request.post(invitationPath, {
    headers: { Origin: baseURL, 'Idempotency-Key': `g4-oidc-carry-${crypto.randomUUID()}` }, data: {},
  });
  expect(carryInviteResponse.status(), 'create OIDC carry-over invitation').toBe(201);
  const carryInvite = await carryInviteResponse.json() as { id: string; token: string };
  // Set once the carried sign-in is proven; the rename step at the end of this test renames exactly this account.
  let carriedAccount: { userId: string; login: string } | undefined;
  const carryContext = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'Europe/Prague', storageState: signedOut });
  const carry = await carryContext.newPage();
  const carryIssues: string[] = [];
  carry.on('console', (message) => {
    if (message.type() !== 'error') return;
    const path = new URL(message.location().url || 'about:blank').pathname;
    if (path === '/api/v1/session') return;
    carryIssues.push(`console: ${message.text()}`);
  });
  carry.on('pageerror', (error) => carryIssues.push(`pageerror: ${error.message}`));
  try {
    await carry.goto(`${baseURL}/invite#${carryInvite.token}`);
    await expect(carry.getByRole('heading', { level: 1, name: en['invite.title'] })).toBeVisible();
    await carry.route(`${issuer}/authorize**`, (route) => route.continue({ url: `${route.request().url()}&sub=invited-subject` }));
    await carry.getByRole('button', { name: en['invite.oidc.submit'].replace('{{provider}}', provider) }).click();
    await expect(carry.getByText(en['oidc.continue.invitation'], { exact: true })).toBeVisible();
    await carry.getByRole('button', { name: en['oidc.continue.create.action'], exact: true }).click();
    await expect(carry.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
    await expect(carry.getByText(en['home.notice.invitationAccepted'], { exact: true })).toBeVisible();
    const carriedResponse = await carry.request.get('/api/v1/session');
    expect(carriedResponse.status()).toBe(200);
    const carried = await carriedResponse.json() as { defaultHouseholdId?: string; login: string; userId: string };
    expect(carried.defaultHouseholdId).toBe(householdId);
    expect(carried.login).toMatch(/^member-/);
    await expectInvitationStatus(carryInvite.id, 'accepted');
    expect(carryIssues).toEqual([]);
    carriedAccount = { userId: carried.userId, login: carried.login };
  } finally { await carryContext.close(); }

  // The installation administrator renames the SSO-only account that the carried sign-in just created (ADR 0028). The
  // administrator is the bootstrap instance administrator, owner_e2e: it has a local password, so the server refuses its
  // own rename. Every outcome is read back through the API, not taken from the toast.
  const renamed = carriedAccount;
  if (!renamed) throw new Error('the carried sign-in did not record its account');
  const renamedLogin = 'member_renamed_e2e';
  const directoryPath = '/api/v1/admin/accounts';
  const adminContext = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'America/New_York', storageState: signedOut });
  const adminPage = await adminContext.newPage();
  const adminLedger = pageLedger(adminPage, 'n25 login rename');
  try {
    await signInSession(adminContext.request, baseURL, 'owner_e2e', required('E2E_OWNER_PASSWORD'));
    const adminSession = await adminContext.request.get('/api/v1/session');
    expect(adminSession.status()).toBe(200);
    const adminBody = await adminSession.json() as { userId: string; instanceAdmin: boolean };
    expect(adminBody.instanceAdmin, 'owner_e2e holds the installation capability').toBe(true);
    /** The directory's own answer for one needle: the server-side substring search, never the rendered rows. */
    const directory = async (needle: string) => {
      const response = await adminContext.request.get(`${directoryPath}?limit=20&q=${encodeURIComponent(needle)}`);
      expect(response.status()).toBe(200);
      return (await response.json() as { items: Array<{ userId: string; login: string; loginRenameable: boolean; instanceAdmin: boolean; lastActivityAt: string | null }> }).items;
    };

    await adminPage.goto('/admin/accounts');
    await expect(adminPage.getByRole('heading', { level: 1, name: en['install.page.title'] })).toBeVisible();
    const rows = adminPage.getByRole('main').getByRole('table', { name: en['admin.list.title'] }).locator('tbody tr');
    const searchField = adminPage.getByLabel(en['install.add.query'], { exact: true });
    const searchButton = adminPage.getByRole('button', { name: en['install.add.search'], exact: true });
    /** The one row whose login is exactly this one: the search is a substring match. */
    const rowFor = (login: string) => rows
      .filter({ has: adminPage.locator('[data-install-login]', { hasText: new RegExp(`^${escapeRegExp(login)}$`) }) });

    // The SSO-only account: rename it through the dialog, at 320 CSS px.
    await searchField.fill(renamed.login);
    await searchButton.click();
    await expect(rowFor(renamed.login)).toHaveCount(1);
    await chooseAccountRowAction(adminPage, renamed.login, en['install.accounts.rename.action']);
    const dialog = adminPage.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: en['install.accounts.rename.title'].replace('{{login}}', renamed.login) })).toBeVisible();
    const loginField = dialog.getByLabel(en['install.accounts.rename.field'], { exact: true });
    await expect(loginField).toBeFocused();
    await adminPage.setViewportSize({ width: 320, height: 640 });
    expect(await adminPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '320px rename page overflow').toBeLessThanOrEqual(0);
    expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth), '320px rename dialog overflow').toBeLessThanOrEqual(0);
    await expectNoAxeViolations(adminPage, 'admin-installation-login-rename-dialog');
    await loginField.fill(renamedLogin);
    await dialog.getByRole('button', { name: en['install.accounts.rename.action'], exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(adminPage.getByText(en['install.notice.renamed'].replace('{{login}}', renamedLogin), { exact: true })).toBeVisible();

    // The persisted outcome: the same account carries the new login, and the old login resolves to nobody.
    expect((await directory(renamedLogin)).filter((item) => item.login === renamedLogin), 'the directory lists the new login on the same account')
      .toEqual([{
        userId: renamed.userId, login: renamedLogin, loginRenameable: true, instanceAdmin: false,
        // This account signed in above and made requests with its session, so the server has its activity (ADR 0030).
        lastActivityAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/),
      }]);
    // The list still answers the old login's search, so the renamed row is found by searching for the new one.
    await searchField.fill(renamedLogin);
    await searchButton.click();
    await expect(rowFor(renamedLogin).locator('[data-install-activity] time')).toHaveAttribute('datetime', (await directory(renamedLogin))[0].lastActivityAt!);
    expect((await directory(renamed.login)).filter((item) => item.login === renamed.login), 'the old login no longer resolves').toEqual([]);

    // The administrator's own password account: no rename action on its row, the advisory flag is false, and the server refuses.
    await searchField.fill('owner_e2e');
    await searchButton.click();
    await expect(rowFor('owner_e2e')).toHaveCount(1);
    await expect((await openRowMenu(adminPage, 'owner_e2e')).locator('a, button')).toHaveText([en['accountAiApps.open']]);
    const ownEntry = (await directory('owner_e2e')).find((item) => item.login === 'owner_e2e');
    expect(ownEntry?.loginRenameable, 'a local-password account is not renameable').toBe(false);
    const refused = await adminContext.request.patch(`${directoryPath}/${adminBody.userId}`, {
      headers: { Origin: baseURL }, data: { login: 'owner_renamed_e2e', currentLogin: 'owner_e2e' },
    });
    expect(refused.status()).toBe(409);
    expect((await refused.json() as { code: string }).code).toBe('login_not_renameable');
    expect((await directory('owner_e2e')).find((item) => item.login === 'owner_e2e')?.userId, 'the refused rename left the password account in place').toBe(adminBody.userId);
    adminLedger.assertClean([]);
  } finally { await adminContext.close(); }

  // The renamed person signs in again through the same provider subject: the same account, under the new login.
  const renamedContext = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'Europe/Prague', storageState: signedOut });
  const renamedPage = await renamedContext.newPage();
  const renamedIssues: string[] = [];
  renamedPage.on('console', (message) => {
    if (message.type() !== 'error') return;
    const path = new URL(message.location().url || 'about:blank').pathname;
    if (path === '/api/v1/session') return;
    renamedIssues.push(`console: ${message.text()}`);
  });
  renamedPage.on('pageerror', (error) => renamedIssues.push(`pageerror: ${error.message}`));
  try {
    await renamedPage.goto('/');
    await renamedPage.route(`${issuer}/authorize**`, (route) => route.continue({ url: `${route.request().url()}&sub=invited-subject` }));
    await renamedPage.getByRole('button', { name: en['login.oidc.submit'].replace('{{provider}}', provider), exact: true }).click();
    await expect(renamedPage.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
    const again = await (await renamedPage.request.get('/api/v1/session')).json() as { userId: string; login: string; signInMethod: string };
    expect(again.userId, 'the repeat single sign-on resolves to the same account').toBe(renamed.userId);
    expect(again.login, 'the repeat single sign-on keeps the renamed login').toBe(renamedLogin);
    expect(again.signInMethod).toBe('oidc');
    expect(renamedIssues).toEqual([]);
  } finally { await renamedContext.close(); }
});
