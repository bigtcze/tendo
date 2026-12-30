import { expect, type Locator, type Page } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { ownedHouseholdTest, required } from './appPage';

// n33e: a household administrator sets what members' AI apps may do on Members, and the same person overrides it
// for themselves on Account. A dedicated runner-seeded account and its own household start with nothing chosen and
// nothing else reads them; the installation defaults are only read here.
const baseURL = required('E2E_BASE_URL');
const ownerLogin = required('E2E_OWN_AI_APPS_OWNER_LOGIN');
const ownerPassword = required('E2E_EXISTING_PASSWORD');

const test = ownedHouseholdTest(baseURL, ownerLogin, ownerPassword);

/** `account` is the instance level as the Account screen words it: the default for this account, which an override may set. */
const status = (effective: 'allowed' | 'denied', source: 'instance' | 'account' | 'household' | 'personal') =>
  `${en[`aiApps.permission.${effective}`]} ${source === 'account' ? en['ownAiApps.source.instance'] : en[`aiApps.permission.source.${source}`]}`;
const permission = (section: Locator, key: 'read' | 'write') => {
  const group = section.getByRole('group', { name: en[`aiApps.access.${key}`], exact: true });
  return {
    now: group.locator('[data-permission-now]'),
    choice: (value: 'inherit' | 'allow' | 'deny') => group.getByRole('radio', { name: en[`aiApps.permission.${value}`], exact: true }),
  };
};

/** At 320px nothing scrolls sideways, and every option's pressed area is its whole row, at least 44px tall. */
async function expectNarrowLayout(page: Page, section: Locator) {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  const heights = await section.getByRole('radio').evaluateAll((nodes) => nodes.map((node) => node.closest('label')!.getBoundingClientRect().height));
  expect(heights).toHaveLength(6);
  for (const height of heights) expect(height).toBeGreaterThanOrEqual(44 - 1 / 64);
  await page.setViewportSize(size);
}

test('n33e. a household setting applies on Account until the person overrides it, and both can be cleared', async ({ page }) => {
  // The browser's part only: two forms that save with the version they read and show what applies and who decides it.
  // How the levels resolve for grants and tools is the PostgreSQL tests'. Budget: 4 saves, under the 30 per minute.
  const session = await (await page.request.get('/api/v1/session')).json() as { defaultHouseholdId: string };
  const householdPath = `/api/v1/households/${session.defaultHouseholdId}/mcp-permissions`;
  const personalPath = `/api/v1/mcp/permissions?householdId=${session.defaultHouseholdId}`;
  const household = await (await page.request.get(`/api/v1/households/${session.defaultHouseholdId}`)).json() as { name: string };
  const stored = async (path: string) => {
    const response = await page.request.get(path);
    expect(response.status()).toBe(200);
    return { body: await response.json() as unknown, version: Number((response.headers().etag ?? '').replaceAll('"', '')) };
  };
  const start = await stored(householdPath);
  expect(start.body, 'the household has set nothing yet').toMatchObject({ read: { value: 'inherit' }, write: { value: 'inherit' } });
  expect((await stored(personalPath)).body, 'the owner has chosen nothing yet').toMatchObject({
    available: true, read: { personal: 'inherit', effective: 'allow' }, write: { personal: 'inherit', effective: 'allow' },
  });

  // The household denies Read. The page's notice host says so and takes focus.
  await page.goto('/members');
  const forHousehold = page.getByRole('region', { name: en['aiApps.title'], exact: true });
  const saveHousehold = async () => {
    await forHousehold.getByRole('button', { name: en['aiApps.save'], exact: true }).click();
    const notice = page.getByRole('main').getByRole('status').filter({ hasText: en['householdAiApps.notice.saved'] });
    await expect(notice).toBeFocused();
  };
  await expect(permission(forHousehold, 'read').now).toHaveText(status('allowed', 'instance'));
  await permission(forHousehold, 'read').choice('deny').check();
  await saveHousehold();
  await expect(permission(forHousehold, 'read').now).toHaveText(status('denied', 'household'));
  const denied = await stored(householdPath);
  expect(denied.body).toMatchObject({ read: { value: 'deny', effective: 'deny' }, write: { value: 'inherit' } });
  expect(denied.version, 'the save bumped the version').toBe(start.version + 1);
  await expectNoAxeViolations(page, 'members-household-ai-apps');
  await expectNarrowLayout(page, forHousehold);

  // Account follows the household, and the person's own Allow beats it.
  await page.goto('/account');
  const own = page.getByRole('region', { name: en['ownAiApps.title'], exact: true });
  const saveOwn = async () => {
    await own.getByRole('button', { name: en['aiApps.save'], exact: true }).click();
    await expect(own.getByRole('status').filter({ hasText: en['ownAiApps.notice.saved'] })).toBeVisible();
  };
  await expect(own.getByText(en['ownAiApps.household'].replace('{{household}}', household.name), { exact: true })).toBeVisible();
  await expect(permission(own, 'read').now).toHaveText(status('denied', 'household'));
  await expect(permission(own, 'write').now).toHaveText(status('allowed', 'account'));
  await permission(own, 'read').choice('allow').check();
  await saveOwn();
  await expect(permission(own, 'read').now).toHaveText(status('allowed', 'personal'));
  expect((await stored(personalPath)).body).toMatchObject({ read: { personal: 'allow', effective: 'allow', source: 'personal' } });
  await expectNoAxeViolations(page, 'account-own-ai-apps');
  await expectNarrowLayout(page, own);

  // Clearing the own value returns to the household's, and clearing that returns to the installation's.
  await permission(own, 'read').choice('inherit').check();
  await saveOwn();
  await expect(permission(own, 'read').now).toHaveText(status('denied', 'household'));
  await page.goto('/members');
  await permission(forHousehold, 'read').choice('inherit').check();
  await saveHousehold();
  await expect(permission(forHousehold, 'read').now).toHaveText(status('allowed', 'instance'));
  expect((await stored(householdPath)).body).toMatchObject({ read: { value: 'inherit', effective: 'allow' } });
});
