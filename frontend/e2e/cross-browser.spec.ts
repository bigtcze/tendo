import { expect, test, type Page } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { analyzeWcag, expectNoAxeViolations } from './a11y';
import { focusIndicatorSignature, hasPaintedFocusIndicator } from './focusIndicator';
import { formSignIn } from './appPage';
import { linkedPersonId } from './itemsApi';

const password = process.env.E2E_OWNER_PASSWORD;
if (!password) throw new Error('E2E_OWNER_PASSWORD is required for cross-browser smoke');
const baseURL = process.env.E2E_BASE_URL;
if (!baseURL) throw new Error('E2E_BASE_URL is required for cross-browser smoke');

async function ready(page: Page, heading: string, path: string) {
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
  const main = page.getByRole('main');
  await expect(main).toBeVisible();
  const loadingText = path === '/' ? en['app.loading']
    : path === '/items' || path.startsWith('/items/') ? en['items.loading']
      : path === '/people' ? en['subjects.loading']
        : path === '/members' ? en['members.loading'] : undefined;
  if (loadingText) await expect(main.getByRole('status').filter({ hasText: loadingText })).toBeHidden();
  await expect(main.locator('[aria-busy="true"]')).toHaveCount(0);
  if (path === '/people') {
    await expect(main.getByText(en['subjects.empty.body'], { exact: true }).or(main.getByRole('list'))).toBeVisible();
  } else if (path === '/members') {
    await expect(main.getByRole('heading', { name: en['members.invitations.title'], exact: true })).toBeVisible();
  }
}

// Regression for #493: Playwright 1.65's Firefox 159 (build r1572) crashed the content process when a role or label
// locator and an axe scan both read Element.ariaLabelledByElements (Mozilla bug 2090055, microsoft/playwright#43967).
// Tendo labels sections and the interval input with aria-labelledby, and the journey below locates by role and label
// before every scan, so it hit this intermittently. This page triggers it on every run.
test('axe scan survives earlier role and label lookups on aria-labelledby markup', async ({ page }) => {
  await page.setContent(`<!doctype html><html lang="en"><head><title>Regression 493</title></head><body><main>
    <h1>Settings</h1>
    <section aria-labelledby="appearance-heading"><h2 id="appearance-heading">Appearance</h2><p>Theme</p></section>
    <fieldset><legend id="interval-label">Every</legend><input id="interval" type="number" aria-labelledby="interval-label"></fieldset>
    <label for="name">Name</label><input id="name">
  </main></body></html>`);
  await expect(page.getByRole('region', { name: 'Appearance', exact: true })).toBeVisible();
  await expect(page.getByLabel('Name', { exact: true })).toBeVisible();
  await expect(page.getByRole('spinbutton', { name: 'Every', exact: true })).toBeVisible();
  // The input is named only through aria-labelledby, so this scan passes only if axe resolves the reference.
  await expectNoAxeViolations(page, 'regression-493-aria-labelledby');
  // The scan leaves the browser's own reflection getter in place for the page.
  expect(await page.evaluate(() => Object.getOwnPropertyDescriptor(Element.prototype, 'ariaLabelledByElements')?.get?.name))
    .toBe('get ariaLabelledByElements');
  // The page is still alive and the locators still resolve through aria-labelledby after the scan.
  await expect(page.getByRole('region', { name: 'Appearance', exact: true })).toBeVisible();
  await expect(page.getByRole('spinbutton', { name: 'Every', exact: true })).toBeVisible();
  // A dangling reference leaves the input unnamed; the scan must still report it.
  await page.locator('#interval').evaluate((element) => element.setAttribute('aria-labelledby', 'missing-label'));
  await expect(page.getByLabel('Name', { exact: true })).toBeVisible();
  const broken = await analyzeWcag(page);
  expect(broken.violations.find((violation) => violation.id === 'label')?.nodes.map((node) => node.target.join(' ')),
    'axe reports the input whose aria-labelledby resolves to nothing').toEqual(['#interval']);
});

