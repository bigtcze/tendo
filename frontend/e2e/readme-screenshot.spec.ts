import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { assertInterReady } from './visual/capture';
import { REFERENCE_HOUSEHOLD, REFERENCE_MEMBER_ONLY_TITLES, REFERENCE_OWNER_HOME_COUNTS, REFERENCE_OWNER_HOME_TITLES, REFERENCE_OWNER_LOGIN, seedReferenceFixture } from './referenceFixture';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required; run scripts/e2e-smoke.sh with TENDO_VISUAL_MODE=1`);
  return value;
}

const setupToken = required('E2E_SETUP_TOKEN');
const ownerPassword = required('E2E_OWNER_PASSWORD');

// The README images are compared against the committed files in docs/images (playwright.config.ts maps this project's
// snapshots there). Playwright compares decoded pixels and size, so PNG metadata alone never fails.
const DESKTOP_IMAGE = 'v5-overview.png';
const PHONE_IMAGE = 'v5-overview-phone.png';
const REGENERATE = 'TENDO_VISUAL_MODE=1 TENDO_VISUAL_UPDATE=1 mise exec -- bash scripts/e2e-smoke.sh';
const readmePath = fileURLToPath(new URL('../../README.md', import.meta.url));

function imageMessage(image: string): string {
  return `docs/images/${image} is missing or differs from the Home screen this run captured. If the UI change is intended, regenerate and review the README images in this PR with: ${REGENERATE}`;
}

// Same pinned rendering inputs as the visual suite (e2e/visual/visual.spec.ts): fixed clock, zone, locale and motion.
test.use({ reducedMotion: 'reduce', colorScheme: 'light', locale: 'en-US', timezoneId: 'Europe/Prague' });

/** Clears focus and the pointer so neither shows in the image; the caret is hidden by the assertion itself. */
async function settle(page: Page, label: string) {
  await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); window.scrollTo(0, 0); });
  await page.mouse.move(0, 0);
  await assertInterReady(page, label);
}

test('capture populated README household home screen', async ({ page }) => {
  // Fail closed before the browser run when the README stops referencing the images this check compares.
  const readme = readFileSync(readmePath, 'utf8');
  expect(readme, `README.md must show docs/images/${DESKTOP_IMAGE} as its desktop image`).toContain(`](docs/images/${DESKTOP_IMAGE})`);
  expect(readme, `README.md must show docs/images/${PHONE_IMAGE} as its phone image`).toContain(`src="docs/images/${PHONE_IMAGE}"`);

  await page.clock.install({ time: new Date('2026-05-14T08:00:00Z') });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: en['onboarding.title'] })).toBeVisible();
  await page.locator('#onboarding-timezone').selectOption('Europe/Prague');
  await page.getByLabel(en['onboarding.setupCode'], { exact: true }).fill(setupToken);
  await page.getByLabel(en['onboarding.householdName']).fill(REFERENCE_HOUSEHOLD);
  await page.locator('#onboarding-login').fill(REFERENCE_OWNER_LOGIN);
  await page.locator('#onboarding-password').fill(ownerPassword);
  await page.getByRole('button', { name: en['onboarding.submit'] }).click();
  await expect(page.getByRole('heading', { level: 1, name: en['home.overview'] })).toBeVisible();
  await expect(page.getByRole('button', { name: en['household.menu.label'].replace('{{name}}', REFERENCE_HOUSEHOLD) })).toBeVisible();

  const sessionResponse = await page.request.get('/api/v1/session');
  expect(sessionResponse.status()).toBe(200);
  const { defaultHouseholdId: householdId } = await sessionResponse.json() as { defaultHouseholdId: string };
  expect(householdId).toMatch(/^[0-9a-f-]{36}$/);
  const apiRoot = `/api/v1/households/${householdId}`;
  const fixture = await seedReferenceFixture(page, { householdId, apiRoot, ownerPassword });

  await page.reload();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { level: 1, name: en['home.overview'] })).toBeVisible();
  const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const heading of [en['items.group.needs'], en['items.group.inProgress'], en['items.group.waiting'], en['items.group.upcoming']]) {
    await expect(page.getByRole('heading', { level: 2, name: new RegExp(`^${escapeRegExp(heading)}(\\s|$)`) })).toBeVisible();
  }
  // The owner's Overview holds only own and unassigned items: Anna's four tasks are not on it (issue #940).
  for (const title of REFERENCE_OWNER_HOME_TITLES) {
    await expect(page.getByText(title, { exact: true })).toBeVisible();
  }
  for (const title of REFERENCE_MEMBER_ONLY_TITLES) {
    await expect(page.getByText(title, { exact: true })).toHaveCount(0);
  }
  expect(fixture.items.map((item) => item.title)).toEqual(expect.arrayContaining([...REFERENCE_OWNER_HOME_TITLES, ...REFERENCE_MEMBER_ONLY_TITLES]));
  // Each group states its status once and carries its own count on the heading line.
  const countLabel = (count: number) => (count === 1 ? en['items.group.count_one'] : en['items.group.count_other']).replace('{{count}}', String(count));
  await expect(page.getByRole('main').getByRole('heading', { level: 2 })).toHaveText([
    `${en['items.group.needs']} ${countLabel(REFERENCE_OWNER_HOME_COUNTS.needsAttention)}`,
    `${en['items.group.inProgress']} ${countLabel(REFERENCE_OWNER_HOME_COUNTS.inProgress)}`,
    `${en['items.group.waiting']} ${countLabel(REFERENCE_OWNER_HOME_COUNTS.waiting)}`,
    `${en['items.group.upcoming']} ${countLabel(REFERENCE_OWNER_HOME_COUNTS.upcoming)}`,
  ]);
  // Rows keep the real subject pill, attention date and responsible member as separate readable facts. Every row on
  // the owner's Home is the owner's own or unassigned, so the responsible lines are "Assigned to you" or absent.
  const main = page.getByRole('main');
  await expect(main.getByText(en['items.responsible.you']).first()).toBeVisible();
  await expect(main.getByText(en['items.responsible.read'].replace('{{name}}', 'anna_novak'))).toHaveCount(0);

  await settle(page, 'README desktop Home');
  // Soft: a stale desktop image must not hide a stale phone image, so one run reports both.
  await expect.soft(page, imageMessage(DESKTOP_IMAGE)).toHaveScreenshot(DESKTOP_IMAGE, {
    animations: 'disabled', caret: 'hide', fullPage: true, maxDiffPixels: 0,
  });

  // Phone companion image: the first screen a household member sees on a phone, next to the desktop path.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(390);
  await expect(page.getByRole('navigation', { name: en['nav.label'] })).toBeVisible();
  await expect(page.getByText('Give Rex his flea treatment', { exact: true })).toBeVisible();
  await settle(page, 'README phone Home');
  await expect.soft(page, imageMessage(PHONE_IMAGE)).toHaveScreenshot(PHONE_IMAGE, {
    animations: 'disabled', caret: 'hide', maxDiffPixels: 0,
  });
});
