import { expect } from '@playwright/test';
import { en } from '../src/i18n/en';
import { addItem, group, ownedHouseholdTest, required, row, waitForSettledHome } from './appPage';
import { addDays, addYearsClamped, pragueDate, serverCompletions, serverItem, yearlyAnchor } from './itemsApi';

// n2 and n3b: fixed versus fluid cadence after a late and an early Done on Home. This spec owns a runner-seeded
// household and owner (scripts/e2e_db_fixtures.py); each test adds its own items through the visible add form, files
// them under the seeded owner's linked person (name = login) and reads them back through that owner's API session.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const e2eClockNow = required('E2E_CLOCK_NOW');
const householdId = required('E2E_CADENCE_HOUSEHOLD_ID');
const cadenceLogin = required('E2E_CADENCE_OWNER_LOGIN');
const cadenceHouseholdName = `${cadenceLogin} household`;
// Household today in Europe/Prague, derived from the server's deterministic test business clock.
const today = pragueDate(e2eClockNow);

const test = ownedHouseholdTest(baseURL, cadenceLogin, existingAccountPassword);

test('n2. a fixed yearly item (Repeat on, Fluid off) completed late keeps its planned date', async ({ page }) => {
  const title = 'Service the boiler';
  const anchor = yearlyAnchor(today);
  await page.goto('/');
  await waitForSettledHome(page, cadenceHouseholdName);
  await addItem(page, { title, subject: cadenceLogin, attentionOn: anchor, repeat: { value: '1', unit: 'year', fluid: false } });
  await expect(group(page, en['items.group.needs']).getByRole('listitem').filter({ hasText: title })).toBeVisible();
  const before = await serverItem(page.request, householdId, title);
  expect(before).toMatchObject({ attentionOn: anchor, recurrence: { intervalValue: 1, intervalUnit: 'year', mode: 'fixed' } });

  await row(page, title).getByRole('button', { name: en['items.done'] }).click();
  await expect(page.getByRole('status').filter({ hasText: title })).toContainText('Next time:');
  const [receipt] = await serverCompletions(page.request, householdId, before.id);
  // First anchor-aligned date strictly after the completion day, never completion + 1 year.
  let expected = anchor;
  while (expected <= receipt.completedOn) expected = addYearsClamped(anchor, Number(expected.slice(0, 4)) - Number(anchor.slice(0, 4)) + 1);
  expect(expected.slice(5)).toBe(anchor.slice(5));
  expect(expected).not.toBe(addYearsClamped(receipt.completedOn, 1));
  expect(receipt).toMatchObject({ cycleAttentionOn: anchor, nextAttentionOn: expected, completedOn: today });
  const after = await serverItem(page.request, householdId, title);
  expect(after).toMatchObject({ attentionOn: expected, attention: 'upcoming', done: false, lastCompletedOn: today });
  await expect(group(page, en['items.group.upcoming']).getByRole('listitem').filter({ hasText: title })).toBeVisible();
});

test('n3b. early completion preserves fixed cadence and shifts fluid cadence; undo restores the fluid anchor', async ({ page }) => {
  // Three days ahead (not one full interval) so fixed next, fluid next and the undone anchor are all distinct dates.
  const anchor = addDays(today, 3);
  const fixedTitle = 'Check the emergency kit';
  const fluidTitle = 'Water the seedlings early';
  const upcomingRow = (title: string) => group(page, en['items.group.upcoming']).getByRole('listitem').filter({ hasText: title });
  await page.goto('/');
  await waitForSettledHome(page, cadenceHouseholdName);

  await addItem(page, { title: fixedTitle, subject: cadenceLogin, attentionOn: anchor, repeat: { value: '1', unit: 'week', fluid: false } });
  await expect(upcomingRow(fixedTitle)).toBeVisible();
  const fixedBefore = await serverItem(page.request, householdId, fixedTitle);
  expect(fixedBefore).toMatchObject({ attentionOn: anchor, attention: 'upcoming', recurrence: { intervalValue: 1, intervalUnit: 'week', mode: 'fixed' } });

  // Upcoming rows expose the same Done action, allowing an explicitly early completion.
  await expect(upcomingRow(fixedTitle).getByRole('button', { name: en['items.done'] })).toBeVisible();
  await upcomingRow(fixedTitle).getByRole('button', { name: en['items.done'] }).click();
  await expect(page.getByRole('status').filter({ hasText: fixedTitle })).toContainText('Next time:');
  const fixedReceipt = (await serverCompletions(page.request, householdId, fixedBefore.id))[0]!;
  const fixedNext = addDays(anchor, 7);
  expect(fixedReceipt).toMatchObject({ cycleAttentionOn: anchor, nextAttentionOn: fixedNext, completedOn: today, undoneAt: null });
  expect(fixedNext > today).toBe(true);
  expect(await serverItem(page.request, householdId, fixedTitle)).toMatchObject({ attentionOn: fixedNext, attention: 'upcoming', lastCompletedOn: today });
  await expect(upcomingRow(fixedTitle)).toBeVisible();

  await addItem(page, { title: fluidTitle, subject: cadenceLogin, attentionOn: anchor, repeat: { value: '1', unit: 'week', fluid: true } });
  await expect(upcomingRow(fluidTitle)).toBeVisible();
  const fluidBefore = await serverItem(page.request, householdId, fluidTitle);
  expect(fluidBefore).toMatchObject({ attentionOn: anchor, attention: 'upcoming', recurrence: { intervalValue: 1, intervalUnit: 'week', mode: 'after_completion' } });
  await expect(upcomingRow(fluidTitle).getByRole('button', { name: en['items.done'] })).toBeVisible();
  await upcomingRow(fluidTitle).getByRole('button', { name: en['items.done'] }).click();
  await expect(page.getByRole('status').filter({ hasText: fluidTitle })).toContainText('Next time:');

  const fluidReceipt = (await serverCompletions(page.request, householdId, fluidBefore.id))[0]!;
  const fluidNext = addDays(today, 7);
  expect(fluidNext < fixedNext && fluidNext !== anchor).toBe(true);
  expect(fluidReceipt).toMatchObject({ cycleAttentionOn: anchor, nextAttentionOn: fluidNext, completedOn: today, undoneAt: null });
  expect(await serverItem(page.request, householdId, fluidTitle)).toMatchObject({ attentionOn: fluidNext, attention: 'upcoming', lastCompletedOn: today });
  await expect(upcomingRow(fluidTitle)).toBeVisible();

  await page.getByRole('button', { name: en['items.undo'] }).click();
  await expect.poll(async () => (await serverCompletions(page.request, householdId, fluidBefore.id))[0]?.undoneAt ?? null).not.toBeNull();
  expect(await serverItem(page.request, householdId, fluidTitle)).toMatchObject({ attentionOn: anchor, attention: 'upcoming', lastCompletedOn: null, done: false });
  await expect(upcomingRow(fluidTitle)).toBeVisible();
  const fluidHistory = await serverCompletions(page.request, householdId, fluidBefore.id);
  expect(fluidHistory).toHaveLength(1);
  expect(fluidHistory[0]).toMatchObject({ cycleAttentionOn: anchor, nextAttentionOn: fluidNext, undoneAt: expect.any(String) });
});
