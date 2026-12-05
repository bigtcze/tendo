import { expect } from '@playwright/test';
import { cs } from '../src/i18n/cs';
import { en } from '../src/i18n/en';
import { accountMenu, chooseLocale, homeHeadings, ownedHouseholdTest, required } from './appPage';

// e/f/g: the app shell itself. Go serves every deep link, unrecognized paths offer a way home, the chosen locale applies
// and survives a reload, and Home fits phone, tablet and desktop widths. This spec owns a runner-seeded household and
// owner (scripts/e2e_db_fixtures.py) that holds no items, so the empty Home that f reads in both languages is this
// household's own state and not whatever the shared journey had not yet created. Each test gets a fresh page, locale
// storage and viewport from ownedHouseholdTest, so none of them inherits another's route, language or size.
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
