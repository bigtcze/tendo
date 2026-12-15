import { expect, test } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { applyReadDelay, chooseAccountRowAction, formSignIn, homeHeadings, required, signInSession, trackInFlightApiFetches, waitForSettledHome } from './appPage';
import { pageLedger } from './pageLedger';

// n7c: a household administrator resets an ordinary member's local password. The spec owns a runner-seeded household
// (scripts/e2e_db_fixtures.py) whose administrator and ordinary member both have local passwords. It reads no journey
// state: the member is seeded, not invited by n7, and the reset leaves it on a new password nothing else reads.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const householdId = required('E2E_PASSWORD_RESET_HOUSEHOLD_ID');
const adminLogin = required('E2E_PASSWORD_RESET_ADMIN_LOGIN');
const memberLogin = required('E2E_PASSWORD_RESET_MEMBER_LOGIN');
const householdName = `${adminLogin} household`;
// The anonymous page's own session probe on boot.
const bootProbe = 'GET /api/v1/session 401';

test.use({ locale: 'en-US', timezoneId: 'America/New_York' });

test('n7c. an administrator resets a member’s password, and the one-time link signs the member out', async ({ page, browser }) => {
  // Three form sign-ins and the administrator's API sign-in, each of which may wait out the shared sign-in throttle.
  test.setTimeout(270_000);
  const accountsPath = `/api/v1/households/${householdId}/accounts`;
  const membersPath = `/api/v1/households/${householdId}/members`;
  const householdPath = `/api/v1/households/${householdId}`;
  const oldPassword = existingAccountPassword;
  const newPassword = `${existingAccountPassword}-member-reset`;
  const resetAction = en['admin.reset.action'];

  await applyReadDelay(page.context());
  await trackInFlightApiFetches(page);
  const adminLedger = pageLedger(page, 'administrator page');
  await signInSession(page.request, baseURL, adminLogin, existingAccountPassword);

  // Start on Members from Home: a household administrator manages the household's people there.
  await page.goto('/');
  await waitForSettledHome(page, householdName);
  const householdNav = page.getByRole('navigation', { name: en['nav.label'] });
  await householdNav.getByRole('link', { name: en['home.members'], exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
  const memberRow = page.getByRole('main').getByRole('list', { name: en['members.list.title'] })
    .getByRole('listitem').filter({ hasText: memberLogin });
  await expect(memberRow).toContainText(en['admin.signIn.password']);
  // The reset action lives in the row's own menu, so the menu opens before the action is looked for.
  await memberRow.getByRole('button', { name: en['members.actions.label'].replace('{{login}}', memberLogin), exact: true }).click();
  await expect(page.getByRole('group', { name: en['members.actions.label'].replace('{{login}}', memberLogin), exact: true })
    .getByRole('button', { name: resetAction, exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  // A signed-in member session proves later that using the link really ends it.
  const memberContext = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'Europe/Prague' });
  const memberPage = await memberContext.newPage();
  await trackInFlightApiFetches(memberPage);
  const memberLedger = pageLedger(memberPage, 'member page');
  memberLedger.allow('/api/v1/session', 401);
  memberLedger.allow('/api/v1/session', 429);
  const memberThrottleRefusals: string[] = [];
  const resetThrottleRefusals: string[] = [];
  try {
    await memberPage.goto('/');
    memberThrottleRefusals.push(...await formSignIn(memberPage, memberLogin, oldPassword));
    await expect(memberPage.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
    // Home's reads settle before the reset, so the only refused member read below is the one the click makes.
    await waitForSettledHome(memberPage, householdName);

    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await chooseAccountRowAction(page, memberLogin, resetAction);
    const confirmDialog = page.getByRole('dialog');
    await expect(confirmDialog.getByRole('heading', {
      name: en['admin.reset.dialog.title'].replace('{{login}}', memberLogin),
    })).toBeVisible();
    await expect(confirmDialog).toContainText(en['admin.reset.dialog.oldPassword']);
    await expect(confirmDialog).toContainText(en['admin.reset.dialog.signsOut']);
    await confirmDialog.getByRole('button', { name: en['admin.reset.dialog.confirm'], exact: true }).click();

    const linkDialog = page.getByRole('dialog', { name: en['admin.reset.link.title'].replace('{{login}}', memberLogin) });
    const linkField = linkDialog.getByRole('textbox', { name: en['admin.reset.link.label'] });
    const link = await linkField.inputValue();
    expect(link.startsWith(`${baseURL}/reset-password#`)).toBe(true);
    expect(new URL(link).hash).toMatch(/^#[A-Za-z0-9_-]{43}$/);
    await expect(memberRow).toContainText(en['admin.reset.active'].replace(' {{date}}', ''));
    await expectNoAxeViolations(page, 'admin-reset-link-dialog');

    await linkDialog.getByRole('button', { name: en['admin.reset.link.copy'], exact: true }).click();
    await expect(linkDialog.getByRole('button', { name: en['admin.reset.link.copiedButton'], exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(link);
    await linkDialog.getByRole('button', { name: en['admin.reset.link.done'], exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await page.locator('body').textContent()).not.toContain(new URL(link).hash.slice(1));
    expect(new URL(page.url()).hash).toBe('');

    // A fresh browser context opens the link: the fragment is already gone from the address bar.
    const resetContext = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'Europe/Prague' });
    const resetPage = await resetContext.newPage();
    await trackInFlightApiFetches(resetPage);
    const resetLedger = pageLedger(resetPage, 'reset link page');
    resetLedger.allow('/api/v1/session', 401);
    resetLedger.allow('/api/v1/session', 429);
    try {
      await resetPage.goto(link);
      await expect(resetPage.getByRole('heading', { level: 1, name: en['reset.title'] })).toBeVisible();
      // The scrub runs in a mount effect, so wait for the address bar instead of reading it right after goto.
      await expect(resetPage).toHaveURL((url) => url.pathname === '/reset-password' && url.hash === '');
      await expectNoAxeViolations(resetPage, 'reset-password');

      // One real 320 CSS px pass: no page overflow and a clean accessibility scan at phone width.
      const resetViewport = resetPage.viewportSize();
      await resetPage.setViewportSize({ width: 320, height: 640 });
      try {
        expect(await resetPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '320px reset-password overflow').toBeLessThanOrEqual(0);
        await expectNoAxeViolations(resetPage, 'reset-password-320');
      } finally {
        if (resetViewport) await resetPage.setViewportSize(resetViewport);
      }

      // A confirmation mismatch never reaches the server.
      await resetPage.getByLabel(en['reset.password'], { exact: true }).fill(newPassword);
      await resetPage.getByLabel(en['reset.password.confirm'], { exact: true }).fill(`${newPassword}-different`);
      await resetPage.getByRole('button', { name: en['reset.submit'], exact: true }).click();
      await expect(resetPage.getByText(en['reset.error.mismatch'])).toBeVisible();

      await resetPage.getByLabel(en['reset.password.confirm'], { exact: true }).fill(newPassword);
      await resetPage.getByRole('button', { name: en['reset.submit'], exact: true }).click();
      await expect(resetPage.getByRole('heading', { level: 1, name: en['login.title'] })).toBeVisible();
      await expect(resetPage.getByLabel(en['login.login'], { exact: true })).toHaveValue(memberLogin);
      await expect(resetPage.getByRole('status').filter({ hasText: en['reset.notice.success'] })).toBeVisible();

      // The old password is gone; the new one works. The server's answer is checked, so a throttle refusal is never
      // mistaken for the refused old password.
      resetThrottleRefusals.push(...await formSignIn(resetPage, memberLogin, oldPassword, 401));
      await expect(resetPage.getByRole('alert').filter({ hasText: en['login.error.invalid'] })).toBeVisible();
      resetThrottleRefusals.push(...await formSignIn(resetPage, memberLogin, newPassword));
      await expect(resetPage.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();

      // The member's earlier session is refused and explains the sign-out.
      memberLedger.allow(membersPath, 401);
      // Opening Members re-reads the shell's household too. The ended session answers 401 there as well, and the shell
      // takes that answer to the sign-in screen with the sign-out notice: the expected end of the session, not a fault.
      memberLedger.allow(householdPath, 401);
      await memberPage.getByRole('navigation', { name: en['nav.label'] }).getByRole('link', { name: en['members.title'], exact: true }).click();
      await expect(memberPage.getByRole('heading', { level: 1, name: en['login.title'] })).toBeVisible();
      await expect(memberPage.getByRole('status').filter({ hasText: en['login.sessionEnded'] })).toBeVisible();
      expect((await memberPage.request.get('/api/v1/session')).status()).toBe(401);

      // The same link works once: even a signed-in visitor cannot redeem it again.
      resetLedger.allow('/api/v1/auth/password-reset', 404);
      await resetPage.goto(link);
      await expect(resetPage.getByRole('heading', { level: 1, name: en['reset.title'] })).toBeVisible();
      await resetPage.getByLabel(en['reset.password'], { exact: true }).fill(`${newPassword}-again`);
      await resetPage.getByLabel(en['reset.password.confirm'], { exact: true }).fill(`${newPassword}-again`);
      await resetPage.getByRole('button', { name: en['reset.submit'], exact: true }).click();
      await expect(resetPage.getByRole('heading', { level: 1, name: en['reset.invalid.title'] })).toBeVisible();
      await expect(resetPage.getByText(en['reset.invalid.body'])).toBeVisible();
      await expect(resetPage.getByRole('link', { name: en['reset.invalid.home'], exact: true })).toHaveAttribute('href', '/');

      // Each page's complete set of failed responses: the signed-out boot probe, the refused old password, the
      // refused second redemption and the session the reset ended, plus any sign-in throttle refusals waited out.
      resetLedger.assertClean([bootProbe, 'POST /api/v1/session 401', 'POST /api/v1/auth/password-reset 404', ...resetThrottleRefusals]);
      memberLedger.assertClean([bootProbe, `GET ${membersPath} 401`, `GET ${householdPath} 401`, ...memberThrottleRefusals]);
    } finally {
      await resetContext.close();
    }
  } finally {
    await memberContext.close();
  }
  // Redeeming the link consumed it, so the account no longer reports an outstanding reset.
  const accounts = await page.request.get(accountsPath);
  expect(accounts.status()).toBe(200);
  const memberAccount = ((await accounts.json()) as { items: Array<{ login: string; passwordReset: unknown }> })
    .items.find((item) => item.login === memberLogin);
  expect(memberAccount?.passwordReset).toBeNull();
  adminLedger.assertClean([]);
});
