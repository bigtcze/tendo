import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { cs } from '../src/i18n/cs';
import { en } from '../src/i18n/en';

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required; run scripts/e2e-smoke.sh`);
  return value;
}

export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The People list row whose text contains `name`. */
export function row(page: Page, name: string) {
  return page.getByRole('listitem').filter({ hasText: name });
}

// Counts the current document's in-flight API fetches. The counter lives in the page, so a full navigation,
// which abandons the previous document's fetches without a Playwright requestfinished/requestfailed event,
// starts again from zero. The app resolves globalThis.fetch at call time (src/lib/api.ts).
const trackedPages = new WeakSet<Page>();

export async function trackInFlightApiFetches(page: Page) {
  if (trackedPages.has(page)) return;
  trackedPages.add(page);
  await page.addInitScript(() => {
    const state = window as unknown as { __tendoInFlightApi: number };
    state.__tendoInFlightApi = 0;
    const originalFetch = window.fetch.bind(window);
    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const input = args[0];
      const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
      if (!url.pathname.startsWith('/api/')) return originalFetch(...args);
      state.__tendoInFlightApi += 1;
      let response: Response;
      try {
        response = await originalFetch(...args);
      } catch (error) {
        state.__tendoInFlightApi -= 1;
        throw error;
      }
      // fetch resolves at response headers; stay in flight until a clone's body has fully arrived so the
      // caller's body read (and any request it chains) is not mistaken for idleness. The caller's body is untouched.
      void response.clone().arrayBuffer().catch(() => undefined).finally(() => { state.__tendoInFlightApi -= 1; });
      return response;
    };
  });
}

export async function waitForSettledHouseholdRequests(page: Page) {
  // Waits until the app has no API fetch in flight for three consecutive polls; networkidle misses later SPA reads.
  if (!trackedPages.has(page)) throw new Error('trackInFlightApiFetches(page) must run before waiting for API reads');
  let consecutiveIdlePolls = 0;
  await expect.poll(async () => {
    const inFlight = await page.evaluate(() => (window as unknown as { __tendoInFlightApi?: number }).__tendoInFlightApi);
    if (inFlight === undefined) throw new Error('in-flight API counter missing: trackInFlightApiFetches(page) must run before the first navigation');
    consecutiveIdlePolls = inFlight === 0 ? consecutiveIdlePolls + 1 : 0;
    return consecutiveIdlePolls;
  }).toBe(3);
}

// Home's loading statuses in both locales: the item list, the add-form catalogue and the deferred subject labels.
const homeLoadingTexts = [...new Set([en, cs].flatMap((messages) => [messages['items.loading'], messages['items.subjects.loading'], messages['items.subjectLabels.loading']]))];
const homeLoadingStatus = new RegExp(`^(?:${homeLoadingTexts.map(escapeRegExp).join('|')})$`);

// The Home screen is named by its own headline in either language; the household name lives in the top bar.
export const homeHeadings = new RegExp(`^(?:${[en, cs].map((messages) => escapeRegExp(messages['home.overview'])).join('|')})$`);
export const householdSelector = (name: string) => new RegExp(`^(?:${[en, cs]
  .map((messages) => escapeRegExp(messages['household.menu.label'].replace('{name}', name))).join('|')})$`);

export async function waitForSettledHome(page: Page, name: string) {
  await expect(page.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
  // The household name moved from the old headline into the top-bar selector; requiring it here keeps the same
  // "the household is loaded and correctly named" evidence the headline used to give.
  await expect(page.getByRole('banner').getByRole('button', { name: householdSelector(name) })).toBeVisible();
  // Only loading statuses mean unsettled; a completion notice from an earlier step is legitimate settled state.
  // Home chains reads (summary, then groups, then subject labels), so settle the network after the UI is ready
  // and confirm no later stage started loading meanwhile.
  const loading = page.getByRole('main').getByRole('status').filter({ hasText: homeLoadingStatus });
  await expect(loading).toHaveCount(0);
  await waitForSettledHouseholdRequests(page);
  await expect(loading).toHaveCount(0);
}

/** Signs in through the visible sign-in form, as a user does. */
export async function signIn(page: Page, login: string, password: string) {
  await page.getByLabel(en['login.login'], { exact: true }).fill(login);
  await page.getByLabel(en['login.password']).fill(password);
  await page.getByRole('button', { name: en['login.submit'], exact: true }).click();
}

/**
 * Signed-in language choice lives on Account; the signed-in shell has no footer switch. Navigates to Account,
 * selects the locale and verifies the document language, leaving the page on Account.
 */
export async function chooseLocale(page: Page, locale: 'en' | 'cs') {
  const label = locale === 'cs' ? 'Čeština' : 'English';
  await page.goto('/account');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: label, exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', locale);
  await expect(page.getByRole('heading', { level: 1, name: locale === 'cs' ? cs['account.title'] : en['account.title'] })).toBeVisible();
}

/**
 * Opens a session through the request client of one browser context, so its cookie belongs to that browser.
 * The sign-in throttle answers 429 for refused attempts and does not count them, so waiting one out spends
 * nothing; the attempt that is admitted must be a real sign-in (201). Throttle-free specs call this as well.
 */
export async function signInSession(request: APIRequestContext, baseURL: string, login: string, password: string) {
  let status = 0;
  await expect.poll(async () => {
    status = (await request.post('/api/v1/session', { headers: { Origin: baseURL }, data: { login, password } })).status();
    return status;
  }, { message: `${login} waits only for the sign-in throttle`, intervals: [2_000], timeout: 75_000 }).not.toBe(429);
  expect(status, `${login} signs in`).toBe(201);
}

/** The read-delay stress mode (TENDO_E2E_READ_DELAY_MS) slows every household GET; the value must be a positive integer. */
export async function applyReadDelay(context: import('@playwright/test').BrowserContext) {
  const delayValue = process.env.TENDO_E2E_READ_DELAY_MS;
  if (delayValue === undefined) return;
  if (!/^[1-9]\d*$/.test(delayValue)) throw new Error('TENDO_E2E_READ_DELAY_MS must be a positive integer');
  const delayMs = Number(delayValue);
  if (!Number.isSafeInteger(delayMs)) throw new Error('TENDO_E2E_READ_DELAY_MS must be a positive integer');
  await context.route('**/api/v1/households/**', async (route) => {
    if (route.request().method() === 'GET') await new Promise((resolve) => setTimeout(resolve, delayMs));
    await route.continue();
  });
}
