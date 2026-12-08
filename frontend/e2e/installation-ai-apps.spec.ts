import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { en } from '../src/i18n/en';
import { expectNoAxeViolations } from './a11y';
import { applyReadDelay, required, signInSession, trackInFlightApiFetches } from './appPage';
import { pageLedger } from './pageLedger';

// n33: the installation administrator changes the installation's AI apps settings in the Admin center. The
// administrator is the bootstrap owner_e2e, the only account with the installation grant, signed in to a fresh browser
// context whose page is judged by its own exact ledger. The installation policy is shared by every spec that uses AI
// apps, so whatever fails, the starting settings are put back. The suite keeps one worker, so this never runs beside
// the journey's n31 password rotation of owner_e2e or another spec that reads the installation policy.
const baseURL = required('E2E_BASE_URL');
const adminLogin = 'owner_e2e';
const adminPassword = required('E2E_OWNER_PASSWORD');
const policyPath = '/api/v1/admin/mcp-policy';

type StoredPolicy = { body: Record<string, unknown>; etag: string };

async function storedPolicy(page: Page): Promise<StoredPolicy> {
  const response = await page.request.get(policyPath);
  expect(response.status()).toBe(200);
  return { body: await response.json() as Record<string, unknown>, etag: response.headers().etag ?? '' };
}

test('n33. the installation administrator changes the AI apps settings in the Admin center, and the change is stored, audited and listed', async ({ browser }) => {
  // V5-13 B4a1 and B4a3b. Only the browser's part is checked here: the section, the screen, a real save with its
  // version, the save on Recent changes, and a second save that puts the starting settings back. The refusals
  // (stale version, missing version, foreign Origin, MCP bearer tokens) are the backend tests'.
  // The administrator's sign-in may wait up to 75 s for the shared sign-in throttle (signInSession).
  test.setTimeout(120_000);
  let context: BrowserContext | undefined;
  // The step's own failure is reported first; a failed clean-up only when the step itself passed.
  let primaryFailure: unknown;
  let cleanupFailure: unknown;
  try {
    context = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'America/New_York' });
    await applyReadDelay(context);
    const page = await context.newPage();
    await trackInFlightApiFetches(page);
    const ledger = pageLedger(page, 'installation AI apps');
    await signInSession(page.request, baseURL, adminLogin, adminPassword);
    const viewer = await (await page.request.get('/api/v1/session')).json() as { userId: string; instanceAdmin: boolean };
    expect(viewer.instanceAdmin, 'owner_e2e holds the installation grant').toBe(true);
    const before = await storedPolicy(page);
    // Apps are allowed by the server and the installation keeps the shipped defaults.
    expect(before.body).toEqual({ enabled: true, operatorEnabled: true, defaultAccountEnabled: true, defaultMaxScopes: ['tendo:read', 'tendo:write'] });

    // Whatever fails below, the starting settings are put back, so later specs and projects find apps as they were.
    try {
      await saveAndRestoreAiApps(page, before, viewer.userId);
      ledger.assertClean([]);
    } catch (error) { primaryFailure = error; }
    try {
      const now = await storedPolicy(page);
      if (JSON.stringify(now.body) !== JSON.stringify(before.body)) {
        const { enabled, defaultAccountEnabled, defaultMaxScopes } = before.body;
        const restored = await page.request.put(policyPath, {
          headers: { Origin: baseURL, 'If-Match': now.etag }, data: { enabled, defaultAccountEnabled, defaultMaxScopes },
        });
        if (restored.status() !== 200) cleanupFailure = new Error(`Could not restore the AI app settings: ${restored.status()}`);
      }
    } catch (error) { cleanupFailure = error; }
  } catch (error) { primaryFailure ??= error; }
  if (context) await context.close().catch((error: unknown) => { cleanupFailure ??= error; });
  if (primaryFailure) throw primaryFailure;
  if (cleanupFailure) throw cleanupFailure;
});

/** The section, a real save checked against the store and its audit, and the save back. */
async function saveAndRestoreAiApps(page: Page, before: StoredPolicy, viewerId: string) {
  const eventsPath = '/api/v1/admin/mcp-policy-events?limit=5';
  await page.goto('/admin/households');
  const switcher = page.getByRole('navigation', { name: en['admin.sections.label'] });
  await switcher.getByRole('link', { name: en['admin.sections.aiApps'], exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/ai-apps$/);
  await expect(switcher.getByRole('link', { name: en['admin.sections.aiApps'], exact: true })).toHaveAttribute('aria-current', 'page');
  const change = page.getByRole('checkbox', { name: new RegExp(`^${en['aiApps.access.write']}`) });
  await expect(change).toBeChecked();
  await expectNoAxeViolations(page, 'admin-ai-apps');

  // Read only, saved: the server keeps exactly that, with a new version and one audit row naming the administrator.
  await change.uncheck();
  const saved = page.waitForResponse((response) => response.request().method() === 'PUT' && new URL(response.url()).pathname === policyPath);
  await page.getByRole('button', { name: en['aiApps.save'], exact: true }).click();
  const savedResponse = await saved;
  expect(savedResponse.status()).toBe(200);
  expect(savedResponse.request().headers()['if-match'], 'the save names the version it was read at').toBe(before.etag);
  await expect(page.getByText(en['aiApps.notice.saved'], { exact: true })).toBeVisible();
  const after = await storedPolicy(page);
  expect(after.body).toEqual({ ...before.body, defaultMaxScopes: ['tendo:read'] });
  expect(after.etag).not.toBe(before.etag);
  const eventsResponse = await page.request.get(eventsPath);
  expect(eventsResponse.status()).toBe(200);
  const events = await eventsResponse.json() as { items: Array<Record<string, unknown>> };
  expect(events.items[0]).toMatchObject({
    policy: 'installation', actorUserId: viewerId, targetUserId: null,
    enabled: true, defaultAccountEnabled: true, scopes: ['tendo:read'],
  });
  // B4a3b: the save is read back onto Recent changes without a reload, newest first and naming the administrator.
  const recent = page.getByRole('list', { name: en['aiApps.changes.title'], exact: true }).getByRole('listitem');
  const readOnly = en['aiApps.changes.most'].replace('{access}', en['aiApps.changes.access.read']);
  await expect(recent.first()).toContainText(en['aiApps.changes.everyone']);
  await expect(recent.first()).toContainText(readOnly);
  await expect(recent.first()).toContainText(en['aiApps.changes.by'].replace('{login}', adminLogin).replace('{when}', ''));
  await expectNoAxeViolations(page, 'admin-ai-apps-changes');

  // A reload shows what is stored, and putting change back restores the starting settings.
  await page.reload();
  await expect(change).not.toBeChecked();
  await change.check();
  await page.getByRole('button', { name: en['aiApps.save'], exact: true }).click();
  await expect(page.getByText(en['aiApps.notice.saved'], { exact: true })).toBeVisible();
  expect((await storedPolicy(page)).body).toEqual(before.body);
  await expect(recent.first()).toContainText(en['aiApps.changes.most'].replace('{access}', en['aiApps.changes.access.both']));
  await expect(recent.nth(1)).toContainText(readOnly);
}
