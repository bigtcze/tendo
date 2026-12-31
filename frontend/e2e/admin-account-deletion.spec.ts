import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { acceptInvitationAsNewAccount, accountMenu, applyReadDelay, chooseAccountRowAction, escapeRegExp, formSignIn, openRowMenu, required, signInSession, trackInFlightApiFetches } from './appPage';
import { pageLedger } from './pageLedger';

const baseURL = required('E2E_BASE_URL');
const ownerPassword = required('E2E_OWNER_PASSWORD');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const ownerLogin = 'owner_e2e';

test.use({ timezoneId: 'America/New_York' });

test('n7g/n7h. the installation administrator deletes an account and proves its credentials are revoked', async ({ page, browser }) => {
  // Preserve n7g's 120 s UI budget and n7h's 180 s budget for two form sign-ins, each of which can wait out the shared throttle.
  test.setTimeout(300_000);
  const probeLogin = `deletion_probe_e2e_${'x'.repeat(45)}`;
  const probePassword = `${ownerPassword}-deletion-probe`;
  const deletionHouseholdId = required('E2E_ADMIN_ACCOUNT_DELETION_HOUSEHOLD_ID');
  const deletionOwnerLogin = required('E2E_ADMIN_ACCOUNT_DELETION_OWNER_LOGIN');
  const secondAdminLogin = required('E2E_ADMIN_ACCOUNT_DELETION_MEMBER_LOGIN');
  const probeHouseholdName = 'Deletion probe household';
  const originalViewport = page.viewportSize();
  await applyReadDelay(page.context());
  await trackInFlightApiFetches(page);
  await signInSession(page.request, baseURL, ownerLogin, ownerPassword);
  const adminSession = await page.request.get('/api/v1/session');
  expect(adminSession.status()).toBe(200);
  expect((await adminSession.json() as { instanceAdmin: boolean }).instanceAdmin, 'bootstrap admin signs in with installation capability').toBe(true);
  const adminLedger = pageLedger(page, 'admin account deletion');

  try {
    // This step drives a phone viewport; it is restored even on a failed assertion.
    const adminHouseholdsPath = '/api/v1/admin/households';
    const directoryPath = '/api/v1/admin/accounts';
    const deletionsPath = '/api/v1/admin/account-deletions';
    const dialogTitle = en['install.accounts.delete.title'].replace('{{login}}', probeLogin);
    const lastAdminText = en['install.accounts.delete.error.lastAdmin'].replace('{{login}}', probeLogin);
    const deletedNotice = en['install.notice.deleted'].replace('{{login}}', probeLogin);
    const confirmLabel = en['install.accounts.delete.confirm'].replace('{{login}}', probeLogin);
    /** The directory's own answer for one login: the server-side search, not the rendered rows. */
    const directoryMatches = async (needle: string) => {
      const response = await page.request.get(`${directoryPath}?limit=20&q=${encodeURIComponent(needle)}`);
      expect(response.status()).toBe(200);
      return (await response.json() as { items: Array<{ userId: string; login: string }> }).items;
    };
    /** The probe household's memberships through the installation's own route, as login and role pairs. */
    const probeMemberships = async (householdIdOfProbe: string) => {
      const response = await page.request.get(`${adminHouseholdsPath}/${householdIdOfProbe}/accounts?limit=50`);
      expect(response.status()).toBe(200);
      const items = (await response.json() as { items: Array<{ login: string; role: string }> }).items;
      return items.map((entry) => `${entry.login} ${entry.role}`);
    };

    // 1a. A real invitation, accepted through the public new-account endpoint, is the account's login and password.
    const seedOwnerContext = await browser.newContext({ baseURL });
    let seedOwnerSetup: { probeAccount: { userId: string; login: string; householdId: string; role: string }; secondAdminId: string };
    try {
      await signInSession(seedOwnerContext.request, baseURL, deletionOwnerLogin, existingAccountPassword);
      const invitation = await seedOwnerContext.request.post(`/api/v1/households/${deletionHouseholdId}/invitations`, {
        headers: { Origin: baseURL, 'Idempotency-Key': crypto.randomUUID().replaceAll('-', '') }, data: {},
      });
      expect(invitation.status(), 'the dedicated seed owner creates a real invitation').toBe(201);
      const { token: probeToken } = await invitation.json() as { token: string };
      // One of the five new-account acceptances per client IP and minute that n7, n7i and n25 also spend; it waits
      // out a throttle refusal, which the server does not count.
      const probeAccount = await acceptInvitationAsNewAccount(seedOwnerContext.request, baseURL, probeToken, probeLogin, probePassword);
      const members = await seedOwnerContext.request.get(`/api/v1/households/${deletionHouseholdId}/members`);
      expect(members.status(), 'dedicated seed household membership is readable by its owner').toBe(200);
      const secondAdminId = ((await members.json()) as { items: Array<{ userId: string; login: string }> }).items
        .find((entry) => entry.login === secondAdminLogin)?.userId;
      if (!secondAdminId) throw new Error('the dedicated ordinary member is missing from the seed household');
      seedOwnerSetup = { probeAccount, secondAdminId };
    } catch (error) {
      let closeFailure: unknown;
      await seedOwnerContext.close().catch((closeError: unknown) => { closeFailure = closeError; });
      if (closeFailure) throw new AggregateError([error, closeFailure], 'invitation setup and context cleanup both failed', { cause: error });
      throw error;
    }
    await seedOwnerContext.close();
    const { probeAccount, secondAdminId } = seedOwnerSetup;
    expect(probeAccount, 'the accepted invitation is this login in its dedicated seed household').toMatchObject({
      login: probeLogin, householdId: deletionHouseholdId, role: 'member',
    });
    const probeUserId = probeAccount.userId;
    expect(probeUserId).toMatch(/^[0-9a-f-]{36}$/);
    expect(secondAdminId, 'the dedicated ordinary member belongs to the seed household').toMatch(/^[0-9a-f-]{36}$/);
    expect(await directoryMatches(probeLogin), 'the installation directory now lists the accepted account').toHaveLength(1);

    // 1b. A household whose only administrator is the probe account: the state the last-admin refusal is about.
    const createdHousehold = await page.request.post(adminHouseholdsPath, {
      headers: { Origin: baseURL, 'Idempotency-Key': crypto.randomUUID().replaceAll('-', '') },
      data: { name: probeHouseholdName, timezone: 'America/New_York', adminUserId: probeUserId },
    });
    expect(createdHousehold.status(), 'the probe account administers a household of its own').toBe(201);
    const createdBody = await createdHousehold.json() as { id: string; name: string };
    const probeHouseholdId = createdBody.id;
    expect(probeHouseholdId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await probeMemberships(probeHouseholdId), 'the probe account is the sole administrator').toEqual([`${probeLogin} admin`]);

    // 2a. The switcher is the only way between the two installation sections, and it lands on the directory.
    await page.goto('/admin/households');
    await expect(page.getByRole('heading', { level: 1, name: en['install.page.title'] })).toBeVisible();
    const switcher = page.getByRole('navigation', { name: en['admin.sections.label'] });
    await expect(switcher.getByRole('link', { name: en['admin.sections.households'], exact: true })).toHaveAttribute('aria-current', 'page');
    await switcher.getByRole('link', { name: en['admin.sections.accounts'], exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/accounts$/);
    await expect(page.getByRole('heading', { level: 1, name: en['install.page.title'] })).toBeVisible();
    await expect(switcher.getByRole('link', { name: en['admin.sections.accounts'], exact: true })).toHaveAttribute('aria-current', 'page');
    const heading = page.getByRole('heading', { level: 2, name: en['admin.list.title'], exact: true });
    await expect(heading).toBeVisible();
    const table = page.getByRole('main').getByRole('table', { name: en['admin.list.title'] });
    const rows = table.locator('tbody tr');
    const searchField = page.getByLabel(en['install.add.query'], { exact: true });
    const searchButton = page.getByRole('button', { name: en['install.add.search'], exact: true });
    /** The one row whose login is exactly this one: the search is a substring match, so a seeded login can contain it. */
    const rowFor = (login: string) => rows
      .filter({ has: page.locator('[data-install-login]', { hasText: new RegExp(`^${escapeRegExp(login)}$`) }) });

    // 2b. The search is the server's: one login finds exactly the account that carries it.
    await searchField.fill(probeLogin);
    await searchButton.click();
    const probeRow = rowFor(probeLogin);
    await expect(probeRow).toHaveCount(1);
    await expect(probeRow.locator('[data-install-login]')).toHaveText(probeLogin);
    await expect(rows).toHaveCount(1);
    await expectNoAxeViolations(page, 'admin-installation-accounts');

    // 2c. The viewer's own row says so and offers no deletion: no account deletes itself.
    await searchField.fill(ownerLogin);
    await searchField.press('Enter');
    const ownRow = rowFor(ownerLogin);
    await expect(ownRow).toHaveCount(1);
    await expect(ownRow).toContainText(en['members.you']);
    await expect((await openRowMenu(page, ownerLogin)).locator('a, button')).toHaveText([en['accountAiApps.open']]);
    await page.keyboard.press('Escape');

    // 2d. 320 CSS px with a 64-character login: neither the list, the open menu nor the dialog scrolls sideways.
    await searchField.fill(probeLogin);
    await searchField.press('Enter');
    await expect(probeRow).toHaveCount(1);
    await page.setViewportSize({ width: 320, height: 640 });
    await expect(probeRow).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '320px account list overflow').toBeLessThanOrEqual(0);
    // The login wraps inside its own cell: the menu button stays beside it, in its row and on screen.
    const loginBox = (await probeRow.locator('[data-install-login]').boundingBox())!;
    const triggerBox = (await probeRow.getByRole('button').boundingBox())!;
    const rowBox = (await probeRow.boundingBox())!;
    expect(loginBox.x + loginBox.width, 'the long login ends before its menu button').toBeLessThanOrEqual(triggerBox.x);
    expect(triggerBox.x + triggerBox.width, 'the menu button is on screen').toBeLessThanOrEqual(320);
    expect(triggerBox.y, 'the menu button is inside its row').toBeGreaterThanOrEqual(rowBox.y);
    expect(triggerBox.y + triggerBox.height, 'the menu button is inside its row').toBeLessThanOrEqual(rowBox.y + rowBox.height);
    const probeMenu = await openRowMenu(page, probeLogin);
    await expect(probeMenu).toBeInViewport({ ratio: 1 });
    await expectNoAxeViolations(page, 'admin-installation-account-menu');
    await page.keyboard.press('Escape');
    const dialog = page.getByRole('dialog');
    const confirmField = dialog.getByLabel(confirmLabel, { exact: true });
    await chooseAccountRowAction(page, probeLogin, en['install.accounts.delete.action']);
    await expect(dialog.getByRole('heading', { name: dialogTitle })).toBeVisible();
    await expect(confirmField).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '320px delete dialog page overflow').toBeLessThanOrEqual(0);
    expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth), '320px delete dialog content overflow').toBeLessThanOrEqual(0);
    if (originalViewport) await page.setViewportSize(originalViewport);

    // 2e. What it says is about the whole installation, never about this household, and the confirmation is the
    // login itself: the button stays disabled for anything but the exact text, wrong capitals included.
    await expect(dialog).toContainText(en['install.accounts.delete.lead']);
    await expect(dialog.getByText(en['install.accounts.delete.undone'], { exact: true })).toBeVisible();
    const confirm = dialog.getByRole('button', { name: en['install.accounts.delete.action'], exact: true });
    await expect(confirm).toBeDisabled();
    await confirmField.fill(probeLogin.toUpperCase());
    await expect(confirm).toBeDisabled();
    await confirmField.fill(probeLogin);
    await expect(confirm).toBeEnabled();
    await expectNoAxeViolations(page, 'admin-installation-account-delete-dialog');

    // 2f. The sole administrator of a household is refused by the server, and nothing changes: the dialog, the
    // typed confirmation and the account all stay where they were. The answer is announced by the status host the
    // dialog mounted before the request, and the sentence itself takes the focus, so it is neither lost on the body
    // nor left for a screen reader to discover. Chromium logs the refusal; expectation is the exact path and status.
    adminLedger.allow(deletionsPath, 409);
    const refusalHost = dialog.locator('[data-delete-refusal-host]');
    await expect(refusalHost).toHaveAttribute('role', 'status');
    await expect(refusalHost).toBeEmpty();
    // A marker the test puts on the mounted host, so the sentence below must be inside this very element.
    await refusalHost.evaluate((element) => element.setAttribute('data-e2e-host', 'pre-submit'));
    await confirm.click();
    const refusalSentence = dialog.locator('[data-delete-refusal]');
    await expect(refusalSentence).toHaveText(lastAdminText);
    await expect(refusalSentence).toBeFocused();
    await expect(page.locator('body')).not.toBeFocused();
    expect(
      await refusalSentence.evaluate((element) => element.closest('[role="status"]')?.getAttribute('data-e2e-host') ?? null),
      'the refusal is announced by the status host that was already there',
    ).toBe('pre-submit');
    await expect(dialog).toBeVisible();
    await expect(confirmField).toHaveValue(probeLogin);
    await expect(confirm).toBeEnabled();
    // The sentence repeats the whole login, so it is the widest thing the dialog holds at 320 px.
    await page.setViewportSize({ width: 320, height: 640 });
    await expect(refusalSentence).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '320px refusal page overflow').toBeLessThanOrEqual(0);
    expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth), '320px refusal dialog overflow').toBeLessThanOrEqual(0);
    if (originalViewport) await page.setViewportSize(originalViewport);
    // Only the proved last-admin refusal is allowed for this page's remaining lifetime.
    expect(await directoryMatches(probeLogin), 'the refusal left the account in the directory').toHaveLength(1);
    expect(await probeMemberships(probeHouseholdId), 'the refusal left the probe membership alone').toEqual([`${probeLogin} admin`]);

    // 2g. A second administrator answers the refusal, and the dialog keeps what was typed, so one press now
    // deletes the account everywhere.
    const assigned = await page.request.put(`${adminHouseholdsPath}/${probeHouseholdId}/accounts/${secondAdminId}`, {
      headers: { Origin: baseURL }, data: { role: 'admin' },
    });
    expect(assigned.status(), 'the household gains a second administrator').toBe(201);
    expect((await probeMemberships(probeHouseholdId)).sort(), 'the household now has two administrators').toEqual([`${probeLogin} admin`, `${secondAdminLogin} admin`].sort());
    await confirm.click();
    await expect(dialog).toHaveCount(0);
    const deletedNoticeText = page.getByText(deletedNotice, { exact: true });
    await expect(deletedNoticeText).toBeVisible();
    // The row and its trigger are gone, so the reader lands on the list heading instead of the page body.
    await expect(heading).toBeFocused();
    // The notice names the whole login too: at 320 px it wraps instead of widening the page.
    await page.setViewportSize({ width: 320, height: 640 });
    await expect(deletedNoticeText).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '320px deletion notice overflow').toBeLessThanOrEqual(0);
    if (originalViewport) await page.setViewportSize(originalViewport);
    await expect(table).toHaveCount(0);

    // 2h. A fresh read of the screen agrees, and the server's own search no longer finds the login anywhere.
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: en['install.page.title'] })).toBeVisible();
    await expect(heading).toBeVisible();
    await searchField.fill(probeLogin);
    await searchButton.click();
    const noMatch = en['install.accounts.emptySearch'].replace('{{q}}', probeLogin);
    await expect(page.getByRole('main').getByText(noMatch, { exact: true })).toBeVisible();
    // That sentence repeats the login as well, so it wraps at 320 px too.
    await page.setViewportSize({ width: 320, height: 640 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '320px empty search overflow').toBeLessThanOrEqual(0);
    if (originalViewport) await page.setViewportSize(originalViewport);
    expect(await directoryMatches(probeLogin), 'the directory no longer matches the deleted login').toEqual([]);
    const householdsResponse = await page.request.get(`${adminHouseholdsPath}?limit=50`);
    expect(householdsResponse.status()).toBe(200);
    const listedHouseholds = (await householdsResponse.json() as { items: Array<{ id: string; name: string }> }).items;
    expect(listedHouseholds.find((entry) => entry.id === probeHouseholdId)?.name, 'the household it belonged to still exists').toBe(probeHouseholdName);
    expect((await probeMemberships(probeHouseholdId)).sort(), 'the deleted account took its membership and left the other administrator').toEqual([`${secondAdminLogin} admin`]);
  } finally {
    if (originalViewport) await page.setViewportSize(originalViewport);
  }
  adminLedger.assertClean(['POST /api/v1/admin/account-deletions 409']);

  // The account-deletion assertion and the live-control assertion are one journey: the account tested here is the one
  // just deleted above, never a similarly named fixture or prior run's state.

  // Each of its two form sign-ins may wait out the shared sign-in throttle's one-minute window.
  const loginHeading = (target: Page) => target.getByRole('heading', { level: 1, name: en['login.title'] });
  const context = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'Europe/Prague', storageState: { cookies: [], origins: [] } });
  const loginPage = await context.newPage();
  const loginLedger = pageLedger(loginPage, 'deleted-account sign-in control');
  const throttleRefusals: string[] = [];
  loginLedger.allow('/api/v1/session', 401);
  loginLedger.allow('/api/v1/session', 429);
  try {
    const bootSession = loginPage.waitForResponse((response) => response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/v1/session');
    await loginPage.goto('/');
    expect((await bootSession).status(), 'the signed-out session probe is refused').toBe(401);
    await expect(loginHeading(loginPage)).toBeVisible();

    // The status is checked first: a throttled attempt answers 429 and lands on its own message, and calling that
    // "invalid credentials" would be a false pass. formSignIn waits a throttle refusal out and then requires the
    // server's own 401; the alert asserted after it is that refusal.
    throttleRefusals.push(...await formSignIn(loginPage, probeLogin, probePassword, 401));
    await expect(loginPage.getByRole('alert').filter({ hasText: en['login.error.invalid'] })).toBeVisible();
    await expect(loginHeading(loginPage)).toBeVisible();
    expect((await loginPage.request.get('/api/v1/session')).status(), 'the deleted account holds no session').toBe(401);

    // The same screen accepts a live account's password straight afterwards, so the refusal above is about the
    // deleted account and not about this browser, this screen or the sign-in throttle.
    throttleRefusals.push(...await formSignIn(loginPage, deletionOwnerLogin, existingAccountPassword, 201));
    await expect(accountMenu(loginPage)).toBeVisible();
    loginLedger.assertClean([...throttleRefusals, 'POST /api/v1/session 401', 'GET /api/v1/session 401']);
  } catch (error) {
    let closeFailure: unknown;
    await context.close().catch((closeError: unknown) => { closeFailure = closeError; });
    if (closeFailure) throw new AggregateError([error, closeFailure], 'sign-in scenario and context cleanup both failed', { cause: error });
    throw error;
  }
  await context.close();
});
