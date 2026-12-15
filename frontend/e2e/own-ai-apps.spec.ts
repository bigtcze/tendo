import { expect } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { ownedHouseholdTest, required } from './appPage';

// n33e: a person narrows their own AI apps on Account and puts them back. A dedicated runner-seeded account starts
// with its own settings at the shipped defaults and nothing else reads them; what apps may do also depends on the
// installation policy, which every step that changes it puts back.
const baseURL = required('E2E_BASE_URL');
const ownerLogin = required('E2E_OWN_AI_APPS_OWNER_LOGIN');
const ownerPassword = required('E2E_EXISTING_PASSWORD');

const test = ownedHouseholdTest(baseURL, ownerLogin, ownerPassword);

test('n33e. the owner narrows their own AI apps on Account and puts them back', async ({ page }) => {
  // V5-13 B4b2. The browser's part only: the owner's own settings are a form on Account that saves with the version
  // it read and shows what apps may do afterwards. That the choice narrows every grant is the PostgreSQL tests' and
  // n33d's. Budget: 2 settings saves, far under the 30 per minute.
  const settingsPath = '/api/v1/mcp/settings';
  const start = await page.request.get(settingsPath);
  expect(start.status()).toBe(200);
  const before = await start.json() as { enabled: boolean; scopes: string[] };
  expect(before, 'nothing has narrowed the owner’s own settings yet').toMatchObject({ enabled: true, scopes: ['tendo:read', 'tendo:write'] });
  const startVersion = Number((start.headers().etag ?? '').replaceAll('"', ''));

  await page.goto('/account');
  const section = page.getByRole('region', { name: en['ownAiApps.title'], exact: true });
  await expect(section.locator('[data-own-ai-apps-now]')).toHaveText(en['accountAiApps.now.both']);
  const changeBox = section.getByRole('checkbox', { name: new RegExp(`^${en['aiApps.access.write']}`) });
  await expect(section.getByRole('switch', { name: en['ownAiApps.enabled'], exact: true })).toBeChecked();
  await changeBox.uncheck();
  await section.getByRole('button', { name: en['aiApps.save'], exact: true }).click();
  await expect(section.getByText(en['ownAiApps.notice.saved'], { exact: true })).toBeVisible();
  await expect(section.locator('[data-own-ai-apps-now]')).toHaveText(en['accountAiApps.now.read']);
  await expectNoAxeViolations(page, 'account-own-ai-apps');
  const saved = await page.request.get(settingsPath);
  expect(await saved.json()).toMatchObject({ enabled: true, scopes: ['tendo:read'], effectiveScopes: ['tendo:read'] });
  expect(Number((saved.headers().etag ?? '').replaceAll('"', '')), 'the save bumped the version').toBe(startVersion + 1);

  // Put back from the same form, which now names the version its save answered with.
  await changeBox.check();
  await section.getByRole('button', { name: en['aiApps.save'], exact: true }).click();
  await expect(section.locator('[data-own-ai-apps-now]')).toHaveText(en['accountAiApps.now.both']);
  expect(await (await page.request.get(settingsPath)).json()).toMatchObject({ enabled: true, scopes: ['tendo:read', 'tendo:write'] });
});
