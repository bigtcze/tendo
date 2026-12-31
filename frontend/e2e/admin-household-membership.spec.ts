import { expect, test, type Request } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { applyReadDelay, householdRowName, required, signInSession, trackInFlightApiFetches, waitForSettledHouseholdRequests } from './appPage';
import { pageLedger } from './pageLedger';

test.use({ timezoneId: 'America/New_York' });

const baseURL = required('E2E_BASE_URL');
const ownerPassword = required('E2E_OWNER_PASSWORD');
const emptyHouseholdId = required('E2E_ADMIN_MEMBERSHIP_EMPTY_HOUSEHOLD_ID');
const singleAdminHouseholdId = required('E2E_ADMIN_MEMBERSHIP_SINGLE_ADMIN_HOUSEHOLD_ID');
const targetAdminLogin = required('E2E_ADMIN_MEMBERSHIP_ADMIN_LOGIN');
const singleAdminName = required('E2E_ADMIN_MEMBERSHIP_SINGLE_ADMIN_NAME');
const addedLogin = required('E2E_ADMIN_MEMBERSHIP_ADD_LOGIN');
const householdsPath = '/api/v1/admin/households';
const accountsPath = (id: string) => `${householdsPath}/${id}/accounts`;
const directoryPath = '/api/v1/admin/accounts';
const removeLabel = (login: string) => en['admin.action.removeLabel'].replace('{{login}}', login);

