import { expect, test as base } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { applyReadDelay, homeHeadings, ownerSessionState, required, trackInFlightApiFetches, type SessionState } from './appPage';
import { pageLedger } from './pageLedger';

// g1: the MCP consent page's error states, on a dedicated runner-seeded owner in a fresh browser context. n32 walks a
// real request through the same page. The dead-request read must answer 404, so this page keeps its own exact ledger
// instead of the auto-clean ledger of ownedHouseholdTest.
const baseURL = required('E2E_BASE_URL');
const ownerLogin = required('E2E_CONNECT_OWNER_LOGIN');
const ownerPassword = required('E2E_EXISTING_PASSWORD');

const test = base.extend<object, { ownerState: SessionState }>({
  ownerState: [async ({ browser }, provide) => {
    await provide(await ownerSessionState(browser, baseURL, ownerLogin, ownerPassword));
  }, { scope: 'worker', timeout: 90_000 }],
  storageState: async ({ ownerState }, provide) => { await provide(ownerState); },
  context: async ({ context }, provide) => {
    await applyReadDelay(context);
    await provide(context);
  },
});
test.use({ locale: 'en-US', timezoneId: 'America/New_York' });

test('g1. the MCP consent page cannot be framed, strips its fragment and states a dead request calmly', async ({ page }) => {
  await trackInFlightApiFetches(page);
  const ledger = pageLedger(page, 'MCP consent errors');
  // V5-12 A3b: /connect is where the authorization endpoint lands. This step covers only its error states: a carried
  // error code, and a request the server does not know.
  const response = await page.goto('/connect#error=invalid_client');
  expect(response?.status()).toBe(200);
  expect(response?.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(response?.headers()['x-frame-options']).toBe('DENY');
  expect(response?.headers()['referrer-policy']).toBe('same-origin');
  await expect(page.getByRole('heading', { level: 1, name: en['connect.problem.title'] })).toBeVisible();
  await expect(page.getByText(en['connect.problem.invalid_client'], { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: en['connect.allow'], exact: true })).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe('');
  expect(new URL(page.url()).pathname).toBe('/connect');
  await expectNoAxeViolations(page, 'connect-error');
  await page.setViewportSize({ width: 320, height: 640 });
  try {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, '320px horizontal overflow on /connect').toBeLessThanOrEqual(0);
  } finally {
    await page.setViewportSize({ width: 1280, height: 720 });
  }

  // Mixed keys are never interpreted: the generic invalid-request message.
  // The second and third visits are same-document fragment navigations (goto returns null), so they exercise the app's hashchange capture.
  await page.goto(`/connect#request=${'A'.repeat(43)}&error=invalid_client`);
  await expect(page.getByText(en['connect.problem.request'], { exact: true })).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');

  // A pattern-valid handle the server does not know is "no longer valid": with an unknown handle, or with no binding
  // cookie, the request read answers 404.
  const handle = 'B'.repeat(43);
  const consentPath = `/api/v1/mcp/authorization-requests/${handle}`;
  ledger.allow(consentPath, 404);
  const read = page.waitForResponse((candidate) => new URL(candidate.url()).pathname === consentPath);
  await page.goto(`/connect#request=${handle}`);
  expect((await read).status()).toBe(404);
  await expect(page.getByText(en['connect.gone'], { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: en['connect.allow'], exact: true })).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe('');
  // The dead request is dropped, so it never comes back on a later visit or sign-in.
  expect(await page.evaluate(() => sessionStorage.getItem('tendo.mcpConnect'))).toBeNull();
  await page.getByRole('link', { name: en['nav.home'], exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/');
  ledger.assertClean([`GET ${consentPath} 404`]);
});
