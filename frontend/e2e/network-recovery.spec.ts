import { expect, test } from '@playwright/test';
import cs from '../src/i18n/locales/cs.json' with { type: 'json' };
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { addDays, linkedPersonId, pragueDate, serverCompletions, serverItem } from './itemsApi';
import { addItem, applyReadDelay, chooseLocale, escapeRegExp, required, signInSession, trackInFlightApiFetches, waitForSettledHome } from './appPage';
import { pageLedger } from './pageLedger';

const baseURL = required('E2E_BASE_URL');
const ownerLogin = required('E2E_NETWORK_OWNER_LOGIN');
const householdId = required('E2E_NETWORK_HOUSEHOLD_ID');
const password = required('E2E_EXISTING_PASSWORD');
const clockNow = required('E2E_CLOCK_NOW');
const householdName = `${ownerLogin} household`;

async function seedOverdueItem(page: import('@playwright/test').Page, title: string) {
  const created = await page.request.post(`/api/v1/households/${householdId}/items`, {
    headers: { Origin: baseURL, 'Idempotency-Key': `e2e-network-overdue-${crypto.randomUUID()}` },
    data: {
      title,
      subjectId: await linkedPersonId(page.request, householdId, ownerLogin),
      attentionOn: addDays(pragueDate(clockNow), -(7 * 60 + 3)),
      recurrence: { intervalValue: 1, intervalUnit: 'week', mode: 'after_completion' },
    },
  });
  expect(created.status()).toBe(201);
  return serverItem(page.request, householdId, title);
}

