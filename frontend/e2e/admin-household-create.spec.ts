import { expect, test, type Request } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { applyReadDelay, required, signInSession, trackInFlightApiFetches } from './appPage';
import { waitForSettledAnimations } from './motion';
import { pageLedger } from './pageLedger';

test.use({ timezoneId: 'America/New_York' });

const baseURL = required('E2E_BASE_URL');
const ownerPassword = required('E2E_OWNER_PASSWORD');
const firstAdminLogin = required('E2E_ADMIN_HOUSEHOLD_CREATE_LOGIN');
// The longest name the server accepts (100 code points) as one unbroken token: it must wrap at 320 px (#680).
const createdName = 'NováDomácnostProDlouhéJménoBezMezerKteréSeMusíZalomitNaÚzkémDisplejiTelefonuAŽádnýObsahNesmíUtéctVen';
const householdsPath = '/api/v1/admin/households';
const directoryPath = '/api/v1/admin/accounts';

test('n7f. the installation administrator creates a household with an existing account as its first administrator', async ({ page }) => {
  test.setTimeout(120_000);
  await applyReadDelay(page.context());
  await trackInFlightApiFetches(page);
  const ledger = pageLedger(page, 'admin household create');
  const observed: Array<{ method: string; pathname: string; search: string }> = [];
  let createKey = '';
  const recordRequest = (request: Request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api/')) return;
    observed.push({ method: request.method(), pathname: url.pathname, search: url.search });
    if (request.method() === 'POST' && url.pathname === householdsPath) createKey = request.headers()['idempotency-key'] ?? '';
  };
  page.on('request', recordRequest);
  try {
    await signInSession(page.request, baseURL, 'owner_e2e', ownerPassword);
    const viewer = await (await page.request.get('/api/v1/session')).json() as { instanceAdmin: boolean };
    expect(viewer.instanceAdmin, 'the bootstrap account has the installation grant').toBe(true);
    await page.goto('/admin/households');
    await expect(page.getByRole('heading', { level: 1, name: en['install.page.title'] })).toBeVisible();
    const main = page.getByRole('main');
    const householdList = main.getByRole('list', { name: en['install.title'] });
    const createTrigger = main.getByRole('button', { name: en['install.create.action'], exact: true });
    await expect(createTrigger).toBeEnabled();

    // At phone width the create dialog is named and searched with its choices showing: neither page nor dialog scrolls
    // sideways, and the open dialog is axe-clean.
    const viewportBeforePhoneCheck = page.viewportSize();
    await page.setViewportSize({ width: 320, height: 640 });
    const dialog = page.getByRole('dialog');
    try {
      await createTrigger.click();
      await expect(dialog.getByRole('heading', { name: en['install.create.title'] })).toBeVisible();
      const nameField = dialog.getByLabel(en['install.create.name'], { exact: true });
      await expect(nameField).toBeFocused();
      await expect(dialog.getByLabel(en['onboarding.timezone'], { exact: true })).toHaveValue('America/New_York');
      const submit = dialog.getByRole('button', { name: en['install.create.submit'], exact: true });
      await expect(submit).toBeDisabled();

      await nameField.fill(createdName);
      await expect(submit).toBeDisabled();
      const searchField = dialog.getByLabel(en['install.add.query'], { exact: true });
      await searchField.fill(firstAdminLogin);
      await searchField.press('Enter');
      expect(observed.filter((entry) => entry.method === 'POST' && entry.pathname === householdsPath), 'searching an account does not create a household').toHaveLength(0);
      const firstAdminChoice = dialog.getByRole('radio', { name: firstAdminLogin, exact: true });
      await expect(firstAdminChoice).toBeVisible();
      await firstAdminChoice.check();
      await expect(firstAdminChoice).toBeChecked();
      await expect(submit).toBeEnabled();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '320px create dialog page overflow').toBeLessThanOrEqual(0);
      expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth), '320px create dialog content overflow').toBeLessThanOrEqual(0);
      await expectNoAxeViolations(page, 'admin-installation-create-dialog');
    } finally {
      if (viewportBeforePhoneCheck) await page.setViewportSize(viewportBeforePhoneCheck);
    }

    // One press sends one intent with one idempotency key. The household is never opened after creation.
    await dialog.getByRole('button', { name: en['install.create.submit'], exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(/\/admin\/households\/[0-9a-f-]{36}$/);
    const createdId = new URL(page.url()).pathname.split('/').pop() ?? '';
    expect(createdId).toMatch(/^[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1, name: createdName })).toBeFocused();
    const createdNotice = page.getByText(en['install.notice.created'].replace('{{household}}', createdName), { exact: true });
    await expect(createdNotice).toBeVisible();
    // At phone width the success notice and heading carry the whole unbroken name and wrap it inside the page.
    const viewportBeforeNoticeCheck = page.viewportSize();
    await page.setViewportSize({ width: 320, height: 640 });
    try {
      await waitForSettledAnimations(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '320px created notice page overflow').toBeLessThanOrEqual(0);
      expect(await createdNotice.evaluate((notice) => notice.scrollWidth - notice.clientWidth), '320px created notice is not clipped').toBeLessThanOrEqual(0);
    } finally {
      if (viewportBeforeNoticeCheck) await page.setViewportSize(viewportBeforeNoticeCheck);
    }
    const accounts = main.getByRole('list', { name: en['admin.list.title'] });
    await expect(accounts.getByRole('listitem')).toHaveCount(1);
    await expect(accounts.getByRole('listitem').first()).toContainText(firstAdminLogin);
    await expect(accounts.getByRole('listitem').first()).toContainText(en['members.role.admin']);
    expect(createKey, 'the create carried one idempotency key').toMatch(/^[0-9a-f]{32}$/);
    expect(observed.filter((entry) => entry.method === 'POST' && entry.pathname === householdsPath), 'one create was sent').toHaveLength(1);

    // The installation's own read confirms persistence, timezone and the exact first-administrator membership.
    const listedResponse = await page.request.get(`${householdsPath}?limit=50`);
    expect(listedResponse.status()).toBe(200);
    const listed = (await listedResponse.json() as { items: Array<{ id: string; name: string; timezone: string }> }).items;
    const created = listed.find((entry) => entry.id === createdId);
    expect(created?.name, 'the installation lists the created household').toBe(createdName);
    expect(created?.timezone, 'the browser zone was what was sent').toBe('America/New_York');
    const createdAccountsResponse = await page.request.get(`${householdsPath}/${createdId}/accounts?limit=50`);
    expect(createdAccountsResponse.status()).toBe(200);
    const createdAccounts = (await createdAccountsResponse.json() as { items: Array<{ login: string; role: string }> }).items;
    expect(createdAccounts.map((entry) => `${entry.login} ${entry.role}`), 'the chosen account is the first administrator').toEqual([`${firstAdminLogin} admin`]);
    const directoryReads = observed.filter((entry) => entry.pathname === directoryPath);
    expect(directoryReads.some((entry) => entry.search.includes(`q=${firstAdminLogin}`)), 'the account search reached the installation directory').toBe(true);
    expect(observed.filter((entry) => entry.pathname === `/api/v1/households/${createdId}` || entry.pathname.startsWith(`/api/v1/households/${createdId}/`)), 'creating never opens the household it made').toEqual([]);

    // Going back remounts the list, whose fresh read shows the new household.
    await page.getByRole('link', { name: en['install.household.back'], exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/households$/);
    await expect(page.getByRole('heading', { level: 1, name: en['install.page.title'] })).toBeVisible();
    const createdRow = householdList.getByRole('listitem').filter({ hasText: createdName });
    await expect(createdRow.getByRole('link', { name: createdName, exact: true })).toBeVisible();
    await expect(createdRow).toContainText('America/New_York');
  } finally {
    page.off('request', recordRequest);
  }
  ledger.assertClean([]);
});
