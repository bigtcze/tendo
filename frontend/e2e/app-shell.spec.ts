import { expect } from '@playwright/test';
import cs from '../src/i18n/locales/cs.json' with { type: 'json' };
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { accountMenu, chooseLocale, homeHeadings, ownedHouseholdTest, required, row, waitForSettledHome } from './appPage';

// e/f/g/r: the app shell itself. Go serves every deep link, the document with its security headers and hashed assets
// as immutable; unrecognized paths offer a way home, the chosen locale applies and survives a reload, and Home fits
// phone, tablet and desktop widths. This spec owns a runner-seeded household and owner (scripts/e2e_db_fixtures.py)
// that holds no items, so the empty Home that f reads in both languages is this household's own state and not whatever
// the shared journey had not yet created. Each test gets a fresh page, locale storage and viewport from
// ownedHouseholdTest, so none of them inherits another's route, language or size, and its clean exact page ledger.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const shellLogin = required('E2E_SHELL_OWNER_LOGIN');

const test = ownedHouseholdTest(baseURL, shellLogin, existingAccountPassword);

test('e. deep link reload is served by Go, and unrecognized app paths offer home recovery', async ({ page }) => {
  const deep = await page.goto('/some/deep/route');
  expect(deep?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: en['app.notFound.title'] })).toBeVisible();
  await expect(page.getByRole('link', { name: en['app.notFound.home'], exact: true })).toHaveAttribute('href', '/');
  await page.getByRole('link', { name: en['app.notFound.home'], exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();

  const noHouseholdPath = await page.goto('/people');
  expect(noHouseholdPath?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: en['subjects.title'] })).toBeVisible();
  await page.goto(`/items/${'invalid-resource-path'}/detail`);
  await expect(page.getByRole('heading', { level: 1, name: en['app.notFound.title'] })).toBeVisible();
  await expect(page.getByRole('link', { name: en['app.notFound.home'], exact: true })).toHaveAttribute('href', '/');
});

test('f. Czech locale applies, persists across reload, and switches back', async ({ page }) => {
  await chooseLocale(page, 'cs');
  await page.goto('/');
  await expect(page.getByText(cs['home.empty.title'])).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'cs');
  await page.reload();
  await expect(page.getByText(cs['home.empty.title'])).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'cs');
  await chooseLocale(page, 'en');
  await page.goto('/');
  await expect(page.getByText(en['home.empty.title'])).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

test('n. the people screen fits 360px with the add form open and switches to Czech and back', async ({ page }) => {
  await page.goto('/people');
  await page.setViewportSize({ width: 360, height: 740 });
  try {
    await page.getByRole('button', { name: en['subjects.add'], exact: true }).click();
    await expect(page.getByRole('form', { name: en['subjects.add.formLabel'] })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow, '360px horizontal overflow on people screen').toBeLessThanOrEqual(0);
  } finally {
    await page.setViewportSize({ width: 1280, height: 720 });
  }
  await expectNoAxeViolations(page, 'people-add-form');

  // Add is a modal dialog (V3-11): the page behind it is inert until it closes.
  await page.getByRole('form', { name: en['subjects.add.formLabel'] })
    .getByRole('button', { name: en['subjects.cancel'], exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: en['subjects.add'], exact: true })).toBeFocused();
  await chooseLocale(page, 'cs');
  await page.getByRole('navigation', { name: cs['nav.label'] }).getByRole('link', { name: cs['home.people'], exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: cs['subjects.title'] })).toBeVisible();
  await page.getByRole('button', { name: cs['subjects.add'], exact: true }).click();
  await expect(page.getByRole('form', { name: cs['subjects.add.formLabel'] })).toBeVisible();
  await page.getByRole('form', { name: cs['subjects.add.formLabel'] })
    .getByRole('button', { name: cs['subjects.cancel'], exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await chooseLocale(page, 'en');
  await page.getByRole('navigation', { name: en['nav.label'] }).getByRole('link', { name: en['home.people'], exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: en['subjects.title'] })).toBeVisible();

  await page.getByRole('link', { name: en['nav.home'], exact: true }).click();
  await waitForSettledHome(page, 'shell_owner_e2e household');
  expect(new URL(page.url()).pathname).toBe('/');
});

