import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { applyReadDelay, openRowMenu, required, signInSession, trackInFlightApiFetches } from './appPage';
import { pageLedger } from './pageLedger';

// n33b: the installation administrator sets one account's AI apps from its row in Accounts. The target is a dedicated
// runner-seeded account (scripts/e2e_db_fixtures.py) whose AI apps nothing else reads or sets; the administrator is the
// bootstrap owner_e2e, signed in to a fresh browser context whose page
// is judged by its own exact ledger. The suite keeps one worker, so this never runs beside the journey's n31 password
// rotation of owner_e2e.
const baseURL = required('E2E_BASE_URL');
const adminPassword = required('E2E_OWNER_PASSWORD');
const targetLogin = required('E2E_ACCOUNT_AI_APPS_LOGIN');

test('n33b. the installation administrator sets one account’s AI apps from its row in Accounts, and the change is stored and audited', async ({ browser }) => {
  // V5-13 B4a2a. The browser's part only: the way in from the directory row, a real save with its version, the
  // account audit row and a second save that hands both terms back to the installation. The refusals (stale or
  // missing version, foreign Origin, unknown account, MCP bearer tokens) are the backend tests'.
  // The administrator's sign-in may wait up to 75 s for the shared sign-in throttle (signInSession).
  test.setTimeout(120_000);
  let context: BrowserContext | undefined;
  try {
    context = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'America/New_York' });
    await applyReadDelay(context);
    const page = await context.newPage();
    await trackInFlightApiFetches(page);
    const ledger = pageLedger(page, 'account AI apps');
    await signInSession(page.request, baseURL, 'owner_e2e', adminPassword);
    const matches = await page.request.get(`/api/v1/admin/accounts?limit=20&q=${encodeURIComponent(targetLogin)}`);
    expect(matches.status()).toBe(200);
    const target = (await matches.json() as { items: Array<{ userId: string; login: string }> }).items
      .find((entry) => entry.login === targetLogin);
    expect(target, 'the runner seeds the target account').toBeDefined();
    const policyPath = `/api/v1/admin/accounts/${target!.userId}/mcp-policy`;
    const stored = async () => {
      const response = await page.request.get(policyPath);
      expect(response.status()).toBe(200);
      return { body: await response.json() as { enabled: boolean | null; maxScopes: string[] | null }, etag: response.headers().etag };
    };
    const before = await stored();
    expect(before.body, 'nothing has set this account differently yet').toMatchObject({ enabled: null, maxScopes: null });

    await setAndRestoreAccountAiApps(page, target!.userId, policyPath, before.etag);
    ledger.assertClean([]);
  } finally {
    if (context) await context.close();
  }
});

/** The row's way in, a real save checked against the store and its audit, and the save back. */
async function setAndRestoreAccountAiApps(page: Page, targetId: string, policyPath: string, startEtag: string) {
  const viewer = await (await page.request.get('/api/v1/session')).json() as { userId: string; instanceAdmin: boolean };
  expect(viewer.instanceAdmin, 'owner_e2e holds the installation grant').toBe(true);
  await page.goto('/admin/accounts');
  const search = page.getByRole('form', { name: en['install.accounts.searchForm'], exact: true });
  await search.getByLabel(en['install.add.query'], { exact: true }).fill(targetLogin);
  await search.getByRole('button', { name: en['install.add.search'], exact: true }).click();
  const aiApps = (await openRowMenu(page, targetLogin)).getByRole('link', { name: en['accountAiApps.open'], exact: true });
  await expect(aiApps).toHaveAttribute('href', `/admin/accounts/${targetId}/ai-apps`);
  await aiApps.click();
  await expect(page).toHaveURL(new RegExp(`/admin/accounts/${targetId}/ai-apps$`));
  await expect(page.getByRole('heading', { level: 1, name: en['accountAiApps.titleFor'].replace('{{login}}', targetLogin) })).toBeVisible();
  const useGroup = page.getByRole('group', { name: en['accountAiApps.use.title'], exact: true });
  const maxGroup = page.getByRole('group', { name: en['accountAiApps.max.title'], exact: true });
  await expect(useGroup.getByRole('radio', { name: en['accountAiApps.use.default'], exact: true })).toBeChecked();
  await expectNoAxeViolations(page, 'admin-account-ai-apps');
  // Every option's pressed area is its whole row, at least 44px tall, as the checkbox rows are.
  const optionTargets = await page.getByRole('main').getByRole('radio').evaluateAll((nodes) => nodes.map((node) => {
    const hit = (node.closest('label') ?? node).getBoundingClientRect();
    return { name: node.getAttribute('aria-labelledby'), width: hit.width, height: hit.height };
  }));
  expect(optionTargets).toHaveLength(7);
  for (const option of optionTargets) {
    expect(option.height, `option ${option.name} height`).toBeGreaterThanOrEqual(44 - 1 / 64);
    expect(option.width, `option ${option.name} width`).toBeGreaterThanOrEqual(44);
  }

  // Not allowed, read at most: the server keeps exactly that, with a new version and one account audit row.
  await useGroup.getByRole('radio', { name: en['accountAiApps.use.off'], exact: true }).check();
  await maxGroup.getByRole('radio', { name: en['aiApps.access.read'], exact: true }).check();
  const saved = page.waitForResponse((response) => response.request().method() === 'PUT' && new URL(response.url()).pathname === policyPath);
  await page.getByRole('button', { name: en['aiApps.save'], exact: true }).click();
  const savedResponse = await saved;
  expect(savedResponse.status()).toBe(200);
  expect(savedResponse.request().headers()['if-match'], 'the save names the version it was read at').toBe(startEtag);
  await expect(page.getByText(en['accountAiApps.notice.saved'], { exact: true })).toBeVisible();
  await expect(page.locator('[data-account-ai-apps-now]')).toHaveText(en['accountAiApps.now.none']);
  const after = await page.request.get(policyPath);
  expect(await after.json()).toMatchObject({ userId: targetId, enabled: false, maxScopes: ['tendo:read'], effectiveScopes: [] });
  expect(after.headers().etag).not.toBe(startEtag);
  const events = await page.request.get('/api/v1/admin/mcp-policy-events?limit=5');
  expect(events.status()).toBe(200);
  expect((await events.json() as { items: Array<Record<string, unknown>> }).items[0]).toMatchObject({
    policy: 'account', actorUserId: viewer.userId, targetUserId: targetId, enabled: false, scopes: ['tendo:read'],
  });

  // A reload shows what is stored; handing both terms back to the installation stores null for each.
  await page.reload();
  await expect(useGroup.getByRole('radio', { name: en['accountAiApps.use.off'], exact: true })).toBeChecked();
  await useGroup.getByRole('radio', { name: en['accountAiApps.use.default'], exact: true }).check();
  await maxGroup.getByRole('radio', { name: en['accountAiApps.max.default'], exact: true }).check();
  await page.getByRole('button', { name: en['aiApps.save'], exact: true }).click();
  await expect(page.getByText(en['accountAiApps.notice.saved'], { exact: true })).toBeVisible();
  expect(await (await page.request.get(policyPath)).json()).toMatchObject({ enabled: null, maxScopes: null });

  await page.getByRole('link', { name: en['accountAiApps.back'], exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/accounts$/);
}
