import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { applyReadDelay, homeHeadings, required, trackInFlightApiFetches } from './appPage';
import { pageLedger, type PageLedger } from './pageLedger';
import { auditContrast, contrastShortfalls } from './contrastAudit';

// First-run onboarding is the one genuine global precondition: `PUT /api/v1/auth/setup` is single-shot and the
// signed-out UI shows onboarding instead of login until it succeeds. This project runs first in every required group,
// before the `e2e-*` projects, which sign in as the owner that these steps create. The four steps are one form journey on one page, so they stay serial.
const baseURL = required('E2E_BASE_URL');
const setupToken = required('E2E_SETUP_TOKEN');
const ownerPassword = required('E2E_OWNER_PASSWORD');
const ownerLogin = 'owner_e2e';
const householdName = 'Veselí';
const wrongSetupCode = 'A'.repeat(43) + '=';

test.describe.configure({ mode: 'serial' });

test.describe('First-run onboarding', () => {
  let page: Page;
  let context: BrowserContext;
  let ledger: PageLedger;
  let householdId = '';

  test.beforeAll(async ({ browser }) => {
    context = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'America/New_York' });
    await applyReadDelay(context);
    page = await context.newPage();
    await trackInFlightApiFetches(page);
    ledger = pageLedger(page, 'onboarding');
    // Signed out, the boot probe answers 401; the wrong setup code in step b answers 401 on the setup PUT.
    ledger.allow('/api/v1/session', 401);
    ledger.allow('/api/v1/auth/setup', 401);
  });

  test.afterAll(async () => {
    try {
      // Exactly the failures steps a–d produce: the boot probe and the one refused setup code. Step d's setup
      // replay uses page.request, which the page ledger does not see, and answers 409 by design.
      ledger.assertClean(['GET /api/v1/session 401', 'PUT /api/v1/auth/setup 401']);
    } finally {
      await context.close();
    }
  });

  test('a. before setup the onboarding form proposes the browser time zone', async () => {
    const response = await page.goto('/');
    expect(response?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1, name: en['onboarding.title'] })).toBeVisible();
    await expect(page.locator('#onboarding-timezone')).toHaveValue('America/New_York');
    await expect(page.getByRole('combobox')).toHaveCount(1); // only the time zone select
    await expect(page.getByText(/switch household/i)).toHaveCount(0);

    await page.setViewportSize({ width: 360, height: 740 });
    try {
      await expect(page.getByRole('button', { name: en['onboarding.submit'] })).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, '360px horizontal overflow on onboarding').toBeLessThanOrEqual(0);
    } finally {
      await page.setViewportSize({ width: 1280, height: 720 });
    }
  });

  test('b. a wrong setup code shows an alert and keeps the entered fields', async () => {
    await page.getByLabel(en['onboarding.setupCode'], { exact: true }).fill(wrongSetupCode);
    await page.getByLabel(en['onboarding.householdName']).fill(householdName);
    await page.locator('#onboarding-login').fill(ownerLogin);
    await page.locator('#onboarding-password').fill(ownerPassword);
    await page.getByRole('button', { name: en['onboarding.submit'] }).click();
    await expect(page.getByRole('alert').filter({ hasText: en['onboarding.error.setupCode'] })).toBeVisible();
    await expect(page.getByLabel(en['onboarding.householdName'])).toHaveValue(householdName);
    await expect(page.locator('#onboarding-login')).toHaveValue(ownerLogin);
    await expect(page.locator('#onboarding-timezone')).toHaveValue('America/New_York');
    await expectNoAxeViolations(page, 'onboarding-error');
    const contrastRows = await auditContrast(page, 'onboarding-error');
    expect(contrastRows.some((row) => (row.kind === 'text' || row.kind === 'placeholder') && !row.exempt && row.ratio !== null), 'onboarding-error has measured non-exempt text').toBe(true);
    expect(contrastRows.some((row) => row.kind === 'boundary' && row.ratio !== null), 'onboarding-error has a measured control boundary').toBe(true);
    // describe() names elements tag#id plus up to two classes, so match the id prefix and the [value] suffix.
    const measuredValue = (prefix: string) => contrastRows.some((row) => row.kind === 'text' && !row.exempt && row.ratio !== null && row.name.startsWith(prefix) && row.name.endsWith('[value]'));
    expect(measuredValue('input#household-name'), 'household name value is measured').toBe(true);
    expect(measuredValue('select#onboarding-timezone'), 'time zone selected value is measured').toBe(true);
    expect(contrastShortfalls(contrastRows), 'onboarding-error contrast failures').toEqual([]);
    console.log(`contrast-summary onboarding-error ${JSON.stringify({ measured: contrastRows.length, shortfalls: contrastShortfalls(contrastRows).length })}`);
    await test.info().attach('contrast-evidence-onboarding.json', { body: JSON.stringify(contrastRows, null, 2), contentType: 'application/json' });
  });

  test('c. correcting the time zone and onboarding lands on the empty home, skipping login', async () => {
    await page.locator('#onboarding-timezone').selectOption('Europe/Prague');
    await page.getByLabel(en['onboarding.setupCode'], { exact: true }).fill(setupToken);
    await page.getByRole('button', { name: en['onboarding.submit'] }).click();

    await expect(page.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
    await expect(page.getByText(en['home.empty.title'])).toBeVisible();
    await expect(page.getByRole('heading', { name: en['login.title'] })).toHaveCount(0);
    await expect(page.getByRole('combobox')).toHaveCount(0);
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(page.getByText(/switch household/i)).toHaveCount(0);
    await expectNoAxeViolations(page, 'home-empty');

    const session = await page.request.get('/api/v1/session');
    expect(session.status()).toBe(200);
    const body = (await session.json()) as { defaultHouseholdId: string };
    householdId = body.defaultHouseholdId;
    expect(householdId).toMatch(/^[0-9a-f-]{36}$/);

    const household = await page.request.get(`/api/v1/households/${householdId}`);
    expect(household.status()).toBe(200);
    const details = (await household.json()) as { name: string; timezone: string };
    expect(details.timezone).toBe('Europe/Prague');
    expect(details.name).toBe(householdName);

    expect(await page.locator('body').innerText()).not.toContain(householdId);
    expect(await page.content()).not.toContain(householdId);

    const cookies = await page.context().cookies();
    const sessionCookie = cookies.find((cookie) => cookie.name === 'tendo_session');
    expect(sessionCookie?.httpOnly).toBe(true);
    expect(sessionCookie?.sameSite).toBe('Lax');
    expect(sessionCookie?.value ?? '').not.toBe('');
  });

  test('d. reload keeps the session and setup is closed afterwards', async () => {
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
    await expect(page.getByText(en['home.empty.title'])).toBeVisible();

    const again = await page.request.put('/api/v1/auth/setup', {
      headers: { Origin: baseURL, 'X-Tendo-Setup-Token': setupToken },
      data: { login: 'second_owner', password: ownerPassword, householdName: 'Second', timezone: 'Europe/Prague' },
    });
    expect(again.status()).toBe(409);
  });
});
