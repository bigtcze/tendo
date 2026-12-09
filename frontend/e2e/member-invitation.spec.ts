import { expect } from '@playwright/test';
import { en } from '../src/i18n/en';
import { expectNoAxeViolations } from './a11y';
import { assertFieldsAtLeast16px } from './visual/capture';
import { createInvitedAccount, formSignIn, newAccountAcceptPath, submitNewAccountInvite, homeHeadings, ownedHouseholdTest, required, signOutFromMenu, trackInFlightApiFetches, waitForSettledHouseholdRequests } from './appPage';
import { pageLedger } from './pageLedger';

// n7: an administrator invites a second person, who creates an account at /invite and joins as a member with
// member-only access. The spec owns a runner-seeded household (scripts/e2e_db_fixtures.py) whose administrator signs in
// with a local password; it reads no journey state and the owner page starts with no invitations. The member accounts
// it creates (`member_e2e`; `member_e2e_two` is refused) belong to this household alone, and nothing else reads them.
//
// It spends two of the five new-account invitation acceptances the server admits per client IP and minute: the
// accepted first link and the refused revoked one. The same budget is shared with n7g/n7h, n25 and n7i
// (admin-membership-removal.spec.ts), so both submissions wait out a throttle refusal (submitNewAccountInvite).
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const householdId = required('E2E_MEMBER_INVITE_HOUSEHOLD_ID');
const adminLogin = required('E2E_MEMBER_INVITE_ADMIN_LOGIN');
const memberLogin = 'member_e2e';
const memberPassword = `${existingAccountPassword}-member`;
// The anonymous page's own session probe on each signed-out document load.
const bootProbe = 'GET /api/v1/session 401';

const test = ownedHouseholdTest(baseURL, adminLogin, existingAccountPassword);

