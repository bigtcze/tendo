import { test as base, expect, type APIRequestContext, type APIResponse, type Browser, type BrowserContext, type Locator, type Page, type Response as PlaywrightResponse } from '@playwright/test';
import { pageLedger, type PageLedger } from './pageLedger';
import cs from '../src/i18n/locales/cs.json' with { type: 'json' };
import en from '../src/i18n/locales/en.json' with { type: 'json' };

export function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required; run scripts/e2e-smoke.sh`);
  return value;
}

export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * An installation household list row's link: its name, then the creation day from `sm` up. Matches the name at the start.
 */
export const householdRowName = (name: string) => new RegExp(`^${escapeRegExp(name)}(?: |$)`);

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
  .map((messages) => escapeRegExp(messages['household.menu.label'].replace('{{name}}', name))).join('|')})$`);

/** The top bar's one account control; Sign out lives in the menu it opens. */
export const accountMenuName = new RegExp(`^(?:${[en, cs].map((messages) => escapeRegExp(messages['header.menu'].replace('{{login}}', ''))).join('|')})`);
export const accountMenu = (page: Page) => page.getByRole('banner').getByRole('button', { name: accountMenuName });
/** Sign out inside the open account menu, in either language. */
export const accountSignOutName = new RegExp(`^(?:${[en, cs].map((messages) => escapeRegExp(messages['header.signOut'])).join('|')})$`);

/** Signs out through the header's account menu, as a user does. */
export async function signOutFromMenu(page: Page) {
  await accountMenu(page).click();
  await page.getByRole('banner').getByRole('button', { name: accountSignOutName }).click();
}

/** Opens a live item's More actions menu and chooses the row with this name (en `itemDetail.*` or `subjects.*` label). */
export async function chooseDetailAction(page: Page, name: string, trigger: string = en['itemDetail.moreActions']) {
  await page.getByRole('button', { name: trigger, exact: true }).click();
  await page.getByRole('group', { name: trigger, exact: true }).getByRole('button', { name, exact: true }).click();
}

/**
 * Opens a People row's actions menu and chooses one action (en `subjects.edit` or `subjects.archive`), as a reader does.
 * The trigger and its menu group are both named for the row, in the page's current language.
 */
export async function chooseRowAction(page: Page, rowName: string, action: 'subjects.edit' | 'subjects.archive', locale: Record<string, string> = en) {
  // `locale` is the catalogue of the page's language; English by default.
  const trigger = locale['subjects.actions.label'].replace('{{name}}', rowName);
  await page.getByRole('main').getByRole('button', { name: trigger, exact: true }).click();
  await page.getByRole('group', { name: trigger, exact: true }).getByRole('button', { name: locale[action], exact: true }).click();
}

/**
 * Chooses one action from an account row's menu on the Members or Admin list: opens "Actions for {login}", then clicks
 * the action's own label (`actionName`, already localized, e.g. `en['admin.reset.action']`).
 */
export async function chooseAccountRowAction(page: Page, login: string, actionName: string, locale: Record<string, string> = en) {
  const menu = await openRowMenu(page, login, locale);
  await menu.getByRole('button', { name: actionName, exact: true }).click();
}

/** Opens an account row's "Actions for {login}" menu and returns its panel, so its items can be checked before choosing. */
export async function openRowMenu(page: Page, login: string, locale: Record<string, string> = en) {
  const trigger = locale['members.actions.label'].replace('{{login}}', login);
  await page.getByRole('main').getByRole('button', { name: trigger, exact: true }).click();
  return page.getByRole('group', { name: trigger, exact: true });
}

/**
 * Proves two page boxes never share a pixel: the floating notice must clear the bar it hovers over, and a
 * focused row control must stay clear of the notice. Both boxes come from the live layout, not from classes.
 */
export async function expectNoOverlap(first: Locator, second: Locator, label: string) {
  const one = await first.boundingBox();
  const two = await second.boundingBox();
  expect(one, `${label}: first box`).not.toBeNull();
  expect(two, `${label}: second box`).not.toBeNull();
  const across = Math.min(one!.x + one!.width, two!.x + two!.width) - Math.max(one!.x, two!.x);
  const down = Math.min(one!.y + one!.height, two!.y + two!.height) - Math.max(one!.y, two!.y);
  expect(across > 0 && down > 0, `${label}: boxes overlap by ${across} x ${down} px`).toBe(false);
}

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

/** The failed response a sign-in the throttle refuses adds to a page's ledger. */
export const throttledSignIn = 'POST /api/v1/session 429';

/**
 * Signs in through the visible sign-in form, as a user does, and waits out the shared sign-in throttle the way
 * signInSession does. The throttle admits ten attempts per client IP and minute across every spec of a run and does
 * not count a refusal, so a refused attempt spends nothing: it must show the form's throttle alert and is tried again.
 * The admitted attempt must answer exactly `expected`. Returns one `throttledSignIn` entry per refusal, so the caller
 * can add them to its page's exact failed-response ledger; a caller that waits out a refusal needs a test budget
 * beyond the throttle's one-minute window.
 */
