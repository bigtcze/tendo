import { expect, test, type ConsoleMessage, type Frame, type Page, type Request, type Response } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { applyReadDelay, formSignIn, homeHeadings, required, signInSession, signOutFromMenu, trackInFlightApiFetches, waitForSettledHome, waitForSettledHouseholdRequests } from './appPage';

const baseURL = required('E2E_BASE_URL');
const ownerPassword = required('E2E_OWNER_PASSWORD');
const ownerLogin = 'owner_e2e';
const householdName = 'Veselí';

/** One step's ledger over the pages it uses: console and page errors, and the set of failed responses they produced. */
type StepLedger = {
  attach(page: Page): void;
  /** Excuses the console line of one expected `path status` failure; the response set still has to name it. */
  allowConsole(path: string, status: number): void;
  /** Fails unless no unexpected console or page error was logged and the failed responses are exactly `expected`. */
  assertClean(label: string, expected: string[]): void;
  detach(): void;
};

/**
 * Judges the pages of one step, so a failure in one step can neither hide nor excuse another's. Failed responses form a
 * set: a refusal proved more than once (the signed-out boot probe, a sign-in throttle refusal) is one expected entry.
 * Every status of `/api/v1/session` is excused on the console because the response set judges it exactly; any other
 * expected console failure is excused only for the exact `path status` the step announced. `page.request` calls are not
 * reported to either list.
 */
function stepLedger(): StepLedger {
  const problems: string[] = [];
  const failedResponses = new Set<string>();
  const expectedFailedStatuses = new Set<string>();
  const detachers: Array<() => void> = [];
  return {
    attach(page) {
      const onConsole = (message: ConsoleMessage) => {
        if (message.type() !== 'error') return;
        const path = new URL(message.location().url || 'about:blank').pathname;
        if (path === '/api/v1/session') return;
        const expectedStatus = message.text().match(/status of (\d{3})/)?.[1];
        if (expectedStatus && expectedFailedStatuses.has(`${path} ${expectedStatus}`)) return;
        problems.push(`console: ${message.text()}`);
      };
      const onPageError = (error: Error) => problems.push(`pageerror: ${error.message}`);
      const onResponse = (response: Response) => {
        if (response.status() >= 400) failedResponses.add(`${response.request().method()} ${new URL(response.url()).pathname} ${response.status()}`);
      };
      page.on('console', onConsole);
      page.on('pageerror', onPageError);
      page.on('response', onResponse);
      detachers.push(() => {
        page.off('console', onConsole);
        page.off('pageerror', onPageError);
        page.off('response', onResponse);
      });
    },
    allowConsole(path, status) { expectedFailedStatuses.add(`${path} ${status}`); },
    assertClean(label, expected) {
      expect(problems, `${label} console and page errors`).toEqual([]);
      expect([...failedResponses].sort(), `${label} failed responses`).toEqual([...new Set(expected)].sort());
    },
    detach() {
      for (const detach of detachers.splice(0)) detach();
    },
  };
}

/**
 * Puts the owner's local password back after n31 changed it. `changedPassword` is the one the server last accepted:
 * the restore runs only when that differs from `ownerPassword`, so a happy run that already restored sends nothing.
 * The caller's session may be gone (the change ends other sessions and rotates this one), so a refused restore signs
 * in with the changed password through a fresh context and restores from there.
 */
async function restoreOwnerPassword(
  page: Page,
  browser: import('@playwright/test').Browser,
  baseURL: string,
  login: string,
  changedPassword: string,
  ownerPassword: string,
) {
  const restore = await page.request.post('/api/v1/auth/password', {
    headers: { Origin: baseURL },
    data: { currentPassword: changedPassword, newPassword: ownerPassword },
  });
  if (restore.status() === 200) return;
  if (restore.status() !== 401 && restore.status() !== 403) {
    throw new Error(`restoring ${login}'s password answered ${restore.status()}`);
  }
  const fresh = await browser.newContext({ baseURL });
  try {
    await signInSession(fresh.request, baseURL, login, changedPassword);
    const again = await fresh.request.post('/api/v1/auth/password', {
      headers: { Origin: baseURL },
      data: { currentPassword: changedPassword, newPassword: ownerPassword },
    });
    if (again.status() !== 200) throw new Error(`restoring ${login}'s password from a fresh session answered ${again.status()}`);
  } finally {
    await fresh.close();
  }
}

