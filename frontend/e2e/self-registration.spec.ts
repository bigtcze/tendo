import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import cs from '../src/i18n/locales/cs.json' with { type: 'json' };
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { applyReadDelay, required, signOutFromMenu, trackInFlightApiFetches, waitForSettledHome } from './appPage';
import { pageLedger, type PageLedger } from './pageLedger';
import { measureTargets, pressedBelow, TARGET_SELECTOR } from './targetSize';

// WCAG 2.5.8 minimum for the pending and create-account surfaces, through the one predicate the other browser checks use.
const shortTargets = async (page: Page) =>
  (await page.locator(TARGET_SELECTOR).evaluateAll(measureTargets))
    .filter((node) => !node.srOnly && node.box.width > 0 && node.box.height > 0 && pressedBelow(node, 24))
    .map((node) => node.ariaLabel || node.text || node.type);

// Self-registration needs TENDO_REGISTRATION_ENABLED=true, which only the `items` group's app process sets (see GROUPS in
// scripts/e2e-native-runner.py). Nothing else in that group reads the signed-out screen or counts accounts, so the flag
// cannot change another spec's state. One journey, serial, because each step depends on the account the previous made.
const baseURL = required('E2E_BASE_URL');
const login = 'newcomer_e2e';
const password = 'self registered passphrase';
const householdName = 'Nová domácnost';

test.describe.configure({ mode: 'serial' });

test.describe('Self-registration', () => {
  let page: Page;
  let context: BrowserContext;
  let ledger: PageLedger;

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'Europe/Prague' });
    await applyReadDelay(context);
    page = await context.newPage();
    await trackInFlightApiFetches(page);
    ledger = pageLedger(page, 'self-registration');
    // The boot probe and the sign-out's follow-up probe answer 401 while signed out.
    ledger.allow('/api/v1/session', 401);
  });

  test.afterAll(async () => {
    try {
      ledger.assertClean(['GET /api/v1/session 401']);
    } finally {
      await context.close();
    }
  });

  test('a. the sign-in screen offers account creation and the form creates a pending account', async () => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: en['login.welcome'] })).toBeVisible();
    await page.getByRole('button', { name: en['register.open'], exact: true }).click();
    await expect(page.getByLabel(en['onboarding.login'], { exact: true })).toBeFocused();
    await expectNoAxeViolations(page, 'self-registration create-account en');
    expect(await shortTargets(page), 'create-account targets under 24 px').toEqual([]);
    await page.getByLabel(en['onboarding.login'], { exact: true }).fill(login);
    await page.getByLabel(en['onboarding.password'], { exact: true }).fill(password);
    await page.getByRole('button', { name: en['register.submit'], exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: en['registration.household.title'] })).toBeVisible();
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await expectNoAxeViolations(page, 'self-registration household en');
    expect(await shortTargets(page), 'household step targets under 24 px').toEqual([]);
  });

  test('b. the pending step survives a reload and holds at a deep link', async () => {
    await page.goto('/items');
    await expect(page.getByRole('heading', { level: 1, name: en['registration.household.title'] })).toBeVisible();
    await expect(page.getByLabel(en['onboarding.timezone'])).toHaveValue('Europe/Prague');
    await expect(page.getByRole('navigation')).toHaveCount(0);
  });

  test('b2. the Czech pending step and create-account panel meet the same WCAG scan', async () => {
    await page.goto('/');
    await page.evaluate(() => localStorage.setItem('tendo.locale', 'cs'));
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'cs');
    await expect(page.getByRole('heading', { level: 1, name: cs['registration.household.title'] })).toBeVisible();
    await expectNoAxeViolations(page, 'self-registration household cs');
    expect(await shortTargets(page), 'Czech household step targets under 24 px').toEqual([]);
    await page.evaluate(() => localStorage.setItem('tendo.locale', 'en'));
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: en['registration.household.title'] })).toBeVisible();
  });

  test('b3. the Czech create-account panel meets the same WCAG scan', async ({ browser }) => {
    // A separate signed-out context, so the scan sees the sign-in screen a visitor gets and the journey's account is untouched.
    const guestContext = await browser.newContext({ baseURL, locale: 'cs-CZ', timezoneId: 'Europe/Prague' });
    try {
      const guest = await guestContext.newPage();
      await guest.goto('/');
      await guest.evaluate(() => localStorage.setItem('tendo.locale', 'cs'));
      await guest.reload();
      await expect(guest.locator('html')).toHaveAttribute('lang', 'cs');
      await guest.getByRole('button', { name: cs['register.open'], exact: true }).click();
      await expect(guest.getByLabel(cs['onboarding.login'], { exact: true })).toBeFocused();
      await expectNoAxeViolations(guest, 'self-registration create-account cs');
      expect(await shortTargets(guest), 'Czech create-account targets under 24 px').toEqual([]);
    } finally {
      await guestContext.close();
    }
  });

  test('c. sign out and sign back in while pending return to the household step', async () => {
    await signOutFromMenu(page);
    await expect(page.getByRole('heading', { level: 1, name: en['login.welcome'] })).toBeVisible();
    await page.getByLabel(en['login.login'], { exact: true }).fill(login);
    await page.getByLabel(en['login.password'], { exact: true }).fill(password);
    await page.getByRole('button', { name: en['login.submit'], exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: en['registration.household.title'] })).toBeVisible();
    await expect(page.getByRole('navigation')).toHaveCount(0);
  });

  test('d. creating the household enters the app on it', async () => {
    await page.getByLabel(en['onboarding.householdName'], { exact: true }).fill(householdName);
    await page.getByRole('button', { name: en['onboarding.submit'], exact: true }).click();
    await waitForSettledHome(page, householdName);
  });
});