test('n7e. the installation administrator adds an existing account to a household without opening it', async ({ page }) => {
  test.setTimeout(120_000);
  await applyReadDelay(page.context());
  await trackInFlightApiFetches(page);
  const ledger = pageLedger(page, 'admin household membership');
  const originalViewport = page.viewportSize();
  const observed: Array<{ method: string; pathname: string; search: string }> = [];
  let expectedRefusal: string | undefined;
  const recordRequest = (request: Request) => {
    const url = new URL(request.url());
    observed.push({ method: request.method(), pathname: url.pathname, search: url.search });
  };
  page.on('request', recordRequest);
  const roleOf = async (id: string, login: string) => {
    const response = await page.request.get(`${accountsPath(id)}?limit=50`);
    expect(response.status()).toBe(200);
    const items = (await response.json() as { items: Array<{ login: string; role: string }> }).items;
    return items.find((item) => item.login === login)?.role;
  };
  try {
    // Bootstrap authority is shared, but this spec has a fresh browser context and never opens its ordinary household.
    await signInSession(page.request, baseURL, 'owner_e2e', ownerPassword);
    const session = await (await page.request.get('/api/v1/session')).json() as { instanceAdmin: boolean };
    expect(session.instanceAdmin, 'the bootstrap account has the installation grant').toBe(true);
    await page.goto('/admin/households');
    await expect(page.getByRole('heading', { level: 1, name: en['install.page.title'] })).toBeVisible();
    const main = page.getByRole('main');
    const householdList = main.getByRole('list', { name: en['install.title'] });

    // The fixture targets are seeded before the later suite-owned households and fit on the first list page.
    // 1a. This target has no memberships, so even an instance administrator cannot add its first member.
    await householdList.getByRole('listitem').filter({ hasText: 'Admin membership empty target' })
      .getByRole('link', { name: householdRowName('Admin membership empty target') }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/households/${emptyHouseholdId}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Admin membership empty target' })).toBeVisible();
    await expect(main.getByText(en['admin.list.empty'])).toBeVisible();

    const addDialog = page.getByRole('dialog');
    const viewportBeforePhoneCheck = page.viewportSize();
    await page.setViewportSize({ width: 320, height: 640 });
    try {
      await main.getByRole('button', { name: en['install.add.action'], exact: true }).click();
      await expect(addDialog.getByRole('heading', { name: en['install.add.titleNamed'].replace('{{household}}', 'Admin membership empty target') })).toBeVisible();
      await expect(addDialog.locator('[aria-live="polite"][aria-atomic="true"]')).toHaveText(/^\d+ accounts? on this page$/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '320px add dialog page overflow').toBeLessThanOrEqual(0);
      expect(await addDialog.evaluate((element) => element.scrollWidth - element.clientWidth), '320px add dialog content overflow').toBeLessThanOrEqual(0);
      await addDialog.getByRole('button', { name: en['admin.action.cancel'], exact: true }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    } finally {
      if (viewportBeforePhoneCheck) await page.setViewportSize(viewportBeforePhoneCheck);
    }

    await main.getByRole('button', { name: en['install.add.action'], exact: true }).click();
    await expect(addDialog.getByRole('heading', { name: en['install.add.titleNamed'].replace('{{household}}', 'Admin membership empty target') })).toBeVisible();
    const emptyLoginField = addDialog.getByLabel(en['install.add.query'], { exact: true });
    await expect(emptyLoginField).toBeFocused();
    const countLine = addDialog.locator('[aria-live="polite"][aria-atomic="true"]');
    await expect(countLine).toHaveText(/^\d+ accounts? on this page$/);
    await expect(addDialog.getByText(en['install.add.results'], { exact: true })).toBeVisible();
    await expect(addDialog.getByRole('radio').first()).toBeVisible();
    await emptyLoginField.fill(addedLogin);
    await emptyLoginField.press('Enter');
    const emptyChoice = addDialog.getByRole('radio', { name: addedLogin, exact: true });
    await expect(emptyChoice).toBeVisible();
    await expect(countLine).toHaveText(/^\d+ accounts? on this page$/);
    await emptyChoice.check();
    await expect(emptyChoice).toBeChecked();
    await expect(addDialog.getByRole('radio', { name: en['members.role.member'], exact: true })).toBeChecked();
    await expectNoAxeViolations(page, 'admin-installation-add-dialog');

    const addedUserId = await emptyChoice.getAttribute('value');
    if (!addedUserId) throw new Error('the chosen directory account carries no user id');
    const refusalPath = `${accountsPath(emptyHouseholdId)}/${addedUserId}`;
    expectedRefusal = `PUT ${refusalPath} 409`;
    const revokeRefusal = ledger.allow(refusalPath, 409);
    try {
      await addDialog.getByRole('button', { name: en['install.add.submit'], exact: true }).click();
      await expect(addDialog).toBeVisible();
      await expect(addDialog.getByRole('alert')).toHaveText(en['install.add.error.requiresAdmin']);
      expect(await roleOf(emptyHouseholdId, addedLogin), 'the refused add left the household empty').toBeUndefined();
      await expect(main.getByText(en['admin.list.empty'])).toBeVisible();
    } finally {
      revokeRefusal();
    }
    await addDialog.getByRole('button', { name: en['admin.action.cancel'], exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // 1b. This dedicated target has its own only administrator; add/remove is reversible and does not touch n25.
    await page.getByRole('link', { name: en['install.household.back'], exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/households$/);
    await householdList.getByRole('listitem').filter({ hasText: singleAdminName })
      .getByRole('link', { name: householdRowName(singleAdminName) }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/households/${singleAdminHouseholdId}$`));
    await expect(page.getByRole('heading', { level: 1, name: singleAdminName })).toBeVisible();
    const accounts = main.getByRole('list', { name: en['admin.list.title'] });
    await expect(accounts.getByRole('listitem')).toHaveCount(1);
    await expect(accounts.getByRole('listitem').filter({ hasText: addedLogin })).toHaveCount(0);

    const singleDialog = page.getByRole('dialog');
    await main.getByRole('button', { name: en['install.add.action'], exact: true }).click();
    const query = singleDialog.getByLabel(en['install.add.query'], { exact: true });
    await expect(query).toBeFocused();
    await query.fill(addedLogin);
    await query.press('Enter');
    const choice = singleDialog.getByRole('radio', { name: addedLogin, exact: true });
    await expect(choice).toBeVisible();
    await choice.check();
    await expect(singleDialog.getByRole('radio', { name: en['members.role.member'], exact: true })).toBeChecked();
    await singleDialog.getByRole('button', { name: en['install.add.submit'], exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText(en['install.notice.added'].replace('{{login}}', addedLogin))).toBeVisible();
    await expect(main.getByRole('button', { name: en['install.add.action'], exact: true })).toBeFocused();
    const addedRow = accounts.getByRole('listitem').filter({ hasText: addedLogin });
    await expect(addedRow).toContainText(en['members.role.member']);
    expect(await roleOf(singleAdminHouseholdId, addedLogin), 'the add is persisted').toBe('member');

    await addedRow.getByRole('button', { name: removeLabel(addedLogin), exact: true }).click();
    const removeDialog = page.getByRole('dialog');
    await expect(removeDialog.getByRole('heading', {
      name: en['admin.remove.dialog.title'].replace('{{login}}', addedLogin).replace('{{household}}', singleAdminName),
    })).toBeVisible();
    await removeDialog.getByRole('button', { name: en['admin.remove.confirm'], exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText(en['admin.notice.removed'].replace('{{login}}', addedLogin))).toBeVisible();
    await expect(accounts.getByRole('listitem').filter({ hasText: addedLogin })).toHaveCount(0);
    expect(await roleOf(singleAdminHouseholdId, addedLogin), 'the removal is persisted').toBeUndefined();
    expect(await roleOf(singleAdminHouseholdId, targetAdminLogin), 'the seeded administrator is untouched').toBe('admin');
    await expect(accounts.getByRole('listitem')).toHaveCount(1);

    const targetPaths = [
      `/api/v1/households/${emptyHouseholdId}`,
      `/api/v1/households/${singleAdminHouseholdId}`,
    ];
    expect(observed.filter((entry) => targetPaths.some((path) => entry.pathname === path || entry.pathname.startsWith(`${path}/`))), 'the add dialog never opens either household').toEqual([]);
    const directoryReads = observed.filter((entry) => entry.pathname === directoryPath);
    expect(directoryReads.some((entry) => !entry.search.includes('q=')), 'opening the dialog listed every account').toBe(true);
    expect(directoryReads.some((entry) => entry.search.includes(`q=${addedLogin}`)), 'the login search reached the directory').toBe(true);
  } finally {
    page.off('request', recordRequest);
    if (originalViewport) await page.setViewportSize(originalViewport);
  }
  await waitForSettledHouseholdRequests(page);
  ledger.assertClean([expectedRefusal]);
});