test.describe.configure({ mode: 'serial' });

test.describe('Tendo production journey', () => {
  let page: Page;
  let householdId = '';

  test.beforeAll(async ({ browser }) => {
    // Onboarding (the `onboarding` project) has already created the owner and the household; this journey signs the
    // owner in through the context's request client, so its cookie belongs to this browser.
    const context = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'America/New_York' });
    await applyReadDelay(context);
    page = await context.newPage();
    await trackInFlightApiFetches(page);
    await signInSession(page.request, baseURL, ownerLogin, ownerPassword);
    const session = await page.request.get('/api/v1/session');
    expect(session.status()).toBe(200);
    householdId = ((await session.json()) as { defaultHouseholdId: string }).defaultHouseholdId;
    expect(householdId).toMatch(/^[0-9a-f-]{36}$/);
    const household = await page.request.get(`/api/v1/households/${householdId}`);
    expect(((await household.json()) as { name: string }).name).toBe(householdName);
  });

  test.afterAll(async () => {
    await page.context().close();
  });

  // Each step judges the journey page, and any other page it opens, with its own ledger at its own end, so one step's
  // failure neither hides nor excuses another's.
  let ledger: StepLedger;
  test.beforeEach(() => {
    ledger = stepLedger();
    ledger.attach(page);
  });
  test.afterEach(() => {
    ledger.detach();
  });

  test('n9. one-click provider sign-in replaces Account pairing; first logins choose an account', async ({ browser }) => {
    // The visitor's form sign-in may wait out the shared sign-in throttle's one-minute window.
    test.setTimeout(120_000);
    const provider = 'OIDC Smoke Provider';
    await page.goto('/');
    const oidcRequests: string[] = [];
    const recordOidcRequest = (request: Request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/api/v1/auth/oidc')) oidcRequests.push(path);
    };
    page.on('request', recordOidcRequest);
    try {
      await page.getByRole('link', { name: en['home.account'], exact: true }).click();
      await expect(page).toHaveURL(/\/account$/);
      await expect(page.getByRole('heading', { level: 1, name: en['account.title'] })).toBeVisible();
      await waitForSettledHouseholdRequests(page);

      // Account is settings only. This session signed in with the password, so the password section holds the
      // local change form; nothing pairs a provider and no frontend request reaches the retired pairing
      // endpoints. The legacy identity API is retained for other clients.
      const main = page.getByRole('main');
      await expect(main.locator('[data-account-identity]')).toContainText(ownerLogin);
      await expect(main.locator('[data-account-identity]')).toContainText(en['account.identity.password']);
      const passwordSection = main.locator('section[aria-labelledby="account-password-heading"]');
      await expect(passwordSection.getByRole('heading', { level: 3, name: en['account.password.title'] })).toBeVisible();
      // The change form stays collapsed until its disclosure opens, and then the current-password field takes focus.
      const disclosure = passwordSection.getByRole('button', { name: en['account.password.change'], exact: true });
      await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
      await disclosure.click();
      await expect(passwordSection.getByRole('form', { name: en['account.password.form.label'] })).toBeVisible();
      await expect(passwordSection.getByLabel(en['account.password.current'], { exact: true })).toBeFocused();
      // The whole input set of Account is the three password fields of that section, with email on the two reminder
      // switches and the address field and, with MCP on, the own AI apps switch and its two access checkboxes, so no
      // provider pairing form is mounted anywhere on the page.
      const ownAiApps = main.locator('section[aria-labelledby="account-ai-apps-heading"]');
      await expect(ownAiApps.locator('input[type="checkbox"]')).toHaveCount(3);
      const emailSection = main.getByRole('region', { name: en['email.title'], exact: true });
      await expect(emailSection.locator('input[type="checkbox"]')).toHaveCount(2);
      await expect(emailSection.locator('input[type="email"]')).toHaveCount(1);
      await expect(main.locator('input')).toHaveCount(9);
      await expect(main.locator('input[type="password"]')).toHaveCount(3);
      await expect(ownAiApps.locator('input:not([type="checkbox"])')).toHaveCount(0);
      for (const [id, label, name] of [
        ['account-password-current', en['account.password.current'], 'current-password'],
        ['account-password-new', en['account.password.new'], 'new-password'],
        ['account-password-confirm', en['account.password.confirm'], 'confirm-password'],
      ] as const) {
        const field = passwordSection.getByLabel(label, { exact: true });
        await expect(field).toHaveAttribute('id', id);
        await expect(field).toHaveAttribute('name', name);
      }
      await expect(main.getByRole('button', { name: /connect/i })).toHaveCount(0);
      await expect(main.getByRole('heading', { name: new RegExp(provider) })).toHaveCount(0);
      expect(oidcRequests, 'Account must not call the retired OIDC frontend API').toEqual([]);
      // legacy API retained for existing clients (deprecated)
      expect(await (await page.request.get('/api/v1/auth/oidc/identity')).json()).toEqual({ linked: false });
      await page.setViewportSize({ width: 360, height: 740 });
      try {
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      } finally { await page.setViewportSize({ width: 1280, height: 720 }); }
    } finally {
      page.off('request', recordOidcRequest);
    }

    await signOutFromMenu(page);
    await expect(page.getByRole('heading', { name: en['login.title'] })).toBeVisible();
    const oidcButton = page.getByRole('button', { name: en['login.oidc.submit'].replace('{{provider}}', provider) });

    const issuer = process.env.E2E_OIDC_ISSUER;
    if (!issuer) throw new Error('E2E_OIDC_ISSUER is required; run scripts/e2e-smoke.sh');
    const authorize = `${issuer}/authorize**`;

    // Cancelling at the provider returns to the login screen with a calm notice.
    await page.route(authorize, (route) => route.continue({ url: `${route.request().url()}&deny=1` }));
    await oidcButton.click();
    await expect(page.getByText(en['oidc.error.cancelled'])).toBeVisible();
    await page.unroute(authorize);

    // The legacy owner account has no stored email, so the first provider sign-in asks how to continue
    // instead of attaching the identity automatically.
    await page.route(authorize, (route) => route.continue({ url: `${route.request().url()}&sub=owner-subject` }));
    await oidcButton.click();
    await expect(page.getByRole('heading', { level: 1, name: en['oidc.continue.title'].replace('{{provider}}', provider) })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/login');
    await expect.poll(() => new URL(page.url()).hash).toBe('');
    await page.getByRole('button', { name: en['oidc.continue.link.action'], exact: true }).click();
    await page.getByLabel(en['oidc.continue.link.login'], { exact: true }).fill(ownerLogin);
    await page.getByLabel(en['oidc.continue.link.password'], { exact: true }).fill(ownerPassword);
    await page.getByRole('button', { name: en['oidc.continue.link.submit'], exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/');
    const signedIn = (await (await page.request.get('/api/v1/session')).json()) as { login: string; defaultHouseholdId: string };
    expect(signedIn.login).toBe(ownerLogin);
    expect(signedIn.defaultHouseholdId).toBe(householdId);
    expect((await page.context().cookies()).find((cookie) => cookie.name === 'tendo_session')?.value ?? '').not.toBe('');

    // A previously linked identity signs in with one click and no continuation.
    const continuationNavigations: string[] = [];
    const recordMainFrameNavigation = (frame: Frame) => {
      if (frame === page.mainFrame()) continuationNavigations.push(frame.url());
    };
    page.on('framenavigated', recordMainFrameNavigation);
    try {
      await signOutFromMenu(page);
      await expect(page.getByRole('heading', { name: en['login.title'] })).toBeVisible();
      await oidcButton.click();
      await expect(page.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
      expect(new URL(page.url()).pathname).toBe('/');
    } finally {
      page.off('framenavigated', recordMainFrameNavigation);
    }
    expect(
      continuationNavigations.some((url) => new URL(url).hash === '#oidc=continue'),
      'a linked identity never lands on the continuation',
    ).toBe(false);
    expect((await page.context().cookies()).find((cookie) => cookie.name === 'tendo_session')?.value ?? '').not.toBe('');
    await page.unroute(authorize);

    // First-login choice and the conflict row run on an isolated page with its own exact ledger, so the journey page's
    // step ledger stays untouched.
    const visitorContext = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'Europe/Prague' });
    const visitor = await visitorContext.newPage();
    const visitorIssues: string[] = [];
    const visitorFailures: string[] = [];
    const visitorThrottleRefusals: string[] = [];
    visitor.on('console', (message) => {
      if (message.type() !== 'error') return;
      const path = new URL(message.location().url || 'about:blank').pathname;
      // The signed-out boot probe is expected on every login landing.
      if (path === '/api/v1/session') return;
      visitorIssues.push(`console: ${message.text()}`);
    });
    visitor.on('pageerror', (error) => visitorIssues.push(`pageerror: ${error.message}`));
    visitor.on('response', (response) => {
      if (response.status() < 400) return;
      const failure = `${response.request().method()} ${new URL(response.url()).pathname} ${response.status()}`;
      if (failure !== 'GET /api/v1/session 401') visitorFailures.push(failure);
    });
    const authorizeFor = async (subject: string) => {
      await visitor.unroute(authorize).catch(() => undefined);
      await visitor.route(authorize, (route) => route.continue({ url: `${route.request().url()}&sub=${subject}` }));
    };
    const providerButton = visitor.getByRole('button', { name: en['login.oidc.submit'].replace('{{provider}}', provider), exact: true });
    try {
      await visitor.goto('/login');
      await expect(visitor.getByRole('heading', { level: 1, name: en['login.title'] })).toBeVisible();

      // An unverified provider email never auto-attaches to the account that already uses that address.
      await authorizeFor('unknown-subject');
      await providerButton.click();
      await expect(visitor.getByRole('heading', { level: 1, name: en['oidc.continue.title'].replace('{{provider}}', provider) })).toBeVisible();
      expect(new URL(visitor.url()).pathname).toBe('/login');
      await expect.poll(() => new URL(visitor.url()).hash).toBe('');
      await visitor.getByRole('button', { name: en['oidc.continue.create.action'], exact: true }).click();
      await expect(visitor.getByRole('heading', { level: 1, name: en['home.noHousehold.title'] })).toBeVisible();
      await expect(visitor.getByRole('button', { name: en['home.noHousehold.discard.action'] })).toBeVisible();
      const visitorNav = visitor.getByRole('navigation', { name: en['nav.label'] });
      await expect(visitorNav.getByRole('link')).toHaveCount(2);
      await visitor.setViewportSize({ width: 360, height: 740 });
      expect(await visitor.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '360px join-screen overflow').toBeLessThanOrEqual(0);
      await visitor.setViewportSize({ width: 1280, height: 720 });
      const visitorSession = await visitor.request.get('/api/v1/session');
      expect(visitorSession.status()).toBe(200);
      const visitorBody = await visitorSession.json() as { defaultHouseholdId?: string; login: string };
      expect(visitorBody.defaultHouseholdId).toBeUndefined();
      expect(visitorBody.login).toMatch(/^member-/);
      await signOutFromMenu(visitor);
      await expect(visitor.getByRole('heading', { level: 1, name: en['login.title'] })).toBeVisible();

      // A verified address that belongs to an account with a different subject is refused at the callback:
      // no continuation, no account, and a calm explanation on the ordinary password form.
      await authorizeFor('second-unknown-subject');
      await providerButton.click();
      await expect(visitor.getByText(en['oidc.error.identity_conflict'], { exact: true })).toBeVisible();
      expect(new URL(visitor.url()).pathname).toBe('/login');
      await expect.poll(() => new URL(visitor.url()).hash).toBe('');
      const passwordForm = visitor.getByRole('form', { name: en['login.heading'] });
      await expect(passwordForm).toBeVisible();
      expect((await visitor.request.get('/api/v1/session')).status(), 'the conflicted callback created no account or session').toBe(401);

      // The password path still works when the provider cannot finish this sign-in.
      await expect(passwordForm.getByRole('button', { name: en['login.submit'], exact: true })).toBeVisible();
      visitorThrottleRefusals.push(...await formSignIn(visitor, ownerLogin, ownerPassword));
      await expect(visitor.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
      const fallback = await visitor.request.get('/api/v1/session');
      expect(fallback.status()).toBe(200);
      expect(((await fallback.json()) as { login: string }).login).toBe(ownerLogin);

      expect(visitorFailures).toEqual(visitorThrottleRefusals);
      expect(visitorIssues).toEqual([]);
    } finally {
      await visitorContext.close();
    }
    // The provider cancel and first-login callbacks reload `/login` signed out; that boot probe is the journey page's only
    // refusal in this step.
    ledger.assertClean('n9', ['GET /api/v1/session 401']);
  });

  test('n31. Account changes the local password, ends other sessions, and refuses an OIDC session', async ({ browser }) => {
    // Up to three form sign-ins may each wait out the sign-in throttle's one-minute window.
    test.setTimeout(180_000);
    const provider = 'OIDC Smoke Provider';
    const changedPassword = `${ownerPassword}-changed`;
    const membersPath = `/api/v1/households/${householdId}/members`;
    const householdPath = `/api/v1/households/${householdId}`;
    const issuer = process.env.E2E_OIDC_ISSUER;
    if (!issuer) throw new Error('E2E_OIDC_ISSUER is required; run scripts/e2e-smoke.sh');
    const authorize = `${issuer}/authorize**`;
    const accountPasswordSection = (target: Page) => target.getByRole('main')
      .locator('section[aria-labelledby="account-password-heading"]');
    const sessionCookie = async (target: Page) => (await target.context().cookies())
      .find((cookie) => cookie.name === 'tendo_session' || cookie.name === '__Host-tendo_session')?.value ?? '';
    // Form sign-ins wait out the shared sign-in throttle (formSignIn); each refusal they waited out joins this step's
    // exact set of failed responses.
    const signInThrottleRefusals: string[] = [];
    let changeRequests = 0;
    // The password the server last accepted, from real 200 responses only. A refused or failed change leaves it alone,
    // so the restore in `finally` runs only when a change was really accepted and not put back.
    let acceptedPassword = ownerPassword;
    const recordChangeRequest = (request: Request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/auth/password') changeRequests += 1;
    };
    const recordChangeResponse = (response: Response) => {
      if (response.request().method() !== 'POST' || new URL(response.url()).pathname !== '/api/v1/auth/password') return;
      if (response.status() !== 200) return;
      acceptedPassword = (response.request().postDataJSON() as { newPassword: string }).newPassword;
    };

    // The local sign-in throttle admits ten attempts per client IP and minute, and a 429 refusal is not counted. This
    // step makes three local form sign-ins: the owner signs in to make the change, then the other browser tries the old
    // password (refused) and the new one (accepted). The self-contained specs of this project sign in from the same IP
    // within the same minute, so the budget is not assumed: like signInSession, each form sign-in waits while the
    // throttle answers 429 (the form shows the throttle alert), and the admitted attempt must give the expected answer.
    // A refusal adds `POST /api/v1/session 429` to this step's exact set of failed responses (the ledger passes every
    // /api/v1/session status on the console and judges it in the response set). Every other session here is one this
    // journey already holds or a provider sign-in, which the throttle does not count (provider sign-ins spend the
    // separate OIDC start limiter instead, ten per client IP and minute).
    const ownerFormSignIn = async (target: Page, password: string, expected: 201 | 401) => {
      signInThrottleRefusals.push(...await formSignIn(target, ownerLogin, password, expected));
    };

    // n9 left this browser signed in through the provider, and the owner account holds a linked identity as well as
    // a local password, so the refusal below needs no new session and no sign-in attempt.
    await page.goto('/');
    await waitForSettledHome(page, householdName);
    expect(await (await page.request.get('/api/v1/session')).json(), 'n9 left a provider session')
      .toMatchObject({ login: ownerLogin, signInMethod: 'oidc' });

    await page.goto('/account');
    await expect(page.getByRole('heading', { level: 1, name: en['account.title'] })).toBeVisible();
    await expect(page.getByRole('main').locator('[data-account-identity]')).toContainText(ownerLogin);
    const providerSection = accountPasswordSection(page);
    await expect(providerSection.getByRole('heading', { level: 3, name: en['account.password.title'] })).toBeVisible();
    // Account states why instead of showing a form nobody could submit successfully.
    await expect(providerSection).toContainText(en['account.password.provider']);
    await expect(providerSection.locator('input')).toHaveCount(0);
    await expect(providerSection.getByRole('form')).toHaveCount(0);
    await expect(providerSection.getByRole('button')).toHaveCount(0);

    // The refusal is the server's, not a hidden form: the same cookie with the canonical Origin is refused before
    // the body is read. Nothing is replaced, which the change below proves by still asking for the old password.
    const refused = await page.request.post('/api/v1/auth/password', {
      headers: { Origin: baseURL },
      data: { currentPassword: ownerPassword, newPassword: changedPassword },
    });
    expect(refused.status(), 'an OIDC session may not change the local password').toBe(403);
    expect(await refused.json()).toMatchObject({ status: 403, code: 'local_session_required' });

    // A second browser holds its own session for the same account: one provider click, no sign-in attempt. The
    // change below must end it.
    const otherContext = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'Europe/Prague' });
    let primaryFailure: unknown;
    const otherPage = await otherContext.newPage();
    await trackInFlightApiFetches(otherPage);
    ledger.attach(otherPage);
    try {
      await otherPage.goto('/login');
      await expect(otherPage.getByRole('heading', { level: 1, name: en['login.title'] })).toBeVisible();
      await otherPage.route(authorize, (route) => route.continue({ url: `${route.request().url()}&sub=owner-subject` }));
      await otherPage.getByRole('button', { name: en['login.oidc.submit'].replace('{{provider}}', provider), exact: true }).click();
      await waitForSettledHome(otherPage, householdName);
      expect(await (await otherPage.request.get('/api/v1/session')).json(), 'the second browser signed in through the provider')
        .toMatchObject({ login: ownerLogin, signInMethod: 'oidc' });

      // The change itself needs the local session, so this browser replaces n9's provider session with the password
      // it is about to replace.
      await signOutFromMenu(page);
      await expect(page.getByRole('heading', { level: 1, name: en['login.title'] })).toBeVisible();
      await ownerFormSignIn(page, ownerPassword, 201);
      await waitForSettledHome(page, householdName);
      await page.goto('/account');
      await expect(page.getByRole('heading', { level: 1, name: en['account.title'] })).toBeVisible();
      const section = accountPasswordSection(page);
      await section.getByRole('button', { name: en['account.password.change'], exact: true }).click();
      const form = section.getByRole('form', { name: en['account.password.form.label'] });
      await expect(form).toBeVisible();
      await expect(section).toContainText(en['account.password.body']);
      const currentField = form.getByLabel(en['account.password.current'], { exact: true });
      const newField = form.getByLabel(en['account.password.new'], { exact: true });
      const confirmField = form.getByLabel(en['account.password.confirm'], { exact: true });
      const submitChange = form.getByRole('button', { name: en['account.password.submit'], exact: true });
      const changePassword = async (current: string, next: string, confirmation: string) => {
        // The change form collapses after each accepted change, so it is opened again before every attempt.
        if (await form.count() === 0) await section.getByRole('button', { name: en['account.password.change'], exact: true }).click();
        await currentField.fill(current);
        await newField.fill(next);
        await confirmField.fill(confirmation);
        await submitChange.click();
      };
      // The console excuse is keyed `<path> <status>`; the step's response set asserts the method-qualified record.
      ledger.allowConsole('/api/v1/auth/password', 422);
      page.on('request', recordChangeRequest);
      page.on('response', recordChangeResponse);
      try {
        // A wrong current password is a field answer: the session stays and nothing is written.
        await changePassword(`${ownerPassword}-wrong`, changedPassword, changedPassword);
        await expect(currentField).toHaveAttribute('aria-invalid', 'true');
        await expect(currentField).toHaveAttribute('aria-describedby', 'account-password-current-error');
        await expect(page.locator('#account-password-current-error')).toHaveText(en['account.password.error.current']);
        expect(changeRequests, 'the wrong current password was sent').toBe(1);
        expect((await page.request.get('/api/v1/session')).status(), 'a wrong current password keeps the session').toBe(200);

        // A confirmation mismatch never reaches the server.
        await changePassword(ownerPassword, changedPassword, `${changedPassword}-different`);
        await expect(confirmField).toHaveAttribute('aria-invalid', 'true');
        await expect(page.locator('#account-password-confirm-error')).toHaveText(en['account.password.error.mismatch']);
        expect(changeRequests, 'the mismatch is refused before the request').toBe(1);

        // The accepted change reports success, clears the entries and rotates this browser's only session.
        const cookieBefore = await sessionCookie(page);
        await changePassword(ownerPassword, changedPassword, changedPassword);
        await expect(page.getByRole('status').filter({ hasText: en['account.password.success'] })).toBeVisible();
        // A successful change collapses the form, so its fields leave the page with the typed passwords.
        await expect(form).toHaveCount(0);
        await expect(section.getByRole('button', { name: en['account.password.change'], exact: true })).toHaveAttribute('aria-expanded', 'false');
        const rotated = await page.request.get('/api/v1/session');
        expect(rotated.status()).toBe(200);
        expect(await rotated.json()).toMatchObject({ login: ownerLogin, signInMethod: 'password' });
        expect(await sessionCookie(page), 'the caller keeps one fresh session').not.toBe(cookieBefore);

        // Every other session of the account is gone: the second browser's next household read answers 401 and the
        // client returns to sign-in with the calm notice.
        // The ended session's Members read answers 401, and so does the shell's on-open household re-read (the same
        // refusal the shell turns into the sign-in screen with the calm notice). Both are the expected end of the session.
        ledger.allowConsole(membersPath, 401);
        ledger.allowConsole(householdPath, 401);
        await otherPage.getByRole('navigation', { name: en['nav.label'] }).getByRole('link', { name: en['members.title'], exact: true }).click();
        await expect(otherPage.getByRole('heading', { level: 1, name: en['login.title'] })).toBeVisible();
        await expect(otherPage.getByRole('status').filter({ hasText: en['login.sessionEnded'] })).toBeVisible();
        expect((await otherPage.request.get('/api/v1/session')).status(), 'the other session was deleted').toBe(401);

        // The old password is gone and the new one works from that second browser.
        await ownerFormSignIn(otherPage, ownerPassword, 401);
        await expect(otherPage.getByRole('alert').filter({ hasText: en['login.error.invalid'] })).toBeVisible();
        await ownerFormSignIn(otherPage, changedPassword, 201);
        await waitForSettledHome(otherPage, householdName);

        // Changing back restores the password every later step signs in with, and ends the session that just proved
        // the new one workable.
        const cookieBeforeRestore = await sessionCookie(page);
        await changePassword(changedPassword, ownerPassword, ownerPassword);
        await expect(page.getByRole('status').filter({ hasText: en['account.password.success'] })).toBeVisible();
        expect(await sessionCookie(page), 'the second accepted change rotates the cookie again').not.toBe(cookieBeforeRestore);
        expect((await otherPage.request.get('/api/v1/session')).status(), 'the second change ended the other session too').toBe(401);
        expect((await page.request.get('/api/v1/session')).status(), 'the caller keeps its rotated session').toBe(200);
        expect(changeRequests, 'two accepted changes and one refused current password').toBe(3);
      } catch (error) {
        primaryFailure = error;
      } finally {
        page.off('request', recordChangeRequest);
        page.off('response', recordChangeResponse);
      }
    } catch (error) {
      primaryFailure ??= error;
    }
    // The restore runs on success and on failure, and only when the server accepted a change that is not yet undone
    // (acceptedPassword differs from ownerPassword). It keeps owner_e2e on its known password for any sign-in outside
    // this serial chain: the later #618 slices move n31 and other owner specs into their own files, and those sign in
    // as the owner with ownerPassword. The primary failure is kept first; a restore failure surfaces only when the
    // step otherwise passed.
    let cleanupFailure: unknown;
    try {
      if (acceptedPassword !== ownerPassword) {
        await restoreOwnerPassword(page, browser, baseURL, ownerLogin, acceptedPassword, ownerPassword);
      }
    } catch (error) {
      cleanupFailure = error;
    } finally {
      await otherContext.close();
    }
    if (primaryFailure) throw primaryFailure;
    if (cleanupFailure) throw cleanupFailure;
    // The second browser's fresh `/login` load probes the session signed out, the old password is refused once, the wrong
    // current password is a field answer, and the ended session's next household read answers 401.
    ledger.assertClean('n31', [
      'GET /api/v1/session 401',
      'POST /api/v1/session 401',
      `GET ${membersPath} 401`,
      `GET ${householdPath} 401`,
      'POST /api/v1/auth/password 422',
      ...signInThrottleRefusals,
    ]);
  });
});