test('n7. an owner invites a second person who joins as a member with member-only access', async ({ page, browser }) => {
  // The member's two new-account acceptances and its two sign-ins may each have to wait out a shared one-minute
  // throttle window (acceptance or sign-in).
  // Only earlier specs fill the per-IP sign-in and acceptance windows (one worker), so the first one-minute throttle
  // wait drains both and this test's own attempts stay within them; the budget covers that one wait.
  test.setTimeout(225_000);
  await page.goto('/');
  await page.getByRole('link', { name: en['home.members'], exact: true }).click();
  await expect(page).toHaveURL(/\/members$/);
  await expect(page.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
  const memberList = page.getByRole('main').getByRole('list', { name: en['members.list.title'] });
  const ownerRow = memberList.getByRole('listitem').filter({ hasText: adminLogin });
  await expect(ownerRow).toContainText(en['members.role.admin']);
  await expect(ownerRow).toContainText(en['members.you']);

  await page.getByRole('button', { name: en['members.invite.action'] }).click();
  const inviteField = page.getByRole('textbox', { name: en['members.invite.link'] });
  const firstLink = await inviteField.inputValue();
  await assertFieldsAtLeast16px(page, 'members owner invite link');
  expect(firstLink.startsWith(`${baseURL}/invite#`)).toBe(true);
  expect(new URL(firstLink).hash).toMatch(/^#[A-Za-z0-9_-]{43}$/);
  const invitationList = page.getByRole('heading', { name: en['members.invitations.title'] }).locator('..');
  await expect(invitationList).toContainText(en['members.invitation.status.pending']);
  await expectNoAxeViolations(page, 'members-owner-invite-link');
  // Row indexes below address the Members UI list, which hides expired invitations.
  const visibleInvitationPath = `/api/v1/households/${householdId}/invitations?includeExpired=false`;
  const beforeSecondInvite = (await (await page.request.get(visibleInvitationPath)).json()).items as Array<{ id: string }>;

  await page.getByRole('button', { name: en['members.invite.action'] }).click();
  const secondLink = await inviteField.inputValue();
  expect(secondLink).not.toBe(firstLink);
  const afterSecondInvite = (await (await page.request.get(visibleInvitationPath)).json()).items as Array<{ id: string }>;
  const secondInviteId = afterSecondInvite.find((item) => !beforeSecondInvite.some((existing) => existing.id === item.id))?.id;
  expect(secondInviteId).toBeTruthy();
  const secondInviteIndex = afterSecondInvite.findIndex((item) => item.id === secondInviteId);
  const invitationRows = invitationList.locator('ul').getByRole('listitem');
  await invitationRows.nth(secondInviteIndex).getByRole('button', { name: en['members.invitation.revoke'] }).click();
  await invitationRows.nth(secondInviteIndex).getByRole('button', { name: en['members.invitation.yes'] }).click();
  await expect(invitationList).toContainText(en['members.invitation.status.revoked']);

  // A signed-out browser: ownedHouseholdTest's storageState would otherwise carry the administrator's session here too.
  const memberContext = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'Europe/Prague', storageState: { cookies: [], origins: [] } });
  const memberPage = await memberContext.newPage();
  try {
    await trackInFlightApiFetches(memberPage);
    // The member page is judged exactly: each failure below is announced where it is provoked and pinned at the end.
    const memberLedger = pageLedger(memberPage, 'member page');
    memberLedger.allow('/api/v1/session', 401);
    memberLedger.allow('/api/v1/session', 429);
    memberLedger.allow(newAccountAcceptPath, 429);
    await memberPage.goto(firstLink);
    expect(new URL(memberPage.url()).pathname).toBe('/invite');
    await expect(memberPage.getByRole('heading', { level: 1, name: en['invite.title'] })).toBeVisible();
    await expect(memberPage.locator('#invite-login')).toBeVisible();
    await expectNoAxeViolations(memberPage, 'invite-accept-new-account');
    await memberPage.locator('#invite-login').fill(memberLogin);
    await memberPage.locator('#invite-password').fill(memberPassword);
    const memberThrottleRefusals = await createInvitedAccount(memberPage, memberLogin, memberPassword);
    await expect(memberPage.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
    await expect(memberPage.locator('body')).not.toContainText(householdId);

    await memberPage.getByRole('link', { name: en['home.members'], exact: true }).click();
    await expect(memberPage.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
    await waitForSettledHouseholdRequests(memberPage);
    const memberRows = memberPage.getByRole('main').getByRole('list', { name: en['members.list.title'] });
    await expect(memberRows.getByRole('listitem').filter({ hasText: adminLogin })).toContainText(en['members.role.admin']);
    await expect(memberRows.getByRole('listitem').filter({ hasText: memberLogin })).toContainText(en['members.role.member']);
    await expect(memberPage.getByRole('button', { name: en['members.invite.action'] })).toHaveCount(0);
    await expect(memberPage.getByRole('heading', { name: en['members.help.title'] })).toBeVisible();
    await expect(memberPage.getByText(en['members.help.body'])).toBeVisible();

    await signOutFromMenu(memberPage);
    await expect(memberPage.getByRole('heading', { name: en['login.title'] })).toBeVisible();
    // The revoked link refuses a new account with the same uniform 404 as any unusable token.
    memberLedger.allow(newAccountAcceptPath, 404);
    await memberPage.goto(secondLink);
    await memberPage.locator('#invite-login').fill('member_e2e_two');
    await memberPage.locator('#invite-password').fill(`${memberPassword}-two`);
    const revokedAttempt = await submitNewAccountInvite(memberPage, 'member_e2e_two');
    expect(revokedAttempt.answer.status(), 'the revoked link refuses a new account').toBe(404);
    memberThrottleRefusals.push(...revokedAttempt.refusals);
    await expect(memberPage.getByRole('status')).toContainText(en['invite.error.invalid']);
    await expect(memberPage.locator('#invite-login')).toHaveCount(0);
    await memberPage.goto('/');
    memberThrottleRefusals.push(...await formSignIn(memberPage, memberLogin, memberPassword));
    await expect(memberPage.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();

    const invitationPath = `/api/v1/households/${householdId}/invitations`;
    const forbiddenList = await memberPage.request.get(invitationPath);
    expect(forbiddenList.status()).toBe(403);
    expect((await forbiddenList.json()).code).toBe('owner_required');
    const forbiddenCreate = await memberPage.request.post(invitationPath, { headers: { Origin: baseURL, 'Idempotency-Key': 'e2e-member-try' }, data: {} });
    expect(forbiddenCreate.status()).toBe(403);
    expect((await forbiddenCreate.json()).code).toBe('owner_required');
    const memberSessionResponse = await memberPage.request.get('/api/v1/session');
    expect((await memberSessionResponse.json()).defaultHouseholdId).toBe(householdId);
    expect((await memberPage.request.get(`/api/v1/households/${householdId}/items`)).status()).toBe(200);

    await page.goto('/members');
    await expect(page.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
    const refreshedInvitations = page.getByRole('heading', { name: en['members.invitations.title'] }).locator('..');
    await expect(refreshedInvitations).toContainText(en['members.invitation.status.accepted']);
    await expect(page.getByRole('main').getByRole('list', { name: en['members.list.title'] }).getByRole('listitem').filter({ hasText: memberLogin })).toContainText(en['members.role.member']);

    // The used link refuses the signed-in member's Join with the same uniform 404.
    memberLedger.allow('/api/v1/invitations/accept', 404);
    await memberPage.goto(firstLink);
    await memberPage.getByRole('button', { name: en['invite.join'] }).click();
    const usedTokenNotice = memberPage.getByRole('status');
    await expect(usedTokenNotice).toContainText(en['invite.error.invalid']);
    // The member page's complete set of failed responses: the signed-out boot probe of the first link, of the revoked
    // link after signing out and of Home before the form sign-in, both refused invitation tokens, and any sign-in
    // throttle refusals waited out.
    memberLedger.assertClean([
      bootProbe, bootProbe, bootProbe,
      'POST /api/v1/auth/invitations/accept 404',
      'POST /api/v1/invitations/accept 404',
      ...memberThrottleRefusals,
    ]);
  } finally {
    await memberContext.close();
  }

  await page.getByRole('button', { name: en['members.invite.action'] }).click();
  const mobileInviteField = page.getByRole('textbox', { name: en['members.invite.link'] });
  await expect(mobileInviteField).toBeVisible();
  await page.setViewportSize({ width: 360, height: 740 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, '360px horizontal overflow on members with an invite link').toBeLessThanOrEqual(0);
});
