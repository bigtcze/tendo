import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import cs from '../src/i18n/locales/cs.json' with { type: 'json' };
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import {
  applyReadDelay,
  householdSelector,
  required,
  signOutFromMenu,
  trackInFlightApiFetches,
  waitForSettledHome,
  waitForSettledHouseholdRequests,
} from './appPage';
import { waitForSettledAnimations } from './motion';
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

// A household a second self-registered account creates through the API, and the invitation that brings the newcomer
// into it. The owner's password is its own; the invitation token is a secret and is never printed or stored.
const ownerLogin = 'owner_switch_e2e';
const ownerPassword = 'owner switch passphrase';
const ownerHouseholdName = 'Sousední domácnost';

/**
 * Creates a self-registered account and its household through the public API, in its own browser context so its
 * session cookie never reaches the journey's page. The returned context stays signed in as that owner.
 */
async function selfRegisterWithHousehold(browser: Browser, accountLogin: string, accountPassword: string, household: string) {
  const owner = await browser.newContext({ baseURL, locale: 'en-US' });
  const registered = await owner.request.post('/api/v1/auth/registration', {
    headers: { Origin: baseURL },
    data: { login: accountLogin, password: accountPassword },
  });
  expect(registered.status(), `${accountLogin} self-registration`).toBe(201);
  const created = await owner.request.put('/api/v1/auth/registration/household', {
    headers: { Origin: baseURL },
    data: { householdName: household, timezone: 'Europe/Prague' },
  });
  expect(created.status(), `${accountLogin} household creation`).toBe(200);
  const session = (await created.json()) as { defaultHouseholdId: string };
  return { context: owner, householdId: session.defaultHouseholdId };
}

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

  test('e2. a completed account joins another household by invitation and switches between its households', async ({ browser }) => {
    // The owner is a second self-registered account with its own household, created through the API. The invitation is
    // a secret: it is used once here and never printed. The newcomer is the journey's account, signed in on its own
    // household from step d, so the join adds a second membership and the switches run from the top bar.
    test.setTimeout(120_000);
    const owner = await selfRegisterWithHousehold(browser, ownerLogin, ownerPassword, ownerHouseholdName);
    try {
      const invitationResponse = await owner.context.request.post(`/api/v1/households/${owner.householdId}/invitations`, {
        headers: { Origin: baseURL, 'Idempotency-Key': `self-registration-e2e-${randomUUID()}` },
        data: {},
      });
      expect(invitationResponse.status(), 'owner invitation').toBe(201);
      const { token } = (await invitationResponse.json()) as { token: string };
      await page.goto(`/invite#${token}`);
      await expect(page.getByRole('heading', { level: 1, name: en['invite.signedIn.title'].replace('{{login}}', login) })).toBeVisible();
      await waitForSettledAnimations(page);
      const joinResponse = page.waitForResponse(
        (response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/invitations/accept',
      );
      await page.getByRole('button', { name: en['invite.join'], exact: true }).click();
      expect((await joinResponse).status()).toBe(201);
      await waitForSettledHome(page, ownerHouseholdName);

      // Switch to the first household, then back to the joined one, from the top bar; Home is asserted after each switch.
      await page
        .getByRole('banner')
        .getByRole('button', { name: householdSelector(ownerHouseholdName) })
        .click();
      await page
        .getByRole('group', { name: householdSelector(ownerHouseholdName) })
        .getByRole('button', { name: householdName, exact: true })
        .click();
      await waitForSettledHome(page, householdName);
      await page
        .getByRole('banner')
        .getByRole('button', { name: householdSelector(householdName) })
        .click();
      await page
        .getByRole('group', { name: householdSelector(householdName) })
        .getByRole('button', { name: ownerHouseholdName, exact: true })
        .click();
      await waitForSettledHome(page, ownerHouseholdName);
      await waitForSettledHouseholdRequests(page);
    } finally {
      await owner.context.close();
    }
  });
});

// Two independent journeys, each in its own context, so they cannot disturb the serial journey above. The registration
// answers are real server answers except where a test says it intercepts one.
test.describe('Self-registration from a deep link and while registration is switched off', () => {
  let context: BrowserContext;
  let page: Page;

  test.beforeEach(async ({ browser }) => {
    context = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'Europe/Prague' });
    await applyReadDelay(context);
    page = await context.newPage();
    await trackInFlightApiFetches(page);
  });

  test.afterEach(async () => {
    await context.close();
  });

  test('e. a pending account opened on a deep link finishes its household and lands on Home', async () => {
    const deepLogin = 'deep_link_newcomer_e2e';
    const ledger = pageLedger(page, 'self-registration deep link');
    ledger.allow('/api/v1/session', 401);
    try {
      await page.goto('/register');
      await page.getByLabel(en['onboarding.login'], { exact: true }).fill(deepLogin);
      await page.getByLabel(en['onboarding.password'], { exact: true }).fill(password);
      await page.getByRole('button', { name: en['register.submit'], exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: en['registration.household.title'] })).toBeVisible();
      // A deep link the pending step holds, and which must not be the address the app finishes on.
      await page.goto('/items');
      await expect(page.getByRole('heading', { level: 1, name: en['registration.household.title'] })).toBeVisible();
      await page.getByLabel(en['onboarding.householdName'], { exact: true }).fill('Deep link domácnost');
      await page.getByRole('button', { name: en['onboarding.submit'], exact: true }).click();
      await waitForSettledHome(page, 'Deep link domácnost');
      await expect.poll(() => new URL(page.url()).pathname).toBe('/');
    } finally {
      ledger.assertClean(['GET /api/v1/session 401']);
    }
  });

  test('f. registration switched off while the form is open shows the closed message and offers no entry on Back', async () => {
    const ledger = pageLedger(page, 'self-registration closed');
    ledger.allow('/api/v1/session', 401);
    // The server answers "disabled" to the submit only, as if the operator switched registration off meanwhile. The
    // availability read at sign-in still said open, so the form is shown; the answer to the submit is the refusal.
    ledger.allow('/api/v1/auth/registration', 404);
    await page.route('**/api/v1/auth/registration', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await route.fulfill({
        status: 404,
        contentType: 'application/problem+json',
        body: JSON.stringify({ type: 'about:blank', title: 'Not Found', status: 404, code: 'registration_disabled' }),
      });
    });
    try {
      await page.goto('/');
      await page.getByRole('button', { name: en['register.open'], exact: true }).click();
      await page.getByLabel(en['onboarding.login'], { exact: true }).fill('closed_newcomer_e2e');
      await page.getByLabel(en['onboarding.password'], { exact: true }).fill(password);
      await page.getByRole('button', { name: en['register.submit'], exact: true }).click();
      await expect(page.getByRole('alert')).toHaveText(en['registration.error.closed']);
      await page.getByRole('button', { name: en['register.back'], exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: en['login.welcome'] })).toBeVisible();
      await expect(page.getByRole('button', { name: en['register.open'], exact: true })).toHaveCount(0);
    } finally {
      ledger.assertClean(['GET /api/v1/session 401', 'POST /api/v1/auth/registration 404']);
    }
  });
});
