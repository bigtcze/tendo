import { expect, request, test, type ConsoleMessage, type Frame, type Page, type Request } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { en } from '../src/i18n/en';
import { expectNoAxeViolations } from './a11y';
import { applyReadDelay, formSignIn, homeHeadings, required, signInSession, signOutFromMenu, trackInFlightApiFetches, waitForSettledHome, waitForSettledHouseholdRequests } from './appPage';

const baseURL = required('E2E_BASE_URL');
const ownerPassword = required('E2E_OWNER_PASSWORD');
const ownerLogin = 'owner_e2e';
const householdName = 'Veselí';

const problems: string[] = [];
const failedResponses = new Set<string>();
// Browser-initiated expected failures: anonymous session/setup/login attempts
// and the foreign detail deep-link lookup. page.request calls are not reported.
const allowedFailedResponses = ['GET /api/v1/session 401', 'POST /api/v1/session 401'];
const expectedFailedPaths = new Set(['/api/v1/session']);
// Expected console failures that must not be widened to every status of a path: `path status`, e.g.
// `/api/v1/households/x/accounts 403`. A path in `expectedFailedPaths` would excuse any status on it.
const expectedFailedStatuses = new Set<string>();

function watch(page: Page) {
  page.on('console', (message: ConsoleMessage) => {
    if (message.type() !== 'error') return;
    const path = new URL(message.location().url || 'about:blank').pathname;
    // The response check below asserts the exact expected HTTP failures.
    if (expectedFailedPaths.has(path)) return;
    const expectedStatus = message.text().match(/status of (\d{3})/)?.[1];
    if (expectedStatus && expectedFailedStatuses.has(`${path} ${expectedStatus}`)) return;
    problems.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() >= 400) failedResponses.add(`${response.request().method()} ${new URL(response.url()).pathname} ${response.status()}`);
  });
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
  let passwordChangeFailures: string[] = [];
  let n32FailedResponses: string[] = [];
  // Form sign-ins on pages this journey judges through `watch` wait out the shared sign-in throttle (formSignIn); each
  // refusal they waited out is recorded here and joins step r's exact set of failed responses.
  const signInThrottleRefusals: string[] = [];

  test.beforeAll(async ({ browser }) => {
    // Onboarding (the `onboarding` project) has already created the owner and the household; this journey signs the
    // owner in through the context's request client, so its cookie belongs to this browser.
    const context = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'America/New_York' });
    await applyReadDelay(context);
    page = await context.newPage();
    await trackInFlightApiFetches(page);
    watch(page);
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
      await expect(main.getByText(en['account.signedInAs'].replace('{login}', ownerLogin), { exact: true })).toBeVisible();
      await expect(main.getByRole('heading', { level: 2, name: en['account.identity.title'] })).toBeVisible();
      const passwordSection = main.locator('section[aria-labelledby="account-password-heading"]');
      await expect(passwordSection.getByRole('heading', { level: 2, name: en['account.password.title'] })).toBeVisible();
      await expect(passwordSection.getByRole('form', { name: en['account.password.form.label'] })).toBeVisible();
      // The whole input set of Account is the three password fields of that section plus, with MCP on, the own AI
      // apps switch and its two access checkboxes, so no provider pairing form is mounted anywhere on the page.
      const ownAiApps = main.locator('section[aria-labelledby="account-ai-apps-heading"]');
      await expect(ownAiApps.locator('input[type="checkbox"]')).toHaveCount(3);
      await expect(main.locator('input')).toHaveCount(6);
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
    const oidcButton = page.getByRole('button', { name: en['login.oidc.submit'].replace('{provider}', provider) });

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
    await expect(page.getByRole('heading', { level: 1, name: en['oidc.continue.title'].replace('{provider}', provider) })).toBeVisible();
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

    // First-login choice and the conflict row run on isolated pages, so the shared console/response
    // ledgers of this journey stay untouched.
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
    const providerButton = visitor.getByRole('button', { name: en['login.oidc.submit'].replace('{provider}', provider), exact: true });
    try {
      await visitor.goto('/login');
      await expect(visitor.getByRole('heading', { level: 1, name: en['login.title'] })).toBeVisible();

      // An unverified provider email never auto-attaches to the account that already uses that address.
      await authorizeFor('unknown-subject');
      await providerButton.click();
      await expect(visitor.getByRole('heading', { level: 1, name: en['oidc.continue.title'].replace('{provider}', provider) })).toBeVisible();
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
  });

  test('n31. Account changes the local password, ends other sessions, and refuses an OIDC session', async ({ browser }) => {
    // Up to three form sign-ins may each wait out the sign-in throttle's one-minute window.
    test.setTimeout(180_000);
    const provider = 'OIDC Smoke Provider';
    const changedPassword = `${ownerPassword}-changed`;
    const membersPath = `/api/v1/households/${householdId}/members`;
    const issuer = process.env.E2E_OIDC_ISSUER;
    if (!issuer) throw new Error('E2E_OIDC_ISSUER is required; run scripts/e2e-smoke.sh');
    const authorize = `${issuer}/authorize**`;
    const accountPasswordSection = (target: Page) => target.getByRole('main')
      .locator('section[aria-labelledby="account-password-heading"]');
    const sessionCookie = async (target: Page) => (await target.context().cookies())
      .find((cookie) => cookie.name === 'tendo_session' || cookie.name === '__Host-tendo_session')?.value ?? '';
    let changeRequests = 0;
    // The password the server last accepted, from real 200 responses only. A refused or failed change leaves it alone,
    // so the restore in `finally` runs only when a change was really accepted and not put back.
    let acceptedPassword = ownerPassword;
    const recordChangeRequest = (request: Request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/v1/auth/password') changeRequests += 1;
    };
    const recordChangeResponse = (response: import('@playwright/test').Response) => {
      if (response.request().method() !== 'POST' || new URL(response.url()).pathname !== '/api/v1/auth/password') return;
      if (response.status() !== 200) return;
      acceptedPassword = (response.request().postDataJSON() as { newPassword: string }).newPassword;
    };

    // The local sign-in throttle admits ten attempts per client IP and minute, and a 429 refusal is not counted. This
    // step makes three local form sign-ins: the owner signs in to make the change, then the other browser tries the old
    // password (refused) and the new one (accepted). The self-contained specs of this project sign in from the same IP
    // within the same minute, so the budget is not assumed: like signInSession, each form sign-in waits while the
    // throttle answers 429 (the form shows the throttle alert), and the admitted attempt must give the expected answer.
    // A refusal adds `POST /api/v1/session 429` to step r's exact set of failed responses (the console filter already
    // passes every /api/v1/session status, which the response ledger judges). Every other session here is one this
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
    await expect(page.getByRole('main').getByText(en['account.signedInAs'].replace('{login}', ownerLogin), { exact: true })).toBeVisible();
    const providerSection = accountPasswordSection(page);
    await expect(providerSection.getByRole('heading', { level: 2, name: en['account.password.title'] })).toBeVisible();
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
    watch(otherPage);
    try {
      await otherPage.goto('/login');
      await expect(otherPage.getByRole('heading', { level: 1, name: en['login.title'] })).toBeVisible();
      await otherPage.route(authorize, (route) => route.continue({ url: `${route.request().url()}&sub=owner-subject` }));
      await otherPage.getByRole('button', { name: en['login.oidc.submit'].replace('{provider}', provider), exact: true }).click();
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
      const form = section.getByRole('form', { name: en['account.password.form.label'] });
      await expect(form).toBeVisible();
      await expect(section).toContainText(en['account.password.body']);
      const currentField = form.getByLabel(en['account.password.current'], { exact: true });
      const newField = form.getByLabel(en['account.password.new'], { exact: true });
      const confirmField = form.getByLabel(en['account.password.confirm'], { exact: true });
      const submitChange = form.getByRole('button', { name: en['account.password.submit'], exact: true });
      const changePassword = async (current: string, next: string, confirmation: string) => {
        await currentField.fill(current);
        await newField.fill(next);
        await confirmField.fill(confirmation);
        await submitChange.click();
      };
      // Console filter keys are `<path> <status>`; step r asserts the method-qualified record.
      expectedFailedStatuses.add('/api/v1/auth/password 422');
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
        await expect(currentField).toHaveValue('');
        await expect(newField).toHaveValue('');
        await expect(confirmField).toHaveValue('');
        const rotated = await page.request.get('/api/v1/session');
        expect(rotated.status()).toBe(200);
        expect(await rotated.json()).toMatchObject({ login: ownerLogin, signInMethod: 'password' });
        expect(await sessionCookie(page), 'the caller keeps one fresh session').not.toBe(cookieBefore);

        // Every other session of the account is gone: the second browser's next household read answers 401 and the
        // client returns to sign-in with the calm notice.
        expectedFailedStatuses.add(`${membersPath} 401`);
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
    passwordChangeFailures = [`GET ${membersPath} 401`, 'POST /api/v1/auth/password 422'];
  });


  test('n32. 17. MCP OAuth consent: sign in from the consent page, Allow after its delay, use the token, deny once, disconnect in Account', async ({ browser }) => {
    // V5-12 A4c2, TESTING journey 17, against the MCP-enabled production binary and the deterministic test IdP. Only
    // what needs a real browser is checked here: the consent screen, the return after sign-in, the redirect the
    // browser follows, the Allow delay, that a decided request cannot be decided again, and that Disconnect in
    // Account ends the token. Rate limits, audience, issuer, CSRF Origin, cross-household and disabled-MCP refusals
    // are the deployment MCP smoke's and the unit tests'. Budgets: 1 registration, 2 authorizations, 2 token calls
    // and 1 provider sign-in, all far under their per-minute limits.
    test.setTimeout(120_000);
    const redirect = 'http://127.0.0.1:9/callback';
    const clientName = 'Journey MCP Client';
    const provider = 'OIDC Smoke Provider';
    const issuer = process.env.E2E_OIDC_ISSUER;
    if (!issuer) throw new Error('E2E_OIDC_ISSUER is required; run scripts/e2e-smoke.sh');
    const fill = (template: string, params: Record<string, string>) => Object.entries(params)
      .reduce((text, [key, value]) => text.replaceAll(`{${key}}`, value), template);
    const requestPath = (handle: string) => `/api/v1/mcp/authorization-requests/${handle}`;

    // n9 linked the owner to the test IdP, and nothing since has unlinked it: the provider sign-in below needs it.
    expect(await (await page.request.get('/api/v1/auth/oidc/identity')).json(), 'the owner is still linked').toEqual({ linked: true });

    // The MCP client is its own HTTP client: it never shares the browser's cookies.
    const client = await request.newContext({ baseURL });
    const context = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'Europe/Prague' });
    let primaryFailure: unknown;
    let cleanupFailure: unknown;
    try {
      const registered = await client.post('/oauth/register', { data: { redirect_uris: [redirect], client_name: clientName } });
      expect(registered.status(), 'the client registers').toBe(201);
      const clientId = (await registered.json() as { client_id: string }).client_id;

      // The app's loopback redirect is intercepted: each hit is recorded and answered by a page without script.
      const callbacks: URL[] = [];
      await context.route('http://127.0.0.1:9/**', async (route) => {
        callbacks.push(new URL(route.request().url()));
        await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Callback</title><link rel="icon" href="data:,"><p>Back in the app.</p>' });
      });
      // The page clock is paused before the consent can load, so the Allow delay is measured in page time.
      await context.clock.install();
      await context.clock.pauseAt(new Date(Date.now() + 1_000));
      const consent = await context.newPage();
      watch(consent);
      const failures: string[] = [];
      consent.on('response', (response) => {
        if (response.status() >= 400) failures.push(`${response.request().method()} ${new URL(response.url()).pathname} ${response.status()}`);
      });

      /** One authorization request from the browser: the server answers 303 to the consent page with the handle. */
      const begin = async () => {
        const verifier = randomBytes(32).toString('base64url');
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        const state = randomBytes(12).toString('base64url');
        const query = new URLSearchParams({
          response_type: 'code', client_id: clientId, redirect_uri: redirect, code_challenge: challenge,
          code_challenge_method: 'S256', state, resource: `${baseURL}/mcp`,
        });
        const authorized = consent.waitForResponse((response) => new URL(response.url()).pathname === '/oauth/authorize');
        await consent.goto(`/oauth/authorize?${query}`);
        const response = await authorized;
        expect(response.status(), 'authorize redirects to the consent page').toBe(303);
        const location = response.headers()['location'] ?? '';
        expect(location).toMatch(/^\/connect#request=[A-Za-z0-9_-]{43}$/);
        return { verifier, state, handle: location.slice('/connect#request='.length) };
      };
      const bindingCookie = async (handle: string) => (await context.cookies(`${baseURL}${requestPath(handle)}`))
        .find((cookie) => cookie.name === 'tendo_mcp_consent')?.value ?? '';
      const sessionCookie = async () => (await context.cookies(baseURL))
        .find((cookie) => cookie.name === 'tendo_session')?.value ?? '';
      /**
       * The browser's own credentials for one request, replayed by the client. Before the decision they read the
       * request (200), which proves they are the right ones; after it the same credentials can neither read nor
       * approve it, so a denied or allowed request is decided at most once.
       */
      const browserCredentials = async (handle: string) => {
        const binding = await bindingCookie(handle);
        const session = await sessionCookie();
        expect(binding, 'the binding cookie is set for this request').not.toBe('');
        expect(session).not.toBe('');
        const headers = { Origin: baseURL, Cookie: `tendo_session=${session}; tendo_mcp_consent=${binding}` };
        expect((await client.get(requestPath(handle), { headers })).status(), 'the replayed credentials are the browser\'s').toBe(200);
        return headers;
      };
      const expectDecidedOnce = async (handle: string, headers: Record<string, string>) => {
        expect(await bindingCookie(handle), 'the decision clears the binding cookie').toBe('');
        const replay = await client.post(`${requestPath(handle)}/decision`, { headers, data: { decision: 'approve' } });
        expect(replay.status(), 'a decided request cannot be approved').toBe(404);
        expect(await replay.json()).toMatchObject({ status: 404, code: 'authorization_request_not_found' });
        expect((await client.get(requestPath(handle), { headers })).status(), 'nor read again').toBe(404);
      };
      const serverGrants = async () => {
        const listed = await consent.request.get('/api/v1/mcp/grants');
        expect(listed.status()).toBe(200);
        return await listed.json() as { items: Array<{ id: string; clientName: string; scopes: string[] }>; nextCursor: string | null };
      };
      const heading = consent.getByRole('heading', { level: 1, name: fill(en['connect.heading'], { client: clientName }) });
      const allow = consent.getByRole('button', { name: en['connect.allow'], exact: true });
      const deny = consent.getByRole('button', { name: en['connect.deny'], exact: true });

      // 1. Signed out, the consent page asks for sign-in first and keeps the handle out of the address bar.
      const allowed = await begin();
      await expect(consent.getByRole('heading', { level: 1, name: en['login.title'], exact: true })).toBeVisible();
      await expect(consent.getByRole('main').getByText(en['connect.signIn.notice'], { exact: true })).toBeVisible();
      expect(new URL(consent.url()).pathname).toBe('/connect');
      expect(new URL(consent.url()).hash).toBe('');
      await expect(heading).toHaveCount(0);

      // 2. A provider sign-in comes back to the same request, not to Home.
      await consent.route(`${issuer}/authorize**`, (route) => route.continue({ url: `${route.request().url()}&sub=owner-subject` }));
      await consent.getByRole('button', { name: fill(en['login.oidc.submit'], { provider }), exact: true }).click();
      await expect(heading).toBeVisible();
      expect(new URL(consent.url()).pathname).toBe('/connect');
      const main = consent.getByRole('main');
      await expect(main.getByText(en['connect.unverified'], { exact: true })).toBeVisible();
      await expect(main.getByText(fill(en['connect.destination.loopback'], { host: '127.0.0.1:9' }), { exact: true })).toBeVisible();
      await expect(main.getByText(en['connect.scope.read'], { exact: true })).toBeVisible();
      await expect(main.getByText(en['connect.scope.write'], { exact: true })).toBeVisible();
      await expect(main.getByText(fill(en['connect.signedInAs'], { login: ownerLogin }), { exact: true })).toBeVisible();
      const expiresLine = new RegExp(`^${en['connect.expires'].replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace('{time}', '.+')}$`);
      await expect(main.getByText(expiresLine)).toBeVisible();
      await expect(deny).toBeEnabled();

      // 3. Allow waits a full second of visible, focused page time, and says why while it waits.
      await expect(allow).toBeDisabled();
      await expect(allow).toHaveAccessibleDescription(en['connect.allowHint']);
      // The delay timer is armed in an effect after the render; one message-channel round trip, which the page clock
      // does not hold, lets that effect run before the clock moves.
      await consent.evaluate(() => new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => resolve(null);
        channel.port2.postMessage(0);
      }));
      await context.clock.runFor(999);
      await expect(allow).toBeDisabled();
      await expect(allow).toHaveAccessibleDescription(en['connect.allowHint']);
      await expect(main.getByText(en['connect.allowHint'], { exact: true })).toBeVisible();
      await context.clock.runFor(1);
      await expect(allow).toBeEnabled();
      await expect(allow).not.toHaveAttribute('aria-describedby');
      await expect(main.getByText(en['connect.allowHint'], { exact: true })).toHaveCount(0);
      await context.clock.resume();
      await expectNoAxeViolations(consent, 'connect-consent');

      // 4. Allow: the browser follows the redirect once, with exactly the code, the client's state and the issuer.
      const allowedHeaders = await browserCredentials(allowed.handle);
      await allow.click();
      await consent.waitForURL((url) => url.origin === 'http://127.0.0.1:9');
      expect(callbacks, 'the browser returns to the app once').toHaveLength(1);
      const approved = callbacks[0]!;
      expect(`${approved.origin}${approved.pathname}`).toBe(redirect);
      expect([...approved.searchParams.keys()].sort()).toEqual(['code', 'iss', 'state']);
      expect(approved.searchParams.get('state')).toBe(allowed.state);
      expect(approved.searchParams.get('iss')).toBe(baseURL);
      await expectDecidedOnce(allowed.handle, allowedHeaders);

      // 5. The client exchanges the code and sees exactly the owner's households, as the browser's API lists them.
      const exchanged = await client.post('/oauth/token', { form: {
        grant_type: 'authorization_code', code: approved.searchParams.get('code') ?? '', redirect_uri: redirect,
        client_id: clientId, code_verifier: allowed.verifier,
      } });
      expect(exchanged.status(), 'the code exchanges for tokens').toBe(200);
      const tokens = await exchanged.json() as { access_token: string; refresh_token: string; token_type: string; scope: string };
      expect(tokens.token_type).toBe('Bearer');
      expect(tokens.scope).toBe('tendo:read tendo:write');
      const mcp = (message: unknown, version: string | null = '2025-11-25') => client.post('/mcp', {
        headers: {
          Authorization: `Bearer ${tokens.access_token}`, Accept: 'application/json, text/event-stream',
          'Content-Type': 'application/json', ...(version ? { 'MCP-Protocol-Version': version } : {}),
        },
        data: message,
      });
      const initialized = await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
        protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'journey', version: '1' } } }, null);
      expect(initialized.status()).toBe(200);
      expect((await initialized.json() as { result: { protocolVersion: string } }).result.protocolVersion).toBe('2025-11-25');
      expect((await mcp({ jsonrpc: '2.0', method: 'notifications/initialized' })).status()).toBe(202);
      const called = await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_households', arguments: {} } });
      expect(called.status()).toBe(200);
      const result = (await called.json() as { result: { isError?: boolean; structuredContent: { households: Array<{ id: string; name: string; role: string }>; nextCursor: string } } }).result;
      expect(result.isError).not.toBe(true);
      const listed = await consent.request.get('/api/v1/households?limit=100');
      expect(listed.status()).toBe(200);
      const own = await listed.json() as { items: Array<{ id: string; name: string; viewerRole: string }>; nextCursor: string | null };
      expect(own.nextCursor, 'the browser read every household').toBeNull();
      expect(result.structuredContent.nextCursor, 'the tool read every household').toBe('');
      const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
      expect(own.items.length).toBeGreaterThan(0);
      expect([...result.structuredContent.households].sort(byId))
        .toEqual(own.items.map((household) => ({ id: household.id, name: household.name, role: household.viewerRole })).sort(byId));

      // 6. Account lists the app; Disconnect asks first, then removes it on the server and ends its token.
      await consent.goto('/account');
      await expect(main.getByRole('heading', { level: 1, name: en['account.title'], exact: true })).toBeVisible();
      const appsHeading = main.getByRole('heading', { level: 2, name: en['connectedApps.title'], exact: true });
      await expect(appsHeading).toBeVisible();
      const rows = main.locator('li[data-grant-id]');
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText(clientName);
      await expect(rows.first()).toContainText(en['connectedApps.access.write']);
      const [grant] = (await serverGrants()).items;
      expect(grant).toMatchObject({ clientName, scopes: ['tendo:read', 'tendo:write'] });
      await expect(rows.first()).toHaveAttribute('data-grant-id', grant!.id);
      await rows.first().getByRole('button', { name: fill(en['connectedApps.disconnectLabel'], { client: clientName }), exact: true }).click();
      const dialog = consent.getByRole('dialog', { name: fill(en['connectedApps.dialog.title'], { client: clientName }), exact: true });
      await expect(dialog).toBeVisible();
      expect((await serverGrants()).items.map((item) => item.id), 'nothing is removed before the confirmation').toEqual([grant!.id]);
      const removal = consent.waitForResponse((response) => response.request().method() === 'DELETE' && new URL(response.url()).pathname === `/api/v1/mcp/grants/${grant!.id}`);
      await dialog.getByRole('button', { name: en['connectedApps.dialog.confirm'], exact: true }).click();
      expect((await removal).status()).toBe(204);
      await expect(consent.getByRole('dialog')).toHaveCount(0);
      const disconnectedNotice = main.getByText(fill(en['connectedApps.notice.disconnected'], { client: clientName }), { exact: true });
      // The emptied section drops its heading and list but stays shown while the notice is on screen.
      await expect(disconnectedNotice).toBeVisible();
      await expect(rows).toHaveCount(0);
      expect(await serverGrants(), 'the server holds no connected app').toEqual({ items: [], nextCursor: null });
      // The notice keeps the emptied section on screen for a while; a fresh load of Account shows no section at all.
      const reloadedList = consent.waitForResponse((response) => response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/v1/mcp/grants');
      await consent.reload();
      expect((await reloadedList).status()).toBe(200);
      await expect(main.getByRole('heading', { level: 1, name: en['account.title'], exact: true })).toBeVisible();
      await expect(disconnectedNotice).toHaveCount(0);
      await expect(appsHeading).toHaveCount(0);
      await expect(rows).toHaveCount(0);
      const refused = await mcp({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
      expect(refused.status(), 'the disconnected token no longer works').toBe(401);
      expect(await refused.json()).toMatchObject({ error: 'invalid_token' });
      const refreshed = await client.post('/oauth/token', { form: { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId } });
      expect(refreshed.status(), 'nor does its refresh token').toBe(400);
      expect(await refreshed.json()).toMatchObject({ error: 'invalid_grant' });

      // 7. Signed in, a second request goes straight to the consent; Deny needs no delay and returns no code.
      const denied = await begin();
      await expect(heading).toBeVisible();
      await expect(consent.getByRole('heading', { level: 1, name: en['login.title'] })).toHaveCount(0);
      const deniedHeaders = await browserCredentials(denied.handle);
      await expect(deny).toBeEnabled();
      await deny.click();
      await expect.poll(() => callbacks.length, { message: 'the browser returns to the app once more' }).toBe(2);
      await consent.waitForURL((url) => url.origin === 'http://127.0.0.1:9');
      const refusal = callbacks[1]!;
      expect(`${refusal.origin}${refusal.pathname}`).toBe(redirect);
      expect([...refusal.searchParams.keys()].sort()).toEqual(['error', 'iss', 'state']);
      expect(refusal.searchParams.get('error')).toBe('access_denied');
      expect(refusal.searchParams.get('state')).toBe(denied.state);
      expect(refusal.searchParams.get('iss')).toBe(baseURL);
      await expectDecidedOnce(denied.handle, deniedHeaders);
      expect(await serverGrants(), 'a denial creates no connected app').toEqual({ items: [], nextCursor: null });
      expect(callbacks, 'no further redirect was followed').toHaveLength(2);

      // The provider sign-in made an owner session; end it so no later run inherits it.
      const signedOut = await consent.request.delete('/api/v1/session', { headers: { Origin: baseURL } });
      expect(signedOut.status(), 'the consent browser signs out').toBe(204);
      // The consent browser's only failed response is the signed-out session probe; r. ledgers it once proved here.
      expect(failures).toEqual(['GET /api/v1/session 401']);
      n32FailedResponses = [...failures];
    } catch (error) { primaryFailure = error; }
    // A cleanup failure never hides the step's own failure.
    await context.close().catch((error: unknown) => { cleanupFailure ??= error; });
    await client.dispose().catch((error: unknown) => { cleanupFailure ??= error; });
    if (primaryFailure) throw primaryFailure;
    if (cleanupFailure) throw cleanupFailure;
  });


  test('r. security headers are present and the journey produced no console errors', async () => {
    const response = await page.goto('/');
    expect(response?.headers()['content-security-policy']).toContain("default-src 'self'");
    expect(response?.headers()['x-frame-options']).toBe('DENY');
    expect(response?.headers()['x-content-type-options']).toBe('nosniff');
    const asset = await page.evaluate(
      () => document.querySelector<HTMLScriptElement>('script[src^="/assets/"]')?.src ?? '',
    );
    expect(asset).toContain('/assets/');
    const assetResponse = await page.request.get(asset);
    expect(assetResponse.headers()['cache-control']).toBe('public, max-age=31536000, immutable');
    // Refusals are only ledgered by the tests that proved them, so a skipped proof cannot pass here.
    // The ledger is a set, so a refusal proven more than once (for example a sign-in throttle refusal waited out by
    // several steps) collapses into one expected entry.
    expect([...failedResponses].sort()).toEqual([...new Set([...allowedFailedResponses, ...passwordChangeFailures, ...signInThrottleRefusals, ...n32FailedResponses])].sort());
    expect(problems).toEqual([]);
  });
});