test('owner journeys stay accessible in Firefox and WebKit', async ({ page, browserName }) => {
  // Includes room for the form sign-in to wait out the shared sign-in throttle's one-minute window.
  test.setTimeout(255_000);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: en['login.title'] })).toBeVisible();
  // The form sign-in waits out the shared sign-in throttle, which every spec of the run draws on.
  await formSignIn(page, 'owner_e2e', password!);
  await expect(page.getByRole('navigation', { name: en['nav.label'] })).toBeVisible();

  // The existing item this test searches for and opens on item detail. It files the item itself through the public
  // API under the owner's linked person, so it does not rely on items another spec left in the household.
  const ownerSession = await page.request.get('/api/v1/session');
  expect(ownerSession.status()).toBe(200);
  const ownerHouseholdId = ((await ownerSession.json()) as { defaultHouseholdId: string }).defaultHouseholdId;
  const searchedTitle = `Water the ${browserName} ferns`;
  const searchedCreate = await page.request.post(`/api/v1/households/${ownerHouseholdId}/items`, {
    headers: { Origin: baseURL, 'Idempotency-Key': `e2e-cross-browser-${browserName}-${crypto.randomUUID()}` },
    data: { title: searchedTitle, subjectId: await linkedPersonId(page.request, ownerHouseholdId, 'owner_e2e'), recurrence: null },
  });
  expect(searchedCreate.status()).toBe(201);
  // The subject the add form files its items under. The test creates it through the public API and picks it by name,
  // so the add form does not depend on subjects another spec created in the shared owner household.
  const formSubjectName = `Cross-browser ${browserName} shelf ${crypto.randomUUID().slice(0, 8)}`;
  const formSubjectCreate = await page.request.post(`/api/v1/households/${ownerHouseholdId}/subjects`, {
    headers: { Origin: baseURL, 'Idempotency-Key': `e2e-cross-browser-subject-${browserName}-${crypto.randomUUID()}` },
    data: { name: formSubjectName, type: 'home' },
  });
  expect(formSubjectCreate.status()).toBe(201);
  const formSubject = await formSubjectCreate.json() as { id: string; name: string };
  expect(formSubject.name).toBe(formSubjectName);

  const uniqueTitle = (width: number) => `Cross-browser ${browserName} ${width} ${Date.now()}`;
  const assertViewport = async (path: string, heading: string, width: number, theme: 'light' | 'dark') => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(path);
    await ready(page, heading, path);
    if (theme === 'dark') await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    else await expect(page.locator('html')).not.toHaveAttribute('data-theme', 'dark');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${browserName} ${path} ${theme} ${width}px overflow`).toBeLessThanOrEqual(0);
    await expectNoAxeViolations(page, `${browserName}-${path.replaceAll('/', '-')}-${theme}-${width}`);
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0); });
    // Identify the first Tab target in DOM order and measure it unfocused, before any Tab press.
    const marked = await page.evaluate(() => {
      document.querySelectorAll<HTMLElement>('[data-cross-browser-first-tab]').forEach((element) => { delete element.dataset.crossBrowserFirstTab; });
      const element = Array.from(document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])'))
        .find((candidate) => !candidate.matches(':disabled') && candidate.getClientRects().length > 0 && getComputedStyle(candidate).visibility !== 'hidden');
      if (!element) return false;
      element.dataset.crossBrowserFirstTab = 'true';
      return true;
    });
    expect(marked, `${browserName} ${path} has a first Tab target`).toBe(true);
    const target = page.locator('[data-cross-browser-first-tab="true"]');
    const unfocused = await target.evaluate(focusIndicatorSignature);
    await page.keyboard.press('Tab');
    await expect(target, `${browserName} ${path} first Tab focuses the identified target`).toBeFocused();
    expect(await target.evaluate((element) => { const rect = element.getBoundingClientRect(); return rect.width > 0 && rect.height > 0; }), `${browserName} ${path} first tab target visible`).toBe(true);
    expect(await target.evaluate(hasPaintedFocusIndicator), `${browserName} ${path} first tab has a painted focus indicator`).toBe(true);
    expect(await target.evaluate(focusIndicatorSignature), `${browserName} ${path} focused indicator differs from unfocused`).not.toBe(unfocused);
    if (path === '/') {
      const primary = page.getByRole('main').getByRole('button', { name: en['items.add'], exact: true });
      for (let stop = 0; stop < 20 && !(await primary.evaluate((element) => element === document.activeElement)); stop += 1) await page.keyboard.press('Tab');
      await expect(primary, `${browserName} Home keyboard pass reaches primary add action`).toBeFocused();
    }
  };

  const routeChecks = [
    { path: '/', heading: en['home.overview'] },
    { path: '/items', heading: en['allItems.title'] },
    { path: '/people', heading: en['subjects.title'] },
    { path: '/members', heading: en['members.title'] },
    { path: '/account', heading: en['account.title'] },
  ];
  for (const width of [390, 1280]) {
    for (const route of routeChecks) await assertViewport(route.path, route.heading, width, 'light');
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/items');
    await ready(page, en['allItems.title'], '/items');
    const search = page.getByRole('searchbox', { name: en['allItems.search'], exact: true });
    await search.fill('Water');
    await page.getByRole('button', { name: en['allItems.searchButton'], exact: true }).click();
    const link = page.getByRole('region', { name: en['allItems.results'] }).getByRole('link', { name: searchedTitle, exact: true });
    await expect(link).toBeVisible();
    const detailTitle = (await link.innerText()).trim();
    expect(detailTitle).toBe(searchedTitle);
    const detailPath = await link.getAttribute('href');
    expect(detailPath).toMatch(/^\/items\//);
    await page.goto('/');
    await assertViewport('/', en['home.overview'], width, 'light');
    await page.getByRole('button', { name: en['items.add'], exact: true }).click();
    const form = page.getByRole('form', { name: en['items.add.formLabel'] });
    const itemTitle = uniqueTitle(width);
    await form.getByLabel(en['items.title'], { exact: true }).fill(itemTitle);
    await form.getByLabel(en['items.subject'], { exact: true }).selectOption({ label: formSubjectName });
    await form.getByRole('button', { name: en['items.add.submit'], exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: itemTitle })).toContainText(itemTitle);
    const session = await page.request.get('/api/v1/session');
    expect(session.status()).toBe(200);
    const { defaultHouseholdId } = await session.json() as { defaultHouseholdId: string };
    const activeItems = await page.request.get(`/api/v1/households/${defaultHouseholdId}/items?limit=100&done=false`);
    expect(activeItems.status()).toBe(200);
    const createdItem = ((await activeItems.json()) as { items: Array<{ id: string; title: string; done: boolean; subjectId: string }> }).items.find((item) => item.title === itemTitle && !item.done);
    expect(createdItem, `${browserName} created item persists after add`).toBeDefined();
    expect(createdItem!.subjectId, `${browserName} created item is filed under the chosen subject`).toBe(formSubject.id);
    const itemId = createdItem!.id;
    // Search immediately after the API confirms the create, without visiting detail or completing first. This
    // reproduces the reported search-after-add path with a fresh All items page and both submit mechanisms.
    await page.goto('/items');
    await ready(page, en['allItems.title'], '/items');
    const newItemSearch = page.getByRole('searchbox', { name: en['allItems.search'], exact: true });
    await newItemSearch.fill(itemTitle);
    await page.getByRole('button', { name: en['allItems.searchButton'], exact: true }).click();
    const results = page.getByRole('region', { name: en['allItems.results'] });
    const searchedItem = results.getByRole('link', { name: itemTitle, exact: true });
    await expect(searchedItem, `${browserName} click submit finds the newly created item`).toBeVisible();
    await page.goto('/items');
    await ready(page, en['allItems.title'], '/items');
    const enterSearch = page.getByRole('searchbox', { name: en['allItems.search'], exact: true });
    await enterSearch.fill(itemTitle);
    await enterSearch.press('Enter');
    await expect(page.getByRole('region', { name: en['allItems.results'] }).getByRole('link', { name: itemTitle, exact: true }),
      `${browserName} Enter submit finds the newly created item`).toBeVisible();
    await page.goto(`/items/${itemId}`);
    await expect(page.getByRole('heading', { level: 1, name: itemTitle })).toBeVisible();
    await page.getByRole('button', { name: en['items.done.label'].replace('{{title}}', itemTitle), exact: true }).click();
    await expect(page.getByRole('button', { name: en['items.undo'], exact: true })).toBeVisible();
    const undoRequest = page.waitForResponse((response) => response.url().includes(`/items/${itemId}/completions/`) && response.request().method() === 'PATCH');
    await page.getByRole('button', { name: en['items.undo'], exact: true }).click();
    expect((await undoRequest).status(), `${browserName} undo accepted by API`).toBe(200);
    const persistedItem = await page.request.get(`/api/v1/households/${defaultHouseholdId}/items/${itemId}`);
    expect(persistedItem.status()).toBe(200);
    expect((await persistedItem.json() as { title: string; done: boolean })).toMatchObject({ title: itemTitle, done: false });
    await assertViewport(detailPath!, detailTitle, width, 'light');
  }
  // Change appearance using the actual Account control, then verify all required routes at both widths.
  await page.goto('/account');
  await ready(page, en['account.title'], '/account');
  await page.getByRole('main').getByRole('group', { name: en['account.appearance.title'], exact: true }).getByRole('button', { name: en['account.appearance.dark'], exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  for (const width of [390, 1280]) for (const route of routeChecks) await assertViewport(route.path, route.heading, width, 'dark');
});