test('n17. network failure and server errors show recoverable states', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'America/New_York', viewport: { width: 1280, height: 720 } });
  await applyReadDelay(context);
  const page = await context.newPage();
  await trackInFlightApiFetches(page);
  const ledger = pageLedger(page, 'n17 network recovery');
  const ownedRoutes: Array<{ url: string; handler: (route: import('@playwright/test').Route) => void | Promise<void> }> = [];
  const ownRoute = async (url: string, handler: (route: import('@playwright/test').Route) => void | Promise<void>) => {
    ownedRoutes.push({ url, handler });
    await page.route(url, handler);
  };
  const removeRoute = async (url: string, handler: (route: import('@playwright/test').Route) => void | Promise<void>) => {
    await page.unroute(url, handler);
    ownedRoutes.splice(ownedRoutes.findIndex((entry) => entry.handler === handler), 1);
  };

  let primaryFailure: unknown;
  let cleanupFailure: unknown;
  try {
    await signInSession(page.request, baseURL, ownerLogin, password);
    const recoveredTitle = 'Network recovered overdue weekly item';
    await seedOverdueItem(page, recoveredTitle);
    const allItemsPath = `/api/v1/households/${householdId}/items/summary`;
    const membersPath = `/api/v1/households/${householdId}/members`;
    await page.goto('/');
    await waitForSettledHome(page, householdName);
    // Exact browser errors for the All items summary (unfiltered, reached by the offline click), paginated subjects (including selected IDs), and members reads only.
    const offlineHouseholdResource = new URL(`/api/v1/households/${householdId}/`, baseURL).href;
    const offlinePatterns = [
      new RegExp(`^${escapeRegExp(offlineHouseholdResource)}items/summary$`),
      new RegExp(`^${escapeRegExp(offlineHouseholdResource)}subjects\\?limit=100&archived=(?:false|true)(?:&id=[0-9a-f-]{36})*$`),
      new RegExp(`^${escapeRegExp(offlineHouseholdResource)}members\\?limit=50$`),
    ];
    const offlineRevokes = offlinePatterns.map((url) => ledger.allowNetworkFailure(url, 'net::ERR_INTERNET_DISCONNECTED'));
    await page.context().setOffline(true);
    try {
      await page.getByRole('link', { name: en['nav.allItems'], exact: true }).click();
      const main = page.getByRole('main');
      await expect(main.locator('p:not(.sr-only)').filter({ hasText: en['app.error.body'] })).toBeVisible();
      await expect(main.getByRole('status').filter({ hasText: en['app.error.body'] })).toHaveAttribute('aria-atomic', 'true');
      await expect(main.getByRole('button', { name: en['app.error.retry'], exact: true })).toBeVisible();
      await page.setViewportSize({ width: 320, height: 720 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '320px offline horizontal overflow').toBeLessThanOrEqual(0);
      await expectNoAxeViolations(page, 'n17-offline-error');
    } finally {
      await page.context().setOffline(false);
      for (const revoke of offlineRevokes) revoke();
      await page.setViewportSize({ width: 1280, height: 720 });
    }
    const main = page.getByRole('main');
    await main.getByRole('button', { name: en['app.error.retry'], exact: true }).click();
    await expect(main.getByText(en['app.error.body'], { exact: true })).toHaveCount(0);
    await expect(main.getByRole('button', { name: en['app.error.retry'], exact: true })).toHaveCount(0);
    await expect(main.getByRole('link', { name: recoveredTitle, exact: true })).toBeVisible();

    await page.getByRole('link', { name: en['nav.home'], exact: true }).click();
    await waitForSettledHome(page, householdName);
    const summaryRoute = async (route: import('@playwright/test').Route) => route.fulfill({ status: 503, contentType: 'application/problem+json', body: JSON.stringify({ type: 'about:blank', title: 'Unavailable', status: 503, code: 'unavailable' }) });
    const revoke503 = ledger.allow(allItemsPath, 503);
    await ownRoute(`**${allItemsPath}`, summaryRoute);
    await page.getByRole('link', { name: en['nav.allItems'], exact: true }).click();
    await expect(main.locator('p:not(.sr-only)').filter({ hasText: en['app.error.body'] })).toBeVisible();
    await expect(main.getByRole('status').filter({ hasText: en['app.error.body'] })).toHaveAttribute('aria-atomic', 'true');
    await expect(main.getByRole('button', { name: en['app.error.retry'], exact: true })).toBeVisible();
    await removeRoute(`**${allItemsPath}`, summaryRoute);
    revoke503();
    await main.getByRole('button', { name: en['app.error.retry'], exact: true }).click();
    await expect(main.getByText(en['app.error.body'], { exact: true })).toHaveCount(0);
    await expect(main.getByRole('button', { name: en['app.error.retry'], exact: true })).toHaveCount(0);
    await expect(main.getByRole('link', { name: recoveredTitle, exact: true })).toBeVisible();

    const failureTitle = 'Network interrupted completion unique';
    await page.getByRole('link', { name: en['nav.home'], exact: true }).click();
    await waitForSettledHome(page, householdName);
    await addItem(page, { title: failureTitle, subject: ownerLogin });
    const itemBeforeFailure = await serverItem(page.request, householdId, failureTitle);
    const completionPath = `/api/v1/households/${householdId}/items/${itemBeforeFailure.id}/completions`;
    const abortCompletion = (route: import('@playwright/test').Route) => route.abort();
    const revokeAbort = ledger.allowNetworkFailure(new URL(completionPath, baseURL).href, 'net::ERR_FAILED');
    await ownRoute(`${new URL(completionPath, baseURL).href}`, abortCompletion);
    const failureRow = main.getByRole('listitem').filter({ hasText: failureTitle });
    await failureRow.getByRole('button', { name: en['items.done.label'].replace('{{title}}', failureTitle), exact: true }).click();
    await expect(main.getByRole('status').getByText(en['items.notice.retry'], { exact: true })).toBeVisible();
    const itemAfterFailure = await page.request.get(`/api/v1/households/${householdId}/items/${itemBeforeFailure.id}`);
    expect(itemAfterFailure.status()).toBe(200);
    expect(await itemAfterFailure.json()).toMatchObject({ attentionOn: itemBeforeFailure.attentionOn, done: false });
    await expect(failureRow).toBeVisible();
    await removeRoute(new URL(completionPath, baseURL).href, abortCompletion);
    revokeAbort();
    await main.getByRole('status').getByRole('button', { name: en['items.retry'], exact: true }).click();
    await expect(main.getByRole('status').getByText(en['items.notice.done'].replace('{{title}}', failureTitle), { exact: true })).toBeVisible();
    const completedFailureItem = await page.request.get(`/api/v1/households/${householdId}/items/${itemBeforeFailure.id}`);
    expect(completedFailureItem.status()).toBe(200);
    expect(await completedFailureItem.json()).toMatchObject({ done: true });
    expect(await serverCompletions(page.request, householdId, itemBeforeFailure.id)).toHaveLength(1);

    const lostResponseTitle = 'Network lost completion response unique';
    await page.getByRole('link', { name: en['nav.home'], exact: true }).click();
    await waitForSettledHome(page, householdName);
    await addItem(page, { title: lostResponseTitle, subject: ownerLogin });
    const itemBeforeLostResponse = await serverItem(page.request, householdId, lostResponseTitle);
    const lostResponsePath = `/api/v1/households/${householdId}/items/${itemBeforeLostResponse.id}/completions`;
    const completionKeys: string[] = [];
    let loseFirstResponse = true;
    const loseCompletionResponse = async (route: import('@playwright/test').Route) => {
      completionKeys.push((await route.request().allHeaders())['idempotency-key'] ?? '');
      if (loseFirstResponse) {
        loseFirstResponse = false;
        await route.fetch();
        await route.abort();
      } else {
        expect((await route.request().allHeaders())['idempotency-key']).toBe(completionKeys[0]);
        await route.continue();
      }
    };
    const lostURL = new URL(lostResponsePath, baseURL).href;
    const revokeLost = ledger.allowNetworkFailure(lostURL, 'net::ERR_FAILED');
    await ownRoute(lostURL, loseCompletionResponse);
    const lostResponseRow = main.getByRole('listitem').filter({ hasText: lostResponseTitle });
    await lostResponseRow.getByRole('button', { name: en['items.done.label'].replace('{{title}}', lostResponseTitle), exact: true }).click();
    await expect(main.getByRole('status').getByText(en['items.notice.retry'], { exact: true })).toBeVisible();
    const itemAfterLostResponse = await page.request.get(`/api/v1/households/${householdId}/items/${itemBeforeLostResponse.id}`);
    expect(itemAfterLostResponse.status()).toBe(200);
    expect(await itemAfterLostResponse.json()).toMatchObject({ done: true });
    const receiptBeforeRetry = await serverCompletions(page.request, householdId, itemBeforeLostResponse.id);
    expect(receiptBeforeRetry).toHaveLength(1);
    const receiptIdBeforeRetry = receiptBeforeRetry[0]!.id;
    expect(completionKeys).toHaveLength(1);
    expect(completionKeys[0]).toMatch(/^[0-9a-f-]{32,}$/i);
    await main.getByRole('status').getByRole('button', { name: en['items.retry'], exact: true }).click();
    await expect(main.getByRole('status').getByText(en['items.notice.done'].replace('{{title}}', lostResponseTitle), { exact: true })).toBeVisible();
    expect(completionKeys).toHaveLength(2);
    expect(completionKeys[1]).toBe(completionKeys[0]);
    const receiptAfterRetry = await serverCompletions(page.request, householdId, itemBeforeLostResponse.id);
    expect(receiptAfterRetry).toHaveLength(1);
    expect(receiptAfterRetry[0]!.id).toBe(receiptIdBeforeRetry);
    await removeRoute(lostURL, loseCompletionResponse);
    revokeLost();

    const membersForbidden = (route: import('@playwright/test').Route) => route.fulfill({ status: 403, contentType: 'application/problem+json', body: JSON.stringify({ type: 'about:blank', title: 'Forbidden', status: 403, code: 'owner_required' }) });
    const revoke403 = ledger.allow(membersPath, 403);
    await page.getByRole('link', { name: en['nav.home'], exact: true }).click();
    await waitForSettledHome(page, householdName);
    await ownRoute(`**${membersPath}*`, membersForbidden);
    await page.getByRole('link', { name: en['members.title'], exact: true }).click();
    await expect(main.getByText(en['members.error.requestRefused'], { exact: true })).toBeVisible();
    await page.unroute(`**${membersPath}*`);
    ownedRoutes.splice(ownedRoutes.findIndex((entry) => entry.handler === membersForbidden), 1);
    revoke403();
    await main.getByRole('button', { name: en['app.error.retry'], exact: true }).click();
    await expect(main.getByText(en['members.error.requestRefused'], { exact: true })).toHaveCount(0);
    await expect(main.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
    await expect(main.getByRole('list', { name: en['members.list.title'] }).getByRole('listitem').filter({ hasText: ownerLogin })).toBeVisible();

    await chooseLocale(page, 'cs');
    await page.goto('/');
    await waitForSettledHome(page, householdName);
    const czechOfflineRevokes = offlinePatterns.map((url) => ledger.allowNetworkFailure(url, 'net::ERR_INTERNET_DISCONNECTED'));
    await page.context().setOffline(true);
    try {
      await page.getByRole('link', { name: cs['nav.allItems'], exact: true }).click();
      await expect(page.getByRole('main').locator('p:not(.sr-only)').filter({ hasText: cs['app.error.body'] })).toBeVisible();
      await expect(page.getByRole('main').getByRole('button', { name: cs['app.error.retry'], exact: true })).toBeVisible();
      await expectNoAxeViolations(page, 'n17-offline-error-czech');
    } finally {
      await page.context().setOffline(false);
      for (const revoke of czechOfflineRevokes) revoke();
    }
    await chooseLocale(page, 'en');
    ledger.assertClean([`GET ${allItemsPath} 503`, `GET ${membersPath} 403`]);
  } catch (error) {
    primaryFailure = error;
  } finally {
    const cleanup = async (operation: () => Promise<unknown>) => { try { await operation(); } catch (error) { cleanupFailure ??= error; } };
    for (const route of ownedRoutes) await cleanup(() => page.unroute(route.url, route.handler));
    try { await context.close(); } catch (error) { cleanupFailure ??= error; }
  }
  if (primaryFailure) throw primaryFailure;
  if (cleanupFailure) throw cleanupFailure;
});
