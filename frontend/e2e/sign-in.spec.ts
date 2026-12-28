import { test as base, expect, request, type Page } from '@playwright/test';
import cs from '../src/i18n/locales/cs.json' with { type: 'json' };
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { applyReadDelay, formSignIn, homeHeadings, required, signInSession, signOutFromMenu, throttledSignIn, trackInFlightApiFetches, waitForSettledHome } from './appPage';
import { pageLedger, type PageLedger } from './pageLedger';

// n19, o, p, q and n20: the sign-in screen and the end of a session. This spec owns a runner-seeded household and
// owner (scripts/e2e_db_fixtures.py). n19 and o each end the session they test, so no session is shared between tests:
// every test gets the fresh page Playwright gives it, opens its own session where it needs one and is judged by its
// own exact ledger. p, q and n20 start signed out. Nothing here reads or leaves state another test depends on.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const householdId = required('E2E_SIGNIN_HOUSEHOLD_ID');
const signInLogin = required('E2E_SIGNIN_OWNER_LOGIN');
const householdName = `${signInLogin} household`;
// The anonymous page's own session probe on boot.
const bootProbe = 'GET /api/v1/session 401';

const test = base.extend<{ ledger: PageLedger }>({
  context: async ({ context }, provide) => {
    await applyReadDelay(context);
    await provide(context);
  },
  // Each test states its page's complete set of failed responses with ledger.assertClean.
  ledger: async ({ page }, provide, testInfo) => {
    await trackInFlightApiFetches(page);
    await provide(pageLedger(page, testInfo.title));
  },
});
test.use({ locale: 'en-US', timezoneId: 'America/New_York' });

const sessionCookieValue = async (page: Page) => (await page.context().cookies())
  .find((cookie) => cookie.name === 'tendo_session' || cookie.name === '__Host-tendo_session')?.value ?? '';

test('n19. an ended session explains the sign-out on the login screen', async ({ page, ledger }) => {
  // The opening API sign-in and the closing form sign-in may each wait out the shared sign-in throttle's one-minute window.
  test.setTimeout(180_000);
  const failures: string[] = [];
  page.on('response', (response) => {
    if (response.status() >= 400) failures.push(`${response.request().method()} ${new URL(response.url()).pathname} ${response.status()}`);
  });
  await signInSession(page.request, baseURL, signInLogin, existingAccountPassword);
  // Home chains summary -> group pages -> subject labels; revoke only after that chain has settled, otherwise a late
  // background 401 (CI run 40081332586: GET /subjects) ends the session before the navigation under test.
  await page.goto('/');
  await waitForSettledHome(page, householdName);
  const cookies = await page.context().cookies();
  const sessionCookie = cookies.find((cookie) => cookie.name === 'tendo_session' || cookie.name === '__Host-tendo_session');
  expect(sessionCookie).toBeDefined();

  const sessionEndedPaths = ['/items/summary', '/subjects', '/members'].map((suffix) => `/api/v1/households/${householdId}${suffix}`);
  const expectedN19Failures = sessionEndedPaths.map((path) => `GET ${path} 401`);
  const fresh = await request.newContext({ baseURL });
  const revokeAllowances = [...sessionEndedPaths.map((path) => ledger.allow(path, 401)), ledger.allow('/api/v1/session', 429)];
  const throttleRefusals: string[] = [];
  try {
    const revoked = await fresh.delete('/api/v1/session', {
      headers: { Cookie: `${sessionCookie!.name}=${sessionCookie!.value}`, Origin: baseURL },
    });
    expect(revoked.status()).toBe(204);
    const allItemsLink = page.getByRole('navigation', { name: en['nav.label'] }).getByRole('link', { name: en['nav.allItems'], exact: true });
    await expect(allItemsLink).toBeVisible();
    await page.evaluate(() => {
      const link = [...document.querySelectorAll<HTMLAnchorElement>('nav a')].find((candidate) => candidate.getAttribute('href') === '/items');
      if (!link) throw new Error('All items navigation link is missing');
      link.click();
    });
    await expect(page.getByRole('heading', { level: 1, name: en['login.title'] })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: en['login.title'] })).toBeFocused();
    await expect(page.getByRole('status')).toHaveText(en['login.sessionEnded']);
    await expectNoAxeViolations(page, 'login-session-ended');
    const loginZoom = await page.context().newCDPSession(page);
    for (const [percent, width] of [[200, 640], [400, 320]] as const) {
      await loginZoom.send('Emulation.setDeviceMetricsOverride', { width, height: 400, deviceScaleFactor: percent / 100, mobile: false });
      const measured = await page.evaluate(() => ({ width: window.innerWidth, dpr: window.devicePixelRatio, overflow: document.documentElement.scrollWidth - window.innerWidth }));
      expect(measured.width).toBe(width);
      expect(measured.dpr).toBe(percent / 100);
      expect(measured.overflow, `${percent}% zoom login`).toBeLessThanOrEqual(0);
    }
    await loginZoom.send('Emulation.clearDeviceMetricsOverride');
    await loginZoom.detach();
    throttleRefusals.push(...await formSignIn(page, signInLogin, existingAccountPassword));
    await waitForSettledHome(page, householdName);
  } finally {
    for (const revoke of revokeAllowances) revoke();
    await fresh.dispose();
  }
  // Which of the three household reads reach the server before sign-in replaces the screen is timing-dependent, but
  // the summary always does. The page's complete failed-response set is those session-ended 401s and the sign-in
  // throttle refusals the closing sign-in waited out, nothing else.
  const sessionEnded = failures.filter((entry) => expectedN19Failures.includes(entry));
  expect(sessionEnded).toContain(expectedN19Failures[0]);
  ledger.assertClean([...sessionEnded, ...throttleRefusals]);
  expect(await sessionCookieValue(page)).not.toBe('');
});

