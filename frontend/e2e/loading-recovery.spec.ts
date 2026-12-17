import { expect } from '@playwright/test';
import cs from '../src/i18n/locales/cs.json' with { type: 'json' };
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { chooseDetailAction, chooseLocale, escapeRegExp, ownedHouseholdTest, required, waitForSettledHouseholdRequests } from './appPage';
import { addDays, linkedPersonId, pragueDate, serverItem } from './itemsApi';

// n18: loading/recovery and household-route locale/layout behavior, on an isolated runner-seeded owner/household.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const e2eClockNow = required('E2E_CLOCK_NOW');
const householdId = required('E2E_LOADING_HOUSEHOLD_ID');
const ownerLogin = required('E2E_LOADING_OWNER_LOGIN');
const test = ownedHouseholdTest(baseURL, ownerLogin, existingAccountPassword);

test('n18. loading states, no-match recovery, Account language and Czech phone labels on household routes', async ({ page }) => {
  test.setTimeout(60_000);
  const main = page.getByRole('main');
  const ownedRoutes: Array<{ url: string | RegExp; handler: (route: import('@playwright/test').Route) => void | Promise<void> }> = [];
  const releases: Array<() => void> = [];
  let primaryFailure: unknown;
  let cleanupFailure: unknown;
  const ownRoute = async (url: string | RegExp, handler: (route: import('@playwright/test').Route) => void | Promise<void>) => {
    ownedRoutes.push({ url, handler });
    await page.route(url, handler);
  };
  const holdRequest = async (url: string | RegExp) => {
    let markHit!: () => void;
    let release!: () => void;
    const hit = new Promise<void>((resolve) => { markHit = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    releases.push(release);
    const handler = async (route: import('@playwright/test').Route) => {
      markHit();
      await held;
      await route.continue();
    };
    await ownRoute(url, handler);
    return { url, hit, release, handler };
  };
  const expectLoading = async (text: string) => {
    await expect(main.getByRole('status').filter({ hasText: text })).toBeVisible();
  };
  const expectNoHorizontalOverflow = async (label: string) => {
    const state = await page.evaluate(() => ({ width: window.innerWidth, scrollWidth: document.scrollingElement!.scrollWidth }));
    expect(state.scrollWidth, `${label} scrollWidth ${state.scrollWidth} <= innerWidth ${state.width}`).toBeLessThanOrEqual(state.width);
  };

  try {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/account');
    await expect(main.getByRole('heading', { level: 3, name: 'Language', exact: true })).toBeVisible();
    await waitForSettledHouseholdRequests(page);
    await expect(main.getByText('Choose the language you’d like to use in Tendo.', { exact: true })).toBeVisible();
    await main.getByRole('button', { name: 'Čeština', exact: true }).click();
    await expect(main.getByRole('heading', { level: 3, name: 'Jazyk', exact: true })).toBeVisible();
    await expect(main.getByText('Vyberte jazyk, ve kterém chcete Tendo používat.', { exact: true })).toBeVisible();
    await main.getByRole('button', { name: 'English', exact: true }).click();

    // Explicitly seed both records in this isolated household; the row assertion below must not rely on journey state.
    const subjectResponse = await page.request.post(`/api/v1/households/${householdId}/subjects`, {
      headers: { Origin: baseURL, 'Idempotency-Key': 'e2e-n18-person' },
      data: { name: 'Anička', type: 'person' },
    });
    expect(subjectResponse.status()).toBe(201);
    expect(await subjectResponse.json()).toMatchObject({ name: 'Anička', type: 'person' });

    const itemTitle = 'N18 loading states item';
    const itemResponse = await page.request.post(`/api/v1/households/${householdId}/items`, {
      headers: { Origin: baseURL, 'Idempotency-Key': 'e2e-n18-loading-item' },
      data: {
        title: itemTitle, subjectId: await linkedPersonId(page.request, householdId, ownerLogin), attentionOn: addDays(pragueDate(e2eClockNow), -(7 * 60 + 3)),
        recurrence: { intervalValue: 1, intervalUnit: 'week', mode: 'after_completion' },
      },
    });
    expect(itemResponse.status()).toBe(201);
    const item = await serverItem(page.request, householdId, itemTitle);
    const itemPath = `/api/v1/households/${householdId}/items/${item.id}`;
    await page.goto(`/items/${item.id}`);
    await expect(main.getByRole('heading', { level: 1, name: itemTitle })).toBeVisible();
    await waitForSettledHouseholdRequests(page);
    const editHold = await holdRequest(`**${itemPath}`);
    await chooseDetailAction(page, en['itemDetail.edit.button']);
    await editHold.hit;
    await expectLoading(en['itemDetail.edit.loading']);
    await expect(main.getByRole('button', { name: en['itemDetail.moreActions'], exact: true })).toHaveAttribute('aria-disabled', 'true');
    editHold.release();
    await expect(main.getByRole('form', { name: en['itemDetail.edit.formLabel'] })).toBeVisible();
    await main.getByRole('form', { name: en['itemDetail.edit.formLabel'] }).getByRole('button', { name: en['items.cancel'], exact: true }).click();
    await expect(main.getByRole('form', { name: en['itemDetail.edit.formLabel'] })).toHaveCount(0);
    await page.unroute(`**${itemPath}`, editHold.handler);
    ownedRoutes.splice(ownedRoutes.findIndex((entry) => entry.handler === editHold.handler), 1);

    const itemsListPath = `/api/v1/households/${householdId}/items`;
    const allItemsHold = await holdRequest(new RegExp(`^${escapeRegExp(new URL(itemsListPath, baseURL).href)}\\?[^#]*$`));
    await page.goto('/items');
    await allItemsHold.hit;
    await expectLoading(en['items.loading']);
    allItemsHold.release();
    await expect(main.getByRole('listitem').filter({ hasText: itemTitle })).toBeVisible();
    await page.unroute(allItemsHold.url, allItemsHold.handler);
    ownedRoutes.splice(ownedRoutes.findIndex((entry) => entry.handler === allItemsHold.handler), 1);

    await main.getByRole('searchbox').fill('N18 no matching household item query');
    await main.getByRole('button', { name: en['allItems.searchButton'], exact: true }).click();
    await expect(main.getByRole('heading', { name: en['allItems.noMatch'] })).toBeVisible();
    await main.getByRole('button', { name: en['allItems.clear'], exact: true }).click();
    await expect(main.getByRole('listitem').filter({ hasText: itemTitle })).toBeVisible();

    const peopleListUrl = new URL(`/api/v1/households/${householdId}/subjects`, baseURL).href;
    const peopleHold = await holdRequest(new RegExp(`^${escapeRegExp(peopleListUrl)}\\?[^#]*archived=false(?:&|$)`));
    await waitForSettledHouseholdRequests(page);
    await page.goto('/people');
    await peopleHold.hit;
    await expectLoading(en['subjects.loading']);
    peopleHold.release();
    await expect(main.getByRole('listitem').filter({ hasText: 'Anička' })).toBeVisible();
    await page.unroute(peopleHold.url, peopleHold.handler);
    ownedRoutes.splice(ownedRoutes.findIndex((entry) => entry.handler === peopleHold.handler), 1);

    const membersListUrl = new URL(`/api/v1/households/${householdId}/members`, baseURL).href;
    const membersHold = await holdRequest(new RegExp(`^${escapeRegExp(membersListUrl)}\\?limit=50$`));
    await page.goto('/members');
    await membersHold.hit;
    await expectLoading(en['members.loading']);
    membersHold.release();
    await expect(main.getByRole('list', { name: en['members.list.title'] }).getByRole('listitem').filter({ hasText: ownerLogin })).toBeVisible();
    await page.unroute(membersHold.url, membersHold.handler);
    ownedRoutes.splice(ownedRoutes.findIndex((entry) => entry.handler === membersHold.handler), 1);

    await page.setViewportSize({ width: 320, height: 740 });
    await chooseLocale(page, 'cs');
    await page.goto('/members');
    const inviteAction = main.getByRole('button', { name: cs['members.invite.action'], exact: true });
    await expect(inviteAction).toBeVisible();
    await expectNoHorizontalOverflow('Czech Members invite action at 320px');
    const inviteBox = await inviteAction.boundingBox();
    expect(inviteBox, 'Czech invite action has a box').not.toBeNull();
    expect(inviteBox!.x + inviteBox!.width, 'Czech invite action stays inside the 320px viewport').toBeLessThanOrEqual(320);
    await page.goto('/items');
    await expect(main.getByRole('heading', { level: 1, name: cs['allItems.title'] })).toBeVisible();
    await main.getByRole('link', { name: itemTitle, exact: true }).click();
    const itemDetailBack = main.getByRole('link', { name: cs['itemDetail.backAllItems'], exact: true });
    await expect(itemDetailBack).toBeVisible();
    await expectNoHorizontalOverflow('Czech item detail back link at 320px');
    const backBox = await itemDetailBack.boundingBox();
    expect(backBox!.x + backBox!.width, 'Czech back link stays inside the 320px viewport').toBeLessThanOrEqual(320);
    await chooseLocale(page, 'en');
  } catch (error) {
    primaryFailure = error;
  } finally {
    for (const release of releases) release();
    for (const route of ownedRoutes) {
      try { await page.unroute(route.url, route.handler); } catch (error) { cleanupFailure ??= error; }
    }
  }
  if (primaryFailure) throw primaryFailure;
  if (cleanupFailure) throw cleanupFailure;
});
