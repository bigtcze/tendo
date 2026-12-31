import { expect, test as baseTest, type BrowserContext, type Locator, type Page } from '@playwright/test';
import cs from '../src/i18n/locales/cs.json' with { type: 'json' };
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { applyReadDelay, chooseDetailAction, chooseLocale, homeHeadings, ownedHouseholdTest, required, signInSession, waitForSettledHome } from './appPage';
import { linkedPersonId } from './itemsApi';
import { pageLedger } from './pageLedger';

const baseURL = required('E2E_BASE_URL');
const ownerPassword = required('E2E_OWNER_PASSWORD');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const householdId = required('E2E_RESPONSIVE_HOUSEHOLD_ID');
const responsiveLogin = required('E2E_RESPONSIVE_OWNER_LOGIN');
const responsiveHouseholdName = `${responsiveLogin} household`;
const test = ownedHouseholdTest(baseURL, responsiveLogin, existingAccountPassword);

test('n15. responsive: every household route fits 320, 360, 390, 768, 1024 and 1440 px without horizontal overflow or clipped primary actions', async ({ page }) => {
  // Six widths x five routes plus history and Czech 320 checks run ~20–28 s; the 30 s default leaves no load headroom.
  test.setTimeout(60_000);
  const title = 'Responsive route evidence item';
  const widths = [320, 360, 390, 768, 1024, 1440];
  await page.goto('/');
  const subjectId = await linkedPersonId(page.request, householdId, responsiveLogin);
  const creation = await page.request.post(`/api/v1/households/${householdId}/items`, {
    headers: { Origin: baseURL, 'Idempotency-Key': `responsive-route-${crypto.randomUUID()}` },
    data: { title, subjectId, recurrence: null },
  });
  expect(creation.status()).toBe(201);
  const created = await creation.json() as { id: string };
  const persisted = await page.request.get(`/api/v1/households/${householdId}/items/${created.id}`);
  expect(persisted.status()).toBe(200);
  expect(await persisted.json()).toMatchObject({ id: created.id, title, subjectId, recurrence: null });
  const main = page.getByRole('main');
  const expectInViewport = async (locator: Locator, label: string) => {
    await expect(locator, label).toBeVisible();
    const box = await locator.boundingBox();
    expect(box, `${label} has a bounding box`).not.toBeNull();
    expect(box!.x, `${label} left edge`).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width, `${label} right edge`).toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth));
  };
  const expectNoHorizontalOverflow = async (label: string) => {
    const state = await page.evaluate(() => ({ width: window.innerWidth, scrollWidth: document.scrollingElement!.scrollWidth }));
    expect(state.scrollWidth, `${label} scrollWidth ${state.scrollWidth} <= innerWidth ${state.width}`).toBeLessThanOrEqual(state.width);
  };
  // Readiness first: each route's loaded content/actions must be visible before overflow is measured,
  // so rows or sections rendered after the heading cannot escape the overflow assertion.
  const check = async (label: string, primary: Locator[], ready: Locator[] = []) => {
    for (const [index, content] of ready.entries()) await expect(content, `${label} loaded content ${index + 1}`).toBeVisible();
    for (const [index, action] of primary.entries()) await expectInViewport(action, `${label} primary action ${index + 1}`);
    await expectNoHorizontalOverflow(label);
  };

  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => window.innerWidth), `requested viewport ${width}`).toBe(width);
    await page.goto('/');
    await waitForSettledHome(page, responsiveHouseholdName);
    await check(`Home ${width}`, [main.getByRole('button', { name: en['items.add'], exact: true })], [main.getByRole('listitem').filter({ hasText: title }).first()]);

    await page.getByRole('link', { name: en['home.allItems'], exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: en['allItems.title'] })).toBeVisible();
    const search = main.getByRole('searchbox');
    await search.fill('Responsive route evidence');
    await main.getByRole('button', { name: en['allItems.searchButton'], exact: true }).click();
    await expect(main.getByRole('listitem').filter({ hasText: title })).toBeVisible();
    await check(`All items with search ${width}`, [main.getByRole('button', { name: en['allItems.searchButton'], exact: true }), main.getByRole('link', { name: title, exact: true })]);

    await main.getByRole('link', { name: title, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/items/${created.id}`));
    await check(`Item detail ${width}`, [main.getByRole('button', { name: en['itemDetail.moreActions'], exact: true })]);
    await chooseDetailAction(page, en['itemDetail.edit.button']);
    const editForm = main.getByRole('form', { name: en['itemDetail.edit.formLabel'] });
    await check(`Item edit ${width}`, [editForm.getByRole('button', { name: en['itemDetail.save'], exact: true })]);

    await page.goto('/people');
    await expect(page.getByRole('heading', { level: 1, name: en['subjects.title'] })).toBeVisible();
    await check(`People and things ${width}`, [main.getByRole('button', { name: en['subjects.add'], exact: true })], [main.getByRole('listitem').filter({ hasText: responsiveLogin }).first()]);
    await page.goto('/members');
    await expect(page.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
    await check(`Members ${width}`, [main.getByRole('button', { name: en['members.invite.action'], exact: true })], [main.getByRole('list', { name: en['members.list.title'] }).getByRole('listitem').filter({ hasText: responsiveLogin }).first()]);
    await page.goto('/account');
    await expect(page.getByRole('heading', { level: 1, name: en['account.title'] })).toBeVisible();
    // Account is settings only since one-click provider sign-in retired the pairing section.
    await check(`Account ${width}`, [], [main.locator('[data-account-identity]').getByText(responsiveLogin, { exact: true }), main.getByRole('heading', { level: 2, name: en['account.group.preferences'] })]);

    // SPA routes must also work as direct deep links after a reload and remain traversable
    // through the browser history. Every implemented signed-in route is sampled at each width;
    // invite/login/setup lifecycle behavior is covered by n7/n25, a–d, and n19.
    const routeChecks = [
      { path: '/', heading: en['home.overview'] },
      { path: '/items', heading: en['allItems.title'] },
      { path: `/items/${created.id}`, heading: title },
      { path: '/people', heading: en['subjects.title'] },
      { path: '/members', heading: en['members.title'] },
      { path: '/account', heading: en['account.title'] },
    ];
    for (const route of routeChecks) {
      await page.goto(route.path);
      await expect(page.getByRole('heading', { level: 1, name: route.heading })).toBeVisible();
      await page.reload();
      await expect(page.getByRole('heading', { level: 1, name: route.heading })).toBeVisible();
    }
    await page.goto('/');
    await page.getByRole('navigation', { name: en['nav.label'] }).getByRole('link', { name: en['home.people'], exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: en['subjects.title'] })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
    await page.goForward();
    await expect(page.getByRole('heading', { level: 1, name: en['subjects.title'] })).toBeVisible();
    await expectNoHorizontalOverflow(`route history ${width}`);
  }

  await page.setViewportSize({ width: 320, height: 800 });
  await chooseLocale(page, 'cs');
  await expect(page.locator('html')).toHaveAttribute('lang', 'cs');
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
  await check('Home 320 Czech', [page.getByRole('main').getByRole('button', { name: cs['items.add'], exact: true })], [page.getByRole('main').getByRole('listitem').filter({ hasText: title }).first()]);
  await page.goto(`/items/${created.id}`);
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await check('Item detail 320 Czech', [page.getByRole('main').getByRole('button', { name: cs['itemDetail.moreActions'], exact: true })]);
  await page.goto('/items');
  await expect(page.getByRole('heading', { level: 1, name: cs['allItems.title'] })).toBeVisible();
  const czechMain = page.getByRole('main');
  await czechMain.getByRole('searchbox').fill('Responsive route evidence');
  await czechMain.getByRole('button', { name: cs['allItems.searchButton'], exact: true }).click();
  await expect(czechMain.getByRole('listitem').filter({ hasText: title })).toBeVisible();
  await check('All items 320 Czech', [czechMain.getByRole('button', { name: cs['allItems.searchButton'], exact: true }), czechMain.getByRole('link', { name: title, exact: true })]);
  await chooseLocale(page, 'en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

/**
 * The account table with a search of more than one page, at phone and desktop widths. The accounts are the runner's
 * large paging members (scripts/e2e_db_fixtures.py): 99 of them match, and none has ever signed in. Read-only.
 */
async function checkAccountDirectory(page: Page) {
  const needle = 'large_paging_member_00';
  const main = page.getByRole('main');
  const rows = main.locator('tbody tr');
  const logins = main.locator('[data-install-login]');
  const menus = rows.getByRole('button');
  const searchFor = async (text: string, catalogue: typeof en | typeof cs) => {
    await main.getByLabel(catalogue['install.add.query'], { exact: true }).fill(text);
    await main.getByRole('button', { name: catalogue['install.add.search'], exact: true }).click();
  };
  /** Every row has one menu button, all in one column on the right, on screen, and nothing scrolls sideways. */
  const expectAlignedMenus = async (label: string, count: number) => {
    await expect(menus).toHaveCount(count);
    const boxes = await menus.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().right));
    expect(new Set(boxes.map(Math.round)).size, `${label}: menu buttons share one column`).toBe(1);
    const overflow = await page.evaluate(() => document.scrollingElement!.scrollWidth - window.innerWidth);
    expect(overflow, `${label}: no horizontal overflow`).toBeLessThanOrEqual(0);
    const table = (await main.getByRole('table').boundingBox())!;
    expect(Math.round(boxes[0]), `${label}: menu column is the table's right edge`).toBe(Math.round(table.x + table.width));
  };

  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/admin/accounts');
    await searchFor(needle, en);
    await expect(logins.first()).toHaveText(`${needle}01`);
    await expectAlignedMenus(`Accounts ${width}`, 20);
    await expect(main.getByRole('cell', { name: en['install.accounts.lastActivity.unknown'], exact: true })).toHaveCount(20);
    await main.getByRole('button', { name: en['members.page.next'], exact: true }).click();
    await expect(logins.first(), `Accounts ${width}: the second page answers the same search`).toHaveText(`${needle}21`);
    await expect(rows).toHaveCount(20);
    await expect(main.getByLabel(en['install.add.query'], { exact: true })).toHaveValue(needle);
    // The last row's menu opens over the pager and stays inside the viewport's width.
    const trigger = menus.last();
    await trigger.click();
    const panel = page.getByRole('group', { name: en['members.actions.label'].replace('{{login}}', `${needle}40`), exact: true });
    const box = (await panel.boundingBox())!;
    expect(box.x, `Accounts ${width}: the menu starts on screen`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `Accounts ${width}: the menu ends on screen`).toBeLessThanOrEqual(width);
    // A trial click passes only when the choice can be scrolled to and nothing clips or covers it.
    for (const choice of await panel.locator('a, button').all()) await choice.click({ trial: true });
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await main.getByRole('button', { name: en['members.page.first'], exact: true }).click();
    await expect(logins.first()).toHaveText(`${needle}01`);
  }

  // The viewer's own row is marked, has been active just now, and keeps the menu column without a deletion.
  await page.setViewportSize({ width: 320, height: 800 });
  await searchFor('owner_e2e', en);
  const own = rows.filter({ has: page.locator('[data-install-login]', { hasText: /^owner_e2e$/ }) });
  await expect(own).toContainText(`(${en['members.you']})`);
  await expect(own.locator('[data-install-activity] time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
  await expectAlignedMenus('Accounts 320 own row', await rows.count());

  await chooseLocale(page, 'cs');
  await page.goto('/admin/accounts');
  await searchFor(needle, cs);
  await expectAlignedMenus('Accounts 320 Czech', 20);
  await expect(main.getByRole('cell', { name: cs['install.accounts.lastActivity.unknown'], exact: true })).toHaveCount(20);
}

baseTest('n15. responsive installation admin route fits six widths with real instance-admin authority', async ({ browser }) => {
  baseTest.setTimeout(120_000);
  let context: BrowserContext | undefined;
  try {
    context = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'Europe/Prague' });
    await applyReadDelay(context);
    const adminPage = await context.newPage();
    const ledger = pageLedger(adminPage, 'responsive instance-admin route');
    await signInSession(adminPage.request, baseURL, 'owner_e2e', ownerPassword);
    const session = await adminPage.request.get('/api/v1/session');
    expect(session.status()).toBe(200);
    expect((await session.json() as { instanceAdmin: boolean }).instanceAdmin).toBe(true);
    for (const width of [320, 360, 390, 768, 1024, 1440]) {
      await adminPage.setViewportSize({ width, height: 800 });
      expect(await adminPage.evaluate(() => window.innerWidth), `requested admin viewport ${width}`).toBe(width);
      await adminPage.goto('/admin/households');
      await expect(adminPage.getByRole('heading', { level: 1, name: en['install.page.title'] })).toBeVisible();
      await expect(adminPage.getByRole('main').getByRole('button', { name: en['install.create.action'], exact: true })).toBeVisible();
      const state = await adminPage.evaluate(() => ({ width: window.innerWidth, scrollWidth: document.scrollingElement!.scrollWidth }));
      expect(state.scrollWidth, `Admin households ${width} has no horizontal overflow`).toBeLessThanOrEqual(state.width);
      await adminPage.reload();
      await expect(adminPage.getByRole('heading', { level: 1, name: en['install.page.title'] })).toBeVisible();
      await expect(adminPage.getByRole('main').getByRole('button', { name: en['install.create.action'], exact: true })).toBeVisible();
      const reloaded = await adminPage.evaluate(() => ({ width: window.innerWidth, scrollWidth: document.scrollingElement!.scrollWidth }));
      expect(reloaded.width).toBe(width);
      expect(reloaded.scrollWidth, `Reloaded admin households ${width} has no horizontal overflow`).toBeLessThanOrEqual(width);
    }
    await checkAccountDirectory(adminPage);
    ledger.assertClean([]);
  } finally {
    if (context) await context.close();
  }
});