test('h. People and things opens from home at /people and lists the owner’s member profile only', async ({ page }) => {
  await page.goto('/');
  await waitForSettledHome(page, 'shell_owner_e2e household');
  await page.getByRole('link', { name: en['home.people'], exact: true }).click();
  await expect(page).toHaveURL(/\/people$/);
  expect(new URL(page.url()).pathname).toBe('/people');
  await expect(page.getByRole('heading', { level: 1, name: en['subjects.title'] })).toBeVisible();
  await expect(page.getByRole('heading', { name: en['subjects.empty.title'] })).toHaveCount(0);

  // The runner seeds exactly one canonical person for this household: the shell owner’s profile.
  const session = await page.request.get('/api/v1/session');
  expect(session.status()).toBe(200);
  const { defaultHouseholdId, userId } = await session.json() as { defaultHouseholdId: string; userId: string };
  expect(defaultHouseholdId).toBe(required('E2E_SHELL_HOUSEHOLD_ID'));
  const subjects = await page.request.get(`/api/v1/households/${defaultHouseholdId}/subjects?archived=false`);
  expect(subjects.status()).toBe(200);
  const { items } = await subjects.json() as { items: unknown[] };
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ name: shellLogin, type: 'person', archived: false, linkedUserId: userId });
  await expect(row(page, shellLogin)).toContainText(en['subjects.type.person']);
  await expect(row(page, shellLogin)).toContainText(en['subjects.member.row'].replace('{{login}}', shellLogin));
});

test('m. People navigation survives reload, Back, and a deep link', async ({ page }) => {
  await page.goto('/');
  await waitForSettledHome(page, 'shell_owner_e2e household');
  await page.getByRole('navigation', { name: en['nav.label'] })
    .getByRole('link', { name: en['home.people'], exact: true }).click();
  await expect(page).toHaveURL(/\/people$/);
  expect(new URL(page.url()).pathname).toBe('/people');
  await expect(page.getByRole('heading', { level: 1, name: en['subjects.title'] })).toBeVisible();
  await expect(row(page, shellLogin)).toBeVisible();

  await page.reload();
  expect(new URL(page.url()).pathname).toBe('/people');
  await expect(page.getByRole('heading', { level: 1, name: en['subjects.title'] })).toBeVisible();
  await expect(row(page, shellLogin)).toBeVisible();

  await page.goBack();
  expect(new URL(page.url()).pathname).toBe('/');
  await expect(page.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();

  const response = await page.goto('/people');
  expect(response?.status()).toBe(200);
  expect(new URL(page.url()).pathname).toBe('/people');
  await expect(page.getByRole('heading', { level: 1, name: en['subjects.title'] })).toBeVisible();
  await expect(row(page, shellLogin)).toBeVisible();
  const subjects = await page.request.get('/api/v1/session');
  expect(subjects.status()).toBe(200);
  const session = await subjects.json() as { defaultHouseholdId: string; userId: string };
  const persisted = await page.request.get(`/api/v1/households/${session.defaultHouseholdId}/subjects?archived=false`);
  expect(persisted.status()).toBe(200);
  expect((await persisted.json() as { items: Array<{ name: string; linkedUserId: string | null }> }).items)
    .toContainEqual(expect.objectContaining({ name: shellLogin, linkedUserId: session.userId }));
});

test('g. layout fits mobile and desktop viewports without horizontal overflow', async ({ page }) => {
  for (const viewport of [
    { width: 360, height: 740 },
    { width: 768, height: 1024 },
    { width: 1280, height: 800 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
    await expect(accountMenu(page)).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow, `${viewport.width}px horizontal overflow`).toBeLessThanOrEqual(0);
  }
});

test('r. the served document carries the security headers and hashed assets are cached as immutable', async ({ page }) => {
  const response = await page.goto('/');
  expect(response?.status()).toBe(200);
  expect(response?.headers()['content-security-policy']).toContain("default-src 'self'");
  expect(response?.headers()['x-frame-options']).toBe('DENY');
  expect(response?.headers()['x-content-type-options']).toBe('nosniff');
  await expect(page.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
  const asset = await page.evaluate(
    () => document.querySelector<HTMLScriptElement>('script[src^="/assets/"]')?.src ?? '',
  );
  expect(asset).toContain('/assets/');
  const assetResponse = await page.request.get(asset);
  expect(assetResponse.status()).toBe(200);
  expect(assetResponse.headers()['cache-control']).toBe('public, max-age=31536000, immutable');
});