export async function formSignIn(page: Page, login: string, password: string, expected: 201 | 401 = 201): Promise<string[]> {
  const refusals: string[] = [];
  let status = 0;
  await expect.poll(async () => {
    const [answer] = await Promise.all([
      page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/session'),
      signIn(page, login, password),
    ]);
    status = answer.status();
    if (status === 429) {
      await expect(page.getByRole('alert').filter({ hasText: en['login.error.rateLimited'] })).toBeVisible();
      refusals.push(throttledSignIn);
    }
    return status;
  }, { message: `${login} form sign-in waits only for the sign-in throttle`, intervals: [2_000], timeout: 75_000 }).not.toBe(429);
  expect(status, `${login} form sign-in answer`).toBe(expected);
  return refusals;
}

/** The new-account invitation acceptance endpoint, and the failed response its throttle's refusal adds to a page's ledger. */
export const newAccountAcceptPath = '/api/v1/auth/invitations/accept';
const throttledAcceptance = `POST ${newAccountAcceptPath} 429`;

const isPostTo = (path: string) => (response: PlaywrightResponse) => response.request().method() === 'POST' && new URL(response.url()).pathname === path;

/**
 * Submits the filled /invite new-account form and waits out the shared new-account acceptance throttle. The server
 * admits five acceptances per client IP and minute across every spec of an invocation, counts every admitted attempt
 * (a refused token too) and does not count a throttle refusal, so a refused attempt spends nothing: it must show the
 * form's rate-limit notice, keeps the form filled, and is submitted again. Returns the admitted answer, whatever its
 * status, and one `throttledAcceptance` entry per refusal for the caller's exact failed-response ledger; a caller whose
 * page ledger judges console errors must also allow `newAccountAcceptPath` 429.
 */
export async function submitNewAccountInvite(page: Page, login: string): Promise<{ answer: PlaywrightResponse; refusals: string[] }> {
  const refusals: string[] = [];
  let answer: PlaywrightResponse | undefined;
  await expect.poll(async () => {
    [answer] = await Promise.all([
      page.waitForResponse(isPostTo(newAccountAcceptPath)),
      page.getByRole('button', { name: en['invite.create'] }).click(),
    ]);
    if (answer.status() === 429) {
      await expect(page.getByRole('status').filter({ hasText: en['invite.error.rateLimited'] })).toBeVisible();
      refusals.push(throttledAcceptance);
    }
    return answer.status();
  }, { message: `${login} invitation acceptance waits only for the acceptance throttle`, intervals: [2_000], timeout: 75_000 }).not.toBe(429);
  if (!answer) throw new Error(`${login} invitation acceptance produced no answer`);
  return { answer, refusals };
}

/**
 * Submits the filled /invite new-account form. Once the invitation is accepted the app signs the new account in itself,
 * and that sign-in draws on the same shared throttle as every other: when it is refused, the app shows the sign-in
 * screen with its account-ready notice, and the new account then signs in through the form, waiting the throttle out.
 * The acceptance waits out its own throttle (submitNewAccountInvite) and must then answer 201, and the app's own
 * sign-in 201 or 429; either way the account ends up signed in. Returns one `throttledAcceptance` or `throttledSignIn`
 * entry per refusal for the caller's exact failed-response ledger.
 */
export async function createInvitedAccount(page: Page, login: string, password: string): Promise<string[]> {
  // The app posts its sign-in only after an admitted acceptance, so the first sign-in response is that one.
  const appSignInResponse = page.waitForResponse(isPostTo('/api/v1/session'));
  appSignInResponse.catch(() => undefined);
  const { answer: accepted, refusals } = await submitNewAccountInvite(page, login);
  expect(accepted.status(), `${login} invitation acceptance`).toBe(201);
  const appSignIn = await appSignInResponse;
  if (appSignIn.status() !== 429) {
    expect(appSignIn.status(), `${login} sign-in after acceptance`).toBe(201);
    return refusals;
  }
  await expect(page.getByRole('heading', { level: 1, name: en['login.title'] })).toBeVisible();
  await expect(page.getByText(en['invite.error.accountReady'], { exact: true })).toBeVisible();
  return [...refusals, throttledSignIn, ...await formSignIn(page, login, password)];
}

/**
 * Creates an account through the public new-account acceptance, as the /invite screen does, from a request client.
 * It waits out the shared acceptance throttle the way submitNewAccountInvite does (a refusal is not counted), and the
 * admitted attempt must create the account (201). Returns the created account.
 */
