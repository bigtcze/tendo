import { expect, test } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { waitForSettledAnimations } from './motion';
import { applyReadDelay, chooseAccountRowAction, formSignIn, homeHeadings, openRowMenu, required, signInSession, trackInFlightApiFetches, waitForSettledHome } from './appPage';
import { pageLedger } from './pageLedger';

// n7b: the household's Members page changes roles, refuses the last administrator, and stays closed to members. The spec
// owns a runner-seeded household (scripts/e2e_db_fixtures.py) whose administrator and ordinary member both have local
// passwords. It reads no journey state: the member is seeded, not invited by n7, and it ends as a member again.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const householdId = required('E2E_ADMIN_ROLES_HOUSEHOLD_ID');
const adminLogin = required('E2E_ADMIN_ROLES_ADMIN_LOGIN');
const memberLogin = required('E2E_ADMIN_ROLES_MEMBER_LOGIN');
const householdName = `${adminLogin} household`;
// The anonymous page's own session probe on boot.
const bootProbe = 'GET /api/v1/session 401';

test.use({ locale: 'en-US', timezoneId: 'America/New_York' });

test('n7b. the Admin center changes roles, refuses the last admin, and stays closed to members', async ({ page, browser }) => {
  // Includes room for the administrator's API sign-in and the member's form sign-in to each wait out the shared
  // sign-in throttle's one-minute window.
  test.setTimeout(270_000);
  const accountsPath = `/api/v1/households/${householdId}/accounts`;
  const installationHouseholdsPath = '/api/v1/admin/households';
  await applyReadDelay(page.context());
  await trackInFlightApiFetches(page);
  const adminLedger = pageLedger(page, 'administrator page');
  await signInSession(page.request, baseURL, adminLogin, existingAccountPassword);
  const adminSession = await page.request.get('/api/v1/session');
  expect(adminSession.status()).toBe(200);
  const ownerId = (await adminSession.json() as { userId: string }).userId;
  const ownerAccountPath = `${accountsPath}/${ownerId}`;

  // This test drives several viewports; the one it started with is restored even when an assertion fails.
  const originalViewport = page.viewportSize();
  try {
    await page.goto('/');
    await waitForSettledHome(page, householdName);
    const householdNav = page.getByRole('navigation', { name: en['nav.label'] });
    // A household administrator manages the household on Members; there is no Admin center entry for them.
    await expect(householdNav.getByRole('link', { name: en['nav.adminInstallation'], exact: true })).toHaveCount(0);
    await householdNav.getByRole('link', { name: en['home.members'], exact: true }).click();
    await expect(page).toHaveURL(/\/members$/);
    await expect(page.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
    const main = page.getByRole('main');
    const accounts = main.getByRole('list', { name: en['members.list.title'] });
    const ownerRow = accounts.getByRole('listitem').filter({ hasText: adminLogin });
    const memberRow = accounts.getByRole('listitem').filter({ hasText: memberLogin });
    await expect(ownerRow).toContainText(en['members.role.admin']);
    await expect(ownerRow).toContainText(en['members.you']);
    await expect(ownerRow).toContainText(en['admin.signIn.password']);
    await expect(memberRow).toContainText(en['members.role.member']);
    await expectNoAxeViolations(page, 'admin-center-owner');

    // Phones show Home, Items, People and Archive as tabs, then More. Account and Members open from the More sheet,
    // and the installation-wide Admin center is absent for a household administrator without the installation grant.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/account');
    await expect(page.getByRole('heading', { level: 1, name: en['account.title'] })).toBeVisible();
    await expect(page.locator(`nav[aria-label="${en['nav.label']}"] a:visible`)).toHaveCount(4);
    await expect(householdNav.getByRole('button', { name: en['nav.more'], exact: true })).toBeVisible();
    // Visual order is DOM order on phones: the tabs in the bar's order, Archive after People, More marked on Account.
    const phoneTabTargets = await householdNav.locator('a:visible, button[data-nav-more]:visible').evaluateAll((nodes) => nodes.map((node) => (
      node instanceof HTMLButtonElement ? 'more' : node.getAttribute('href')
    )));
    expect(phoneTabTargets, 'phone bar tabs in visual order').toEqual(['/', '/items', '/people', '/items?status=archived', 'more']);
    await expect(householdNav.getByRole('button', { name: en['nav.more'], exact: true })).toHaveAttribute('aria-current', 'true');
    // Each destination is visible exactly once on the phone bar: no href repeats among the visible links.
    const visibleHrefs = phoneTabTargets.filter((target) => target !== 'more');
    expect(new Set(visibleHrefs).size, `each phone destination once: ${visibleHrefs.join(', ')}`).toBe(visibleHrefs.length);
    // Every phone tab, More included, is a full 44 px target in both directions (UX.md "Touch targets").
    const phoneTabs = await householdNav.locator('a:visible, button:visible').evaluateAll((nodes) => nodes.map((node) => {
      const box = node.getBoundingClientRect();
      return { name: node.getAttribute('aria-label') ?? node.textContent ?? '', width: box.width, height: box.height };
    }));
    expect(phoneTabs).toHaveLength(5);
    for (const tab of phoneTabs) {
      expect(tab.width, `phone tab ${tab.name} width at 390`).toBeGreaterThanOrEqual(44);
      expect(tab.height, `phone tab ${tab.name} height at 390`).toBeGreaterThanOrEqual(44);
    }
    await expect(householdNav.getByRole('link', { name: en['nav.adminInstallation'], exact: true })).toHaveCount(0);
    await page.setViewportSize({ width: 320, height: 640 });
    // Members is not a phone tab: a phone reaches it from the More sheet, the way a user does. Account leads the sheet.
    await householdNav.getByRole('button', { name: en['nav.more'], exact: true }).click();
    const sheetLinks = await householdNav.locator('[id]:not([hidden]) a:visible').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href')));
    expect(sheetLinks, 'More sheet order').toEqual(['/account', '/members']);
    await householdNav.getByRole('link', { name: en['home.members'], exact: true }).click();
    await expect(page).toHaveURL(/\/members$/);
    await expect(page.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '320px Members overflow').toBeLessThanOrEqual(0);
    // The row's menu trigger is the control that must stay a full touch target at 320.
    const ownerControl = main.getByRole('button', { name: en['members.actions.label'].replace('{{login}}', adminLogin), exact: true });
    await waitForSettledAnimations(page);
    const controlBox = await ownerControl.boundingBox();
    expect(controlBox!.height, 'row menu target height at 320').toBeGreaterThanOrEqual(44);
    await page.setViewportSize({ width: 1280, height: 800 });

    // Promote the member, then prove the member really gains Members administration in another session.
    await chooseAccountRowAction(page, memberLogin, en['admin.action.promote']);
    const promoteDialog = page.getByRole('dialog');
    await expect(promoteDialog.getByRole('heading', { name: en['admin.dialog.promote.title'].replace('{{login}}', memberLogin) })).toBeVisible();
    await promoteDialog.getByRole('button', { name: en['admin.action.promote'], exact: true }).click();
    await expect(page.getByText(en['admin.notice.promoted'].replace('{{login}}', memberLogin))).toBeVisible();
    await expect(main.getByRole('listitem').filter({ hasText: memberLogin })).toContainText(en['members.role.admin']);

    const memberContext = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'Europe/Prague' });
    const memberPage = await memberContext.newPage();
    try {
      // The second session is judged like the first: its console errors and failed responses are checked too.
      await trackInFlightApiFetches(memberPage);
      const memberLedger = pageLedger(memberPage, 'member page');
      memberLedger.allow('/api/v1/session', 401);
      memberLedger.allow('/api/v1/session', 429);
      await memberPage.goto('/');
      const memberThrottleRefusals = await formSignIn(memberPage, memberLogin, existingAccountPassword);
      await expect(memberPage.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
      const memberNav = memberPage.getByRole('navigation', { name: en['nav.label'] });
      // The promoted member's Members page now shows the household's people and their administration.
      await expect(memberNav.getByRole('link', { name: en['home.members'], exact: true })).toBeVisible();
      await memberNav.getByRole('link', { name: en['home.members'], exact: true }).click();
      await expect(memberPage.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
      await expect(memberPage.getByRole('main').getByRole('list', { name: en['members.list.title'] })).toBeVisible();

      // Demote back. The demoted session keeps the open page but loses every read.
      await chooseAccountRowAction(page, memberLogin, en['admin.action.demote']);
      const demoteDialog = page.getByRole('dialog');
      await expect(demoteDialog.getByText(en['admin.dialog.demote.body'].replace('{{login}}', memberLogin))).toBeVisible();
      await demoteDialog.getByRole('button', { name: en['admin.action.demote'], exact: true }).click();
      await expect(page.getByText(en['admin.notice.demoted'].replace('{{login}}', memberLogin))).toBeVisible();

      // The reload opens Members as a member: the plain list, and no administration on any row. The page never asks for
      // the accounts list again, because the role read answers member before it would.
      await memberPage.reload();
      await expect(memberPage.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
      const memberList = memberPage.getByRole('main').getByRole('list', { name: en['members.list.title'] });
      await expect(memberList).toBeVisible();
      await expect(memberPage.getByRole('heading', { name: en['members.invite.title'] })).toHaveCount(0);
      await expect(memberPage.getByRole('button', { name: en['members.actions.label'].replace('{{login}}', adminLogin), exact: true })).toHaveCount(0);
      await expect(memberList.getByRole('button', { name: en['admin.action.demote'], exact: true })).toHaveCount(0);
      await expect(memberList.getByRole('button', { name: en['account.household.leave'], exact: true })).toBeVisible();
      // The direct API proof stays: the accounts list is refused to a member, with the stable code.
      const refusedList = await memberPage.request.get(accountsPath);
      expect(refusedList.status()).toBe(403);
      expect((await refusedList.json()).code).toBe('admin_required');

      // V5-10 B2a: the installation-wide list is refused the same way, and the navigation never offers it. A member
      // session already exists here, so this proof costs no further local sign-in attempt.
      memberLedger.allow(installationHouseholdsPath, 403);
      await memberPage.goto('/admin/households');
      await expect(memberPage.getByRole('heading', { name: en['install.onlyAdmins.title'] })).toBeVisible();
      await expect(memberPage.getByRole('main').getByRole('list', { name: en['install.title'] })).toHaveCount(0);
      await expect(memberPage.getByRole('navigation', { name: en['admin.sections.label'] })).toHaveCount(0);
      await expect(memberNav.locator('a[href="/admin/households"]')).toHaveCount(0);
      // The navigation hint is only a hint: the refusal above is the server's own answer.
      const refusedHouseholds = await memberPage.request.get(installationHouseholdsPath);
      expect(refusedHouseholds.status()).toBe(403);
      expect((await refusedHouseholds.json()).code).toBe('instance_admin_required');

      // The member page's complete set of failed responses: the signed-out boot probe, the two refusals proven above
      // and any sign-in throttle refusals waited out.
      memberLedger.assertClean([bootProbe, `GET ${installationHouseholdsPath} 403`, ...memberThrottleRefusals]);
    } finally {
      await memberContext.close();
    }

    // The administrator is the only one now: demoting themselves is disabled before any request, with the reason
    // visible and attached to the control. The server still refuses it if asked directly (checked below).
    const ownerMenu = await openRowMenu(page, adminLogin);
    const soleDemote = ownerMenu.getByRole('button', { name: en['admin.action.demote'], exact: true });
    await expect(soleDemote).toBeDisabled();
    const soleReason = main.getByText(en['admin.error.lastAdmin'], { exact: true });
    await expect(soleReason).toBeVisible();
    const reasonId = await soleReason.getAttribute('id');
    expect(reasonId, 'the visible reason has an id the control describes').toBeTruthy();
    await expect(soleDemote).toHaveAttribute('aria-describedby', reasonId!);
    await page.keyboard.press('Escape');
    await expect(main.getByRole('listitem').filter({ hasText: adminLogin })).toContainText(en['members.role.admin']);
    await expect(householdNav.getByRole('link', { name: en['home.members'], exact: true })).toBeVisible();
    // The server keeps the guard: a direct demotion is refused with last_admin and changes nothing. This is a
    // page.request call, which the page ledger does not record, so no allowance is needed.
    const currentOwner = await page.request.get(ownerAccountPath);
    expect(currentOwner.status()).toBe(200);
    const directDemotion = await page.request.patch(ownerAccountPath, {
      headers: { Origin: baseURL, 'If-Match': currentOwner.headers()['etag']! },
      data: { role: 'member' },
    });
    expect(directDemotion.status()).toBe(409);
    expect((await directDemotion.json()).code).toBe('last_admin');
    const stillAdmin = await page.request.get(accountsPath);
    expect(stillAdmin.status()).toBe(200);
    const roles = (await stillAdmin.json() as { items: Array<{ userId: string; login: string; role: string }> }).items;
    expect(roles.find((item) => item.userId === ownerId)?.role).toBe('admin');
    expect(roles.find((item) => item.login === memberLogin)?.role).toBe('member');
  } finally {
    if (originalViewport) await page.setViewportSize(originalViewport);
  }
  adminLedger.assertClean([]);
});