test('o. sign out returns to login and revokes the session server-side', async ({ page, ledger }) => {
  // The API sign-in may wait out the shared sign-in throttle's one-minute window.
  test.setTimeout(90_000);
  await signInSession(page.request, baseURL, signInLogin, existingAccountPassword);
  await page.goto('/');
  await waitForSettledHome(page, householdName);
  const sessionCookie = (await page.context().cookies()).find((cookie) => cookie.name === 'tendo_session' || cookie.name === '__Host-tendo_session');
  expect(sessionCookie?.value ?? '').not.toBe('');
  // Replay the cookie under its own name from a clean client: it is live before sign-out, so only server-side
  // revocation can make the replay after it fail.
  const fresh = await request.newContext({ baseURL });
  try {
    const replay = () => fresh.get('/api/v1/session', { headers: { Cookie: `${sessionCookie!.name}=${sessionCookie!.value}` } });
    expect((await replay()).status(), 'the session is live before sign-out').toBe(200);
    await signOutFromMenu(page);
    await expect(page.getByRole('heading', { name: en['login.title'] })).toBeVisible();
    expect((await replay()).status(), 'sign-out revoked the session server-side').toBe(401);
  } finally {
    await fresh.dispose();
  }
  ledger.assertClean([]);
});

test('p. wrong password shows an alert and clears the password field', async ({ page, ledger }) => {
  // The attempt may wait out the shared sign-in throttle's one-minute window; the server must then refuse it as 401.
  test.setTimeout(120_000);
  ledger.allow('/api/v1/session', 401);
  ledger.allow('/api/v1/session', 429);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: en['login.title'] })).toBeVisible();
  const throttleRefusals = await formSignIn(page, signInLogin, 'definitely the wrong password', 401);
  await expect(page.getByRole('alert').filter({ hasText: en['login.error.invalid'] })).toBeVisible();
  await expect(page.getByLabel(en['login.password'])).toHaveValue('');
  await expectNoAxeViolations(page, 'login-error');
  ledger.assertClean([bootProbe, 'POST /api/v1/session 401', ...throttleRefusals]);
});

test('q. keyboard order from the top of the page is skip link, login, password, submit; Enter submits', async ({ page, ledger }) => {
  // The keyboard sign-in may wait out the shared sign-in throttle's one-minute window.
  test.setTimeout(120_000);
  ledger.allow('/api/v1/session', 401);
  ledger.allow('/api/v1/session', 429);
  const throttleRefusals: string[] = [];
  await page.goto('/');
  const login = page.getByLabel(en['login.login'], { exact: true });
  await expect(login).toBeVisible();
  await expect(page.locator('body')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: en['app.skipToContent'] })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(login).toBeFocused();
  await page.keyboard.type(signInLogin);
  await page.keyboard.press('Tab');
  await expect(page.getByLabel(en['login.password'])).toBeFocused();
  await page.keyboard.type(existingAccountPassword);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: en['login.submit'], exact: true })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  const passwordField = page.getByLabel(en['login.password']);
  await expect(passwordField).toBeFocused();
  const submitWithEnter = async () => {
    const [answer] = await Promise.all([
      page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/session'),
      page.keyboard.press('Enter'),
    ]);
    return answer.status();
  };
  // The shared sign-in throttle may refuse the attempt (it does not count a refusal). The form then shows its throttle
  // alert, clears the password and focuses it, so the retry stays on the keyboard: type the password, Enter again.
  let status = await submitWithEnter();
  await expect.poll(async () => {
    if (status !== 429) return status;
    await expect(page.getByRole('alert').filter({ hasText: en['login.error.rateLimited'] })).toBeVisible();
    throttleRefusals.push(throttledSignIn);
    await expect(passwordField).toBeFocused();
    await page.keyboard.type(existingAccountPassword);
    status = await submitWithEnter();
    return status;
  }, { message: `${signInLogin} keyboard sign-in waits only for the sign-in throttle`, intervals: [2_000], timeout: 75_000 }).not.toBe(429);
  expect(status, `${signInLogin} keyboard sign-in answer`).toBe(201);
  await expect(page.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
  // Home has loaded completely before the ledger is judged, so a late failed read cannot slip past it.
  await waitForSettledHome(page, householdName);
  ledger.assertClean([bootProbe, ...throttleRefusals]);
});