export async function acceptInvitationAsNewAccount(request: APIRequestContext, baseURL: string, token: string, login: string, password: string) {
  let accepted: APIResponse | undefined;
  await expect.poll(async () => {
    accepted = await request.post(newAccountAcceptPath, { headers: { Origin: baseURL }, data: { token, login, password } });
    return accepted.status();
  }, { message: `${login} invitation acceptance waits only for the acceptance throttle`, intervals: [2_000], timeout: 75_000 }).not.toBe(429);
  if (!accepted) throw new Error(`${login} invitation acceptance produced no answer`);
  expect(accepted.status(), `${login} is created by accepting the invitation`).toBe(201);
  return await accepted.json() as { userId: string; login: string; householdId: string; role: string };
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

/** A Home status group: the section that owns the level-2 heading starting with `name`. */
export function group(page: Page, name: string) {
  const matches = page.getByRole('heading', { level: 2, name: new RegExp(`^${escapeRegExp(name)}(\\s|$)`) });
  return matches.first().locator('xpath=ancestor::section[1]');
}

export type NewItem = { title: string; subject: string; attentionOn?: string; historicalCompletedOn?: string; repeat?: { value: string; unit: string; fluid: boolean } };

/** Adds an item through Home's real add form, as a user does; `subject` is the chooser's visible label. */
export async function addItem(page: Page, options: NewItem) {
  await page.getByRole('button', { name: en['items.add'], exact: true }).click();
  const form = page.getByRole('form', { name: en['items.add.formLabel'] });
  await expect(form.getByLabel(en['items.title'])).toBeFocused();
  const repeat = form.getByRole('switch', { name: en['items.repeat'], exact: true });
  await expect(repeat).not.toBeChecked();
  await expect(form.getByRole('switch', { name: /Count the next/ })).toHaveCount(0);
  await form.getByLabel(en['items.title']).fill(options.title);
  await form.getByLabel(en['items.subject'], { exact: true }).selectOption({ label: options.subject });
  if (options.attentionOn) await form.getByLabel(en['items.attentionDate']).fill(options.attentionOn);
  if (options.repeat) {
    await repeat.check();
    const fluid = form.getByRole('switch', { name: /Count the next/ });
    await expect(fluid).not.toBeChecked();
    await form.getByRole('spinbutton').fill(options.repeat.value);
    await form.getByRole('combobox', { name: en['items.intervalUnit'] }).selectOption(options.repeat.unit);
    if (options.repeat.fluid) await fluid.check();
    if (options.historicalCompletedOn) {
      await form.getByRole('button', { name: en['items.historical.show'] }).click();
      await form.getByLabel(en['items.historical.label']).fill(options.historicalCompletedOn);
    }
  }
  await form.getByRole('button', { name: en['items.add.submit'] }).click();
  await expect(page.getByRole('form', { name: en['items.add.formLabel'] })).toHaveCount(0);
}

export type SessionState = Awaited<ReturnType<BrowserContext['storageState']>>;

/**
 * Signs a runner-seeded owner in once and returns the session cookie, so every test of a self-contained spec can
 * open its own fresh browser context (and page) without spending another sign-in against the shared throttle.
 */
export async function ownerSessionState(browser: Browser, baseURL: string, login: string, password: string): Promise<SessionState> {
  const context = await browser.newContext({ baseURL });
  try {
    await signInSession(context.request, baseURL, login, password);
    return await context.storageState();
  } finally {
    await context.close();
  }
}

/**
 * The `test` of a self-contained spec that owns one runner-seeded household (scripts/e2e_db_fixtures.py). The owner
 * signs in once per worker; every test then gets a fresh context and page carrying that session, so no test inherits
 * another's page, route, viewport, locale or notice. Each page is judged by its own exact ledger: a passing test fails
 * unless its page logged no console or page error and no response of 400 or more, so it fits only specs that expect
 * no failed response; a spec that provokes one keeps its own ledger. Call it at the top level of the spec file: it sets
 * that file's locale and time zone.
 */
export function ownedHouseholdTest(baseURL: string, login: string, password: string) {
  const ownedTest = base.extend<{ ownerLedger: PageLedger }, { ownerState: SessionState }>({
    // The sign-in poll waits up to 75 s for the throttle, so the worker fixture gets its own longer budget.
    ownerState: [async ({ browser }, provide) => { await provide(await ownerSessionState(browser, baseURL, login, password)); }, { scope: 'worker', timeout: 90_000 }],
    storageState: async ({ ownerState }, provide) => { await provide(ownerState); },
    context: async ({ context }, provide) => {
      await applyReadDelay(context);
      await provide(context);
    },
    ownerLedger: [async ({ page }, provide, testInfo) => {
      await trackInFlightApiFetches(page);
      const ledger = pageLedger(page, testInfo.title);
      await provide(ledger);
      if (testInfo.status === 'passed') ledger.assertClean([]);
    }, { auto: true }],
  });
  ownedTest.use({ locale: 'en-US', timezoneId: 'America/New_York' });
  return ownedTest;
}
