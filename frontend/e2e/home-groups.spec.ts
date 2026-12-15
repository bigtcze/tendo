import { expect } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { accountMenu, accountMenuName, accountSignOutName, expectNoOverlap, group, householdSelector, ownedHouseholdTest, required, waitForSettledHome } from './appPage';
import { waitForSettledAnimations } from './motion';

// n11: Home groups carry complete server counts in their headings and page each group on its own (Show more, then
// See all in All items), a Done/Undo deep in a long group keeps scroll and focus clear of the notice, and the header
// panels stay inside the narrowest phones. This spec owns a runner-seeded household and owner
// (scripts/e2e_db_fixtures.py); the test seeds its own 123 items through that owner's API session, so every count it
// reads is exactly what it created.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const householdId = required('E2E_GROUPS_HOUSEHOLD_ID');
const groupsLogin = required('E2E_GROUPS_OWNER_LOGIN');
const groupsHouseholdName = `${groupsLogin} household`;

const test = ownedHouseholdTest(baseURL, groupsLogin, existingAccountPassword);

test('n11. home groups use complete server counts and per-group pagination', async ({ page }) => {
  const homeRequests: string[] = [];
  const requestListener = (req: import('@playwright/test').Request) => {
    if (req.url().includes(`/api/v1/households/${householdId}/items`)) homeRequests.push(`${req.method()} ${new URL(req.url()).pathname}`);
  };
  await page.goto('/');
  await waitForSettledHome(page, groupsHouseholdName);
  const subjectResponse = await page.request.post(`/api/v1/households/${householdId}/subjects`, { headers: { Origin: baseURL, 'Idempotency-Key': 'e2e-n11-subject' }, data: { name: 'Slice six subject', type: 'custom' } });
  expect(subjectResponse.status()).toBe(201);
  const subjectId = (await subjectResponse.json() as { id: string }).id;
  for (let index = 0; index < 120; index++) {
    const response = await page.request.post(`/api/v1/households/${householdId}/items`, { headers: { Origin: baseURL, 'Idempotency-Key': `e2e-n11-future-${index}` }, data: { title: `Slice six future ${index}`, subjectId, attentionOn: '2027-01-01', recurrence: null } });
    expect(response.status()).toBe(201);
  }
  for (let index = 0; index < 3; index++) {
    const response = await page.request.post(`/api/v1/households/${householdId}/items`, { headers: { Origin: baseURL, 'Idempotency-Key': `e2e-n11-needs-${index}` }, data: { title: `Slice six needs ${index}`, subjectId, recurrence: null } });
    expect(response.status()).toBe(201);
  }
  const summaryResponse = await page.request.get(`/api/v1/households/${householdId}/items/summary`);
  expect(summaryResponse.status()).toBe(200);
  const counts = await summaryResponse.json() as { needsAttention: number; inProgress: number; waiting: number; upcoming: number; paused: number };
  // The household is this test's own, so its counts are exactly what it seeded: no other test's items can move them.
  expect(counts).toMatchObject({ needsAttention: 3, inProgress: 0, waiting: 0, upcoming: 120, paused: 0 });
  page.on('request', requestListener);
  await page.goto('/');
  await waitForSettledHome(page, groupsHouseholdName);
  const needs = group(page, en['items.group.needs']);
  for (let index = 0; index < 3; index++) await expect(needs.getByRole('listitem').filter({ hasText: `Slice six needs ${index}` })).toBeVisible();
  const upcoming = group(page, en['items.group.upcoming']);
  const heading = upcoming.getByRole('heading', { level: 2 });
  await expect(heading).toContainText(String(counts.upcoming));
  // One heading per populated group, each carrying its complete server count; status is never repeated per row.
  const groupHeadings = page.getByRole('main').getByRole('heading', { level: 2 });
  await expect(groupHeadings).toHaveCount([counts.needsAttention, counts.inProgress, counts.waiting, counts.upcoming, counts.paused].filter(count => count > 0).length);
  // N6: each count is part of its heading's accessible name, not a badge a screen reader has to guess at.
  const countLabel = (count: number) => (count === 1 ? en['items.group.count_one'] : en['items.group.count_other']).replace('{{count}}', String(count));
  for (const [name, count] of [
    [en['items.group.needs'], counts.needsAttention],
    [en['items.group.inProgress'], counts.inProgress],
    [en['items.group.waiting'], counts.waiting],
    [en['items.group.upcoming'], counts.upcoming],
    [en['items.group.paused'], counts.paused],
  ] as const) {
    if (!count) continue;
    await expect(page.getByRole('main').getByRole('heading', { level: 2, name: `${name} ${countLabel(count)}` })).toBeVisible();
  }
  await expectNoAxeViolations(page, 'home-groups');
  // S1: the row is as tall as its two reading lines, and the 44 px target comes from the row itself.
  const sampleRow = upcoming.getByRole('listitem').first();
  await waitForSettledAnimations(page);
  const desktopRowHeight = await sampleRow.evaluate((node) => node.getBoundingClientRect().height);
  console.info(`home-groups-row-height width=1280 height=${desktopRowHeight}`);
  expect(desktopRowHeight, 'Home row height at 1280').toBeGreaterThanOrEqual(44);
  expect(desktopRowHeight, 'Home row height at 1280').toBeLessThanOrEqual(72);
  const initialItems = await upcoming.getByRole('listitem').count();
  expect(initialItems).toBe(Math.min(25, counts.upcoming));
  expect(homeRequests.length).toBeLessThanOrEqual(6);
  const noticeCard = page.locator('[data-items-notice]');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 740 });
    const lastRow = upcoming.getByRole('listitem').last();
    const lastTitle = (await lastRow.locator('[data-item-title]').textContent())!;
    await lastRow.scrollIntoViewIfNeeded();
    await lastRow.getByRole('button', { name: en['items.done'] }).focus();
    const scrolled = await page.evaluate(() => window.scrollY);
    expect(scrolled, `a row below the fold is focused at ${width}px`).toBeGreaterThan(0);
    await page.keyboard.press('Enter');
    await expect(noticeCard).toBeVisible();
    await expect(noticeCard).toContainText(lastTitle);
    // The card is a viewport surface, not part of the scrolled page: hundreds of rows below the top it still
    // sits inside the viewport and clear of the fixed bar. A transformed ancestor would scroll it away.
    const cardBox = (await noticeCard.boundingBox())!;
    expect(cardBox.y, `notice stays inside the viewport at ${width}px`).toBeGreaterThanOrEqual(0);
    expect(cardBox.y + cardBox.height, `notice stays above the fixed bar at ${width}px`).toBeLessThanOrEqual(740);
    // S2: the notice takes focus to announce the outcome, and it is fixed, so focusing it must not carry the page
    // anywhere: the reader keeps the rows they were working in. One row height is the whole tolerance — the
    // completed row has just left the list.
    await expect(noticeCard).toBeFocused();
    const afterDone = await page.evaluate(() => window.scrollY);
    expect(Math.abs(afterDone - scrolled), `scroll position is kept after Done at ${width}px`).toBeLessThanOrEqual(100);
    // B2: focusing a Done keeps it entirely above the notice, and the notice itself takes pointer events, so
    // nothing under its text can be pressed by accident. A row is parked in the viewport's last 40 px first (the
    // group's last row cannot go there: its own footer follows it), so a focused control that no longer reserves
    // the notice's clearance would visibly land under the card instead of the check passing from mid-screen.
    const parkedDone = upcoming.getByRole('listitem').nth(4).getByRole('button', { name: en['items.done'] });
    await parkedDone.evaluate((node) => {
      const box = node.getBoundingClientRect();
      window.scrollBy(0, box.bottom - (window.innerHeight - 40));
    });
    const parked = await parkedDone.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const notice = document.querySelector('[data-items-notice]')!.getBoundingClientRect();
      return { bottom: box.bottom, viewport: window.innerHeight, noticeTop: notice.top };
    });
    expect(parked.bottom, `the Done to focus really sits in the viewport's last 100 px at ${width}px`).toBeGreaterThan(parked.viewport - 100);
    expect(parked.bottom, `that Done starts inside the notice's band at ${width}px`).toBeGreaterThan(parked.noticeTop);
    await parkedDone.focus();
    await expectNoOverlap(noticeCard, parkedDone, `focused Done and notice at ${width}px`);
    // The margin the focused control reserves is the clearance the notice publishes, not an arbitrary value.
    const clearance = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--notice-clearance')) || 0);
    const reservedMargin = await parkedDone.evaluate((node) => Number.parseFloat(getComputedStyle(node).scrollMarginBottom) || 0);
    expect(clearance, `the shown notice publishes its clearance at ${width}px`).toBeGreaterThan(0);
    expect(reservedMargin, `a focused Done reserves the notice's clearance at ${width}px`).toBeGreaterThanOrEqual(clearance);
    expect(await noticeCard.evaluate((node) => getComputedStyle(node).pointerEvents)).toBe('auto');
    // Undo returns the row and the server count, so the pagination assertions below stay exact.
    await page.getByRole('button', { name: en['items.undo'] }).click();
    await expect(upcoming.getByRole('listitem').filter({ hasText: lastTitle })).toBeVisible();
    await expect.poll(async () => {
      const response = await page.request.get(`/api/v1/households/${householdId}/items/summary`);
      expect(response.status()).toBe(200);
      return ((await response.json()) as { upcoming: number }).upcoming;
    }, `undo restores the upcoming count at ${width}px`).toBe(counts.upcoming);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 740 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `no horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
    // N8: the household panel is clamped inside the viewport at the narrowest phone, never cut off by it.
    const householdTrigger = page.getByRole('banner').getByRole('button', { name: householdSelector(groupsHouseholdName) });
    await householdTrigger.click();
    const panel = page.getByRole('banner').getByRole('group', { name: householdSelector(groupsHouseholdName) });
    await expect(panel).toBeVisible();
    const panelBox = (await panel.boundingBox())!;
    console.info(`home-groups-household-panel width=${width} left=${panelBox.x} right=${panelBox.x + panelBox.width}`);
    expect(panelBox.x, `household panel left edge at ${width}px`).toBeGreaterThanOrEqual(0);
    expect(panelBox.x + panelBox.width, `household panel right edge at ${width}px`).toBeLessThanOrEqual(width + 0.5);
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    // The account menu shares the phone clamp: its panel hangs from the header's own insets, never off-screen.
    await accountMenu(page).click();
    const accountPanel = page.getByRole('banner').getByRole('group', { name: accountMenuName });
    await expect(accountPanel.getByRole('button', { name: accountSignOutName })).toBeVisible();
    const accountBox = (await accountPanel.boundingBox())!;
    console.info(`home-groups-account-panel width=${width} left=${accountBox.x} right=${accountBox.x + accountBox.width}`);
    expect(accountBox.x, `account panel left edge at ${width}px`).toBeGreaterThanOrEqual(0);
    expect(accountBox.x + accountBox.width, `account panel right edge at ${width}px`).toBeLessThanOrEqual(width + 0.5);
    await page.keyboard.press('Escape');
    await expect(accountPanel).toBeHidden();
  }
  const more = upcoming.locator('[data-group-more="upcoming"]');
  await more.focus();
  const beforePageRequestCount = homeRequests.filter((entry) => entry.startsWith('GET ') && entry.endsWith('/items')).length;
  await page.keyboard.press('Enter');
  await expect(upcoming.getByRole('listitem')).toHaveCount(Math.min(50, counts.upcoming));
  await expect(more).toHaveAttribute('aria-disabled', 'false');
  await expect(more).toBeFocused();
  expect(homeRequests.filter((entry) => entry.startsWith('GET ') && entry.endsWith('/items')).length - beforePageRequestCount).toBe(1);
  while (await more.count()) {
    const before = await upcoming.getByRole('listitem').count();
    await page.keyboard.press('Enter');
    await expect(upcoming.getByRole('listitem')).toHaveCount(Math.min(100, before + 25));
    if (await more.count()) await expect(more).toHaveAttribute('aria-disabled', 'false');
  }
  await expect(upcoming.getByRole('listitem')).toHaveCount(100);
  const seeAll = upcoming.locator('[data-group-all="upcoming"]');
  await expect(seeAll).toHaveText(`See all ${counts.upcoming} in All items`);
  await expect(seeAll).toBeFocused();
  await seeAll.click();
  await expect(page).toHaveURL('/items?status=upcoming');
  await expect(page.getByRole('main').getByLabel('Show')).toHaveValue('upcoming');
  await expect(page.getByRole('main')).toContainText(`Showing 1–25 of ${counts.upcoming}`);
});