test('n20. login recovers from a temporary sign-in options outage', async ({ page: loginPage, ledger }) => {
  ledger.allow('/api/v1/session', 401);
  ledger.allow('/api/v1/auth/oidc', 503);
  let oidcRequests = 0;
  await loginPage.route(`${baseURL}/api/v1/auth/oidc`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    oidcRequests += 1;
    if (oidcRequests === 1) {
      await route.fulfill({ status: 503, contentType: 'application/problem+json', body: JSON.stringify({ type: 'about:blank', title: 'unavailable', status: 503 }) });
    } else {
      await route.continue();
    }
  });
  await loginPage.goto('/');
  await expect(loginPage.getByRole('heading', { level: 1, name: en['login.title'] })).toBeVisible();
  await expect(loginPage.getByRole('status').filter({ hasText: en['login.oidc.loadError'] })).toHaveText(en['login.oidc.loadError']);
  await expect(loginPage.getByRole('button', { name: en['login.oidc.submit'].replace('{{provider}}', 'OIDC Smoke Provider'), exact: true })).toHaveCount(0);
  await expectNoAxeViolations(loginPage, 'login-oidc-recovery');
  await loginPage.getByRole('button', { name: 'Čeština', exact: true }).click();
  await expect(loginPage.getByRole('heading', { level: 1, name: cs['login.title'] })).toBeVisible();
  await expect(loginPage.getByRole('status').filter({ hasText: cs['login.oidc.loadError'] })).toHaveText(cs['login.oidc.loadError']);
  const cdp = await loginPage.context().newCDPSession(loginPage);
  for (const [percent, width] of [[200, 640], [400, 320]] as const) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 400, deviceScaleFactor: percent / 100, mobile: false });
    const measured = await loginPage.evaluate(() => ({ cssWidth: window.innerWidth, dpr: window.devicePixelRatio, overflow: document.documentElement.scrollWidth - window.innerWidth }));
    expect(measured.cssWidth).toBe(width);
    expect(measured.dpr).toBe(percent / 100);
    expect(measured.overflow, `login ${percent}% overflow`).toBeLessThanOrEqual(0);
  }
  await cdp.detach();
  await loginPage.setViewportSize({ width: 320, height: 740 });
  const overflow = await loginPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, '320px horizontal overflow on Czech login').toBeLessThanOrEqual(0);

  await loginPage.getByRole('button', { name: cs['app.error.retry'], exact: true }).click();
  const providerButton = loginPage.getByRole('button', { name: cs['login.oidc.submit'].replace('{{provider}}', 'OIDC Smoke Provider'), exact: true });
  await expect(providerButton).toBeVisible();
  await expect(providerButton).toBeFocused();
  expect(oidcRequests).toBe(2);
  // The only failures are the anonymous boot probe and the one injected outage.
  ledger.assertClean([bootProbe, 'GET /api/v1/auth/oidc 503']);
});

// Registration is off in this group (scripts/e2e-native-runner.py sets TENDO_REGISTRATION_ENABLED only for `items`), so
// the default is what these tests see: no create-account entry, and the /register address shows the closed sign-in.
test('r. the default installation offers no account creation, and /register says it takes no new accounts', async ({ page, ledger }) => {
  // The anonymous session probe on each page load answers 401 and logs it; no other failure is expected.
  ledger.allow('/api/v1/session', 401);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: en['login.welcome'] })).toBeVisible();
  await expect(page.getByRole('button', { name: en['register.open'], exact: true })).toHaveCount(0);
  await page.goto('/register');
  await expect(page.getByRole('heading', { level: 1, name: en['login.welcome'] })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: en['registration.closed.notice'] })).toHaveText(en['registration.closed.notice']);
  await expect(page.locator('#onboarding-login')).toHaveCount(0);
  await expect(page.getByLabel(en['login.login'], { exact: true })).toBeVisible();
  // Two page loads ('/' then '/register'), each with the anonymous session probe; the availability read answers 200.
  ledger.assertClean([bootProbe, bootProbe]);
});
