import { expect, request, type Page } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { en } from '../src/i18n/en';
import { expectNoAxeViolations } from './a11y';
import { ownedHouseholdTest, required } from './appPage';

// n33d: the MCP consent screen shows only what the account's own settings allow. A dedicated runner-seeded account
// (scripts/e2e_db_fixtures.py) starts with its own settings at the shipped defaults; nothing else reads those settings
// or the grant this test leaves, so it leaves both in place. What apps may do also depends on the installation policy,
// which every step that changes it puts back. The test gets a fresh browser context and an exact page ledger
// (ownedHouseholdTest).
const baseURL = required('E2E_BASE_URL');
const ownerLogin = required('E2E_MCP_CONSENT_OWNER_LOGIN');
const ownerPassword = required('E2E_EXISTING_PASSWORD');

const test = ownedHouseholdTest(baseURL, ownerLogin, ownerPassword);

test('n33d. the consent shows only what the account allows, and a blocked request only goes back to the app', async ({ page }) => {
  // V5-13 B4b1. The browser's part only: with the account's own settings at read, the consent lists read and, apart,
  // the change the app asked for but will not get, and Allow issues read alone; switched off, the screen offers no
  // Allow and its one button returns access_denied to the app. That the view is read under the account's stored
  // policy for every term (operator, installation, administrator, own) is the PostgreSQL tests'. Budgets: 1
  // registration, 2 authorizations, 2 decisions and 1 token call, far under their per-minute limits.
  test.setTimeout(90_000);
  const redirect = 'http://127.0.0.1:9/callback';
  const clientName = 'Journey narrowed client';
  const settingsPath = '/api/v1/mcp/settings';
  const saveOwn = async (enabled: boolean, scopes: string[]) => {
    const current = await page.request.get(settingsPath);
    expect(current.status()).toBe(200);
    const saved = await page.request.put(settingsPath, {
      headers: { Origin: baseURL, 'If-Match': current.headers().etag ?? '' }, data: { enabled, scopes },
    });
    expect(saved.status(), 'save the account’s own AI app settings').toBe(200);
  };
  const start = await (await page.request.get(settingsPath)).json() as { enabled: boolean; scopes: string[] };
  expect(start, 'nothing has narrowed the account’s own settings yet').toMatchObject({ enabled: true, scopes: ['tendo:read', 'tendo:write'] });
  const client = await request.newContext({ baseURL });
  const callbacks: URL[] = [];
  await page.route('http://127.0.0.1:9/**', async (route: Parameters<Parameters<Page['route']>[1]>[0]) => {
    callbacks.push(new URL(route.request().url()));
    await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Callback</title><link rel="icon" href="data:,"><p>Back in the app.</p>' });
  });
  // The step's own failure is reported first; a failed dispose only when the step itself passed.
  let primaryFailure: unknown;
  try {
    const registered = await client.post('/oauth/register', { data: { redirect_uris: [redirect], client_name: clientName } });
    expect(registered.status()).toBe(201);
    const clientId = (await registered.json() as { client_id: string }).client_id;
    const begin = async () => {
      const verifier = randomBytes(32).toString('base64url');
      const state = randomBytes(12).toString('base64url');
      const query = new URLSearchParams({
        response_type: 'code', client_id: clientId, redirect_uri: redirect, state, resource: `${baseURL}/mcp`,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      });
      const authorized = page.waitForResponse((response) => new URL(response.url()).pathname === '/oauth/authorize');
      await page.goto(`/oauth/authorize?${query}`);
      expect((await authorized).status(), 'authorize redirects to the consent page').toBe(303);
      return { verifier, state };
    };
    const main = page.getByRole('main');

    // Read only: what Allow grants, and apart from it what the app asked for but will not get.
    await saveOwn(true, ['tendo:read']);
    const narrowed = await begin();
    await expect(page.getByRole('heading', { level: 1, name: en['connect.heading'].replace('{client}', clientName) })).toBeVisible();
    await expect(main.getByRole('list', { name: en['connect.scopes.intro'], exact: true }).getByRole('listitem')).toHaveText([en['connect.scope.read']]);
    await expect(main.getByRole('list', { name: en['connect.scopes.withheld'], exact: true }).getByRole('listitem')).toHaveText([en['connect.scope.write']]);
    await expectNoAxeViolations(page, 'mcp-consent-narrowed');
    const allow = main.getByRole('button', { name: en['connect.allow'], exact: true });
    await expect(allow).toBeEnabled();
    const decided = page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname.endsWith('/decision'));
    await allow.click();
    const allowPost = await decided;
    await expect.poll(() => callbacks.length).toBe(1);
    const code = callbacks[0]!.searchParams.get('code') ?? '';
    expect(callbacks[0]!.searchParams.get('state')).toBe(narrowed.state);
    const token = await client.post('/oauth/token', { form: {
      grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: clientId, code_verifier: narrowed.verifier,
    } });
    expect(token.status()).toBe(200);
    expect((await token.json() as { scope: string }).scope, 'Allow issued what the screen showed').toBe('tendo:read');
    // Allow named exactly what the screen showed.
    expect(allowPost.postDataJSON()).toEqual({ decision: 'approve', scopes: ['tendo:read'] });

    // Switched off: nothing asked for is allowed, so the one way out tells the app it was refused.
    await saveOwn(false, ['tendo:read', 'tendo:write']);
    const blocked = await begin();
    await expect(page.getByRole('heading', { level: 1, name: en['connect.blocked.heading'].replace('{client}', clientName) })).toBeVisible();
    await expect(main.getByText(en['connect.blocked.body'], { exact: true })).toBeVisible();
    await expect(main.getByRole('button', { name: en['connect.allow'], exact: true })).toHaveCount(0);
    await expect(main.getByRole('button', { name: en['connect.deny'], exact: true })).toHaveCount(0);
    await expectNoAxeViolations(page, 'mcp-consent-blocked');
    await main.getByRole('button', { name: en['connect.back'], exact: true }).click();
    await expect.poll(() => callbacks.length).toBe(2);
    expect(callbacks[1]!.searchParams.get('error')).toBe('access_denied');
    expect(callbacks[1]!.searchParams.get('state')).toBe(blocked.state);
    expect(callbacks[1]!.searchParams.get('code')).toBeNull();
  } catch (error) { primaryFailure = error; }
  await client.dispose().catch((error: unknown) => { primaryFailure ??= error; });
  if (primaryFailure) throw primaryFailure;
});
