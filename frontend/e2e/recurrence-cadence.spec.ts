import { expect } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { addItem, escapeRegExp, expectNoOverlap, group, homeHeadings, ownedHouseholdTest, required, row, waitForSettledHome } from './appPage';
import { addDays, addYearsClamped, pragueDate, serverCompletions, serverItem, yearlyAnchor } from './itemsApi';

// n1: a one-off item (Repeat off) through Done, Undo and Done again on Home, with its notice clear of the bottom bar.
// n2, n3 and n3b: fixed versus fluid cadence after a late and an early Done on Home, with Undo for n3 and n3b. n30: month-end and leap-day fixed
// cadence through Done and Undo on Home and item detail. n6: a previous completion entered on the add form
// initializes fixed and fluid cycles, their history and Undo, and an upcoming cycle. This spec owns a runner-seeded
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

test('n1. a one-off item with Repeat off completes, leaves the active list, keeps history, and undo brings it back', async ({ page }) => {
  const title = 'Book dental check';
  await page.goto('/');
  await waitForSettledHome(page, cadenceHouseholdName);
  try {
    for (const viewport of [
      { width: 360, height: 740 },
      { width: 768, height: 1024 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(viewport);
      await page.getByRole('button', { name: en['items.add'], exact: true }).click();
      await expect(page.getByRole('form', { name: en['items.add.formLabel'] })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `${viewport.width}px horizontal overflow with the item form open`).toBeLessThanOrEqual(0);
      await page.getByRole('dialog').locator('header button[aria-label="Close"]').click();
    }
  } finally {
    await page.setViewportSize({ width: 1280, height: 720 });
  }

  await addItem(page, { title, subject: cadenceLogin });
  await expect(group(page, en['items.group.needs']).getByRole('listitem').filter({ hasText: title })).toBeVisible();
  const created = await serverItem(page.request, householdId, title);
  expect(created).toMatchObject({ recurrence: null, attentionOn: null, attention: 'needs_attention', done: false });

  await row(page, title).getByRole('button', { name: en['items.done'] }).click();
  await expect(page.getByRole('status').filter({ hasText: en['items.notice.done'].replace('{{title}}', title) })).toBeVisible();
  await expect(row(page, title)).toHaveCount(0);
  // B1: below lg the bottom bar is fixed, so the notice must sit above it instead of painting over tabs the user
  // cannot see (and clicking through to them).
  const noticeCard = page.locator('[data-items-notice]');
  const householdNav = page.getByRole('navigation', { name: en['nav.label'] });
  for (const [width, height] of [[768, 1024], [390, 740]] as const) {
    await page.setViewportSize({ width, height });
    await expect(noticeCard).toBeVisible();
    await expectNoOverlap(noticeCard, householdNav, `completion notice and bottom bar at ${width}px`);
    // It stays out of the page flow: only the positioning wrapper is fixed, the card is measured inside it.
    expect(await noticeCard.evaluate((node) => getComputedStyle(node.parentElement!).position)).toBe('fixed');
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  const done = await serverItem(page.request, householdId, title, true);
  expect(done.done).toBe(true);
  const history = await serverCompletions(page.request, householdId, done.id);
  expect(history).toHaveLength(1);
  expect(history[0]).toMatchObject({ nextAttentionOn: null, recurrence: null, undoneAt: null, completedOn: today });
  expect(done.lastCompletedOn).toBe(today);

  await page.getByRole('button', { name: en['items.undo'] }).click();
  await expect(row(page, title)).toBeVisible();
  const restored = await serverItem(page.request, householdId, title);
  expect(restored).toMatchObject({ done: false, lastCompletedOn: null, attentionOn: null });
  const afterUndo = await serverCompletions(page.request, householdId, done.id);
  expect(afterUndo).toHaveLength(1);
  expect(afterUndo[0].undoneAt).not.toBeNull();

  await row(page, title).getByRole('button', { name: en['items.done'] }).click();
  await expect(row(page, title)).toHaveCount(0);
  const completedAgain = await serverItem(page.request, householdId, title, true);
  expect(completedAgain).toMatchObject({ done: true, lastCompletedOn: today });
  const secondHistory = await serverCompletions(page.request, householdId, done.id);
  expect(secondHistory).toHaveLength(2);
  expect(secondHistory[1]).toMatchObject({ completedOn: today });
});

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

test('n3. a fluid weekly item (Repeat on, Fluid on) completed late counts from the completion day; undo restores it', async ({ page }) => {
  const title = 'Water the plants';
  // A weekly anchor well over a week in the past, so the completion is late and the fluid next date never falls on
  // the anchor's weekday.
  const anchor = addDays(today, -(7 * 60 + 3));
  await page.goto('/');
  await waitForSettledHome(page, cadenceHouseholdName);
  await addItem(page, { title, subject: cadenceLogin, attentionOn: anchor, repeat: { value: '1', unit: 'week', fluid: true } });
  const before = await serverItem(page.request, householdId, title);
  expect(before.recurrence).toEqual({ intervalValue: 1, intervalUnit: 'week', mode: 'after_completion' });

  await row(page, title).getByRole('button', { name: en['items.done'] }).click();
  await expect(page.getByRole('status').filter({ hasText: title })).toContainText('Next time:');
  const [receipt] = await serverCompletions(page.request, householdId, before.id);
  const expected = addDays(receipt.completedOn, 7);
  // A fixed weekly cadence would land on the anchor's weekday, which is never the completion's weekday here.
  const fixedDays = (Date.parse(expected) - Date.parse(anchor)) / 86_400_000;
  expect(fixedDays % 7).not.toBe(0);
  expect(receipt).toMatchObject({ cycleAttentionOn: anchor, nextAttentionOn: expected, completedOn: today });
  expect(await serverItem(page.request, householdId, title)).toMatchObject({ attentionOn: expected, attention: 'upcoming' });
  await expect(group(page, en['items.group.upcoming']).getByRole('listitem').filter({ hasText: title })).toBeVisible();

  await page.getByRole('button', { name: en['items.undo'] }).click();
  await expect(group(page, en['items.group.needs']).getByRole('listitem').filter({ hasText: title })).toBeVisible();
  expect(await serverItem(page.request, householdId, title)).toMatchObject({ attentionOn: anchor, attention: 'needs_attention', lastCompletedOn: null });
  const history = await serverCompletions(page.request, householdId, before.id);
  expect(history).toHaveLength(1);
  expect(history[0].undoneAt).not.toBeNull();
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

test('n30. month-end and leap-day fixed cadence: Done/Undo show and persist the exact next date and restore the anchor', async ({ page }) => {
  test.setTimeout(120_000);
  // Independent date oracle: the expected strings are formatted here with Intl's "medium" date style, exactly the
  // style the UI renders, joined by no-break spaces the way every date is drawn. Nothing is imported from the code
  // under test; only the locale templates below are shared. A "Next time:" substring check would not prove which
  // date the household actually sees.
  const medium = (value: string) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' })
    .format(new Date(`${value}T00:00:00Z`)).replace(/\s/g, '\u00a0');
  const doneNotice = (title: string, next: string) => en['items.notice.doneNext'].replace('{{title}}', title).replace('{{date}}', medium(next));
  // The attention fact states one bare date under a visible term; the assertion pins the date, not a sentence.
  const attentionFact = (value: string) => expect(page.locator('[data-item-fact="attention"]')).toContainText(medium(value));
  // A history row is three stacked paragraphs, so its raw text content is the three lines with no separator between
  // them (regex matching sees the raw U+00A0 of the no-break date unit, unlike string matching which normalizes it).
  const historyRow = (doneKey: 'itemDetail.historyDone' | 'itemDetail.historyUndone', done: string, planned: string, next: string) => new RegExp(
    `^${escapeRegExp(en[doneKey].replace('{{date}}', medium(done)))}\\s*`
    + `${escapeRegExp(en['itemDetail.historyPlanned'].replace('{{date}}', medium(planned)))}\\s*`
    + `${escapeRegExp(en['itemDetail.historyNext'].replace('{{date}}', medium(next)))}$`,
  );
  const main = page.getByRole('main');
  // The home notice region also holds Undo and Dismiss, so the sentence is asserted on the notice's own paragraph,
  // where it is the element's entire text.
  const homeNotice = (title: string, next: string) => expect(
    main.getByRole('status').filter({ hasText: title }).getByRole('paragraph'),
  ).toHaveText(doneNotice(title, next));

  await page.goto('/');
  await waitForSettledHome(page, cadenceHouseholdName);

  // 1. A fixed monthly item anchored on the 31st, completed early on 15 January: the clamped February occurrence.
  const monthlyTitle = 'Rotate the pantry stock';
  await addItem(page, { title: monthlyTitle, subject: cadenceLogin, attentionOn: '2026-01-31', repeat: { value: '1', unit: 'month', fluid: false } });
  await expect(group(page, en['items.group.upcoming']).getByRole('listitem').filter({ hasText: monthlyTitle })).toBeVisible();
  const monthly = await serverItem(page.request, householdId, monthlyTitle);
  expect(monthly).toMatchObject({ attentionOn: '2026-01-31', recurrence: { intervalValue: 1, intervalUnit: 'month', mode: 'fixed' } });

  await row(page, monthlyTitle).getByRole('button', { name: en['items.done.label'].replace('{{title}}', monthlyTitle), exact: true }).click();
  await homeNotice(monthlyTitle, '2026-02-28');
  await expect.poll(async () => (await serverItem(page.request, householdId, monthlyTitle)).attentionOn).toBe('2026-02-28');
  expect(await serverItem(page.request, householdId, monthlyTitle)).toMatchObject({ attentionOn: '2026-02-28', attention: 'upcoming', done: false, lastCompletedOn: today });
  await expect.poll(async () => (await serverCompletions(page.request, householdId, monthly.id)).length).toBe(1);
  expect((await serverCompletions(page.request, householdId, monthly.id))[0]).toMatchObject({
    completedOn: today, cycleAttentionOn: '2026-01-31', nextAttentionOn: '2026-02-28', undoneAt: null,
  });

  // 2. The detail screen offers the same early Done and keeps the app-provided Undo control beside the history the
  // next step reads, so the anchor-restoring second completion happens there.
  await page.getByRole('link', { name: en['itemDetail.open'].replace('{{title}}', monthlyTitle) }).click();
  await expect(page).toHaveURL(new RegExp(`/items/${monthly.id}$`));
  await expect(page.getByRole('heading', { level: 1, name: monthlyTitle })).toBeVisible();
  await attentionFact('2026-02-28');
  const detailDone = main.getByRole('button', { name: en['items.done.label'].replace('{{title}}', monthlyTitle), exact: true });
  await detailDone.click();
  // The detail notice holds only its own sentence, so its whole text is the exact expected wording. That text pins
  // the restored 31st: an early completion that re-anchored to the clamped day would show 28 March here.
  const detailNotice = main.getByRole('status').filter({ hasText: monthlyTitle });
  await expect(detailNotice).toHaveText(doneNotice(monthlyTitle, '2026-03-31'));
  await attentionFact('2026-03-31');
  await expect.poll(async () => (await serverItem(page.request, householdId, monthlyTitle)).attentionOn).toBe('2026-03-31');
  const afterSecond = await serverItem(page.request, householdId, monthlyTitle);
  expect(afterSecond).toMatchObject({ attentionOn: '2026-03-31', attention: 'upcoming', lastCompletedOn: today });
  await expect.poll(async () => (await serverCompletions(page.request, householdId, monthly.id)).length).toBe(2);
  const twoReceipts = await serverCompletions(page.request, householdId, monthly.id);
  expect(twoReceipts[1]).toMatchObject({ completedOn: today, cycleAttentionOn: '2026-02-28', nextAttentionOn: '2026-03-31', undoneAt: null });

  // 3. Both Done receipts are visible with their exact planned and next dates, newest first.
  const history = main.getByRole('heading', { level: 2, name: en['itemDetail.history'], exact: true }).locator('xpath=ancestor::section[1]');
  const historyRows = history.getByRole('listitem');
  await expect(historyRows).toHaveCount(2);
  await expect(historyRows.nth(0)).toHaveText(historyRow('itemDetail.historyDone', today, '2026-02-28', '2026-03-31'));
  await expect(historyRows.nth(1)).toHaveText(historyRow('itemDetail.historyDone', today, '2026-01-31', '2026-02-28'));

  // 4. Undo the latest completion through the app's detail control: the visible and persisted state returns to the
  // February occurrence, and the receipt keeps its facts with undoneAt set.
  await main.getByRole('button', { name: en['items.undo'], exact: true }).click();
  await expect(main.getByRole('status').filter({ hasText: en['itemDetail.completionUndone'] })).toBeVisible();
  await attentionFact('2026-02-28');
  await expect.poll(async () => (await serverCompletions(page.request, householdId, monthly.id)).filter((receipt) => receipt.undoneAt !== null).length).toBe(1);
  expect(await serverItem(page.request, householdId, monthlyTitle)).toMatchObject({ attentionOn: '2026-02-28', attention: 'upcoming', lastCompletedOn: today });
  const afterUndo = await serverCompletions(page.request, householdId, monthly.id);
  expect(afterUndo).toHaveLength(2);
  expect(afterUndo[1]).toMatchObject({ cycleAttentionOn: '2026-02-28', nextAttentionOn: '2026-03-31', undoneAt: expect.any(String) });
  await expect(historyRows.nth(0)).toHaveText(historyRow('itemDetail.historyUndone', today, '2026-02-28', '2026-03-31'));

  // Done again after the undo: no drift, the same anchor-restored March date, and a fresh receipt (the undone one
  // is never resurrected).
  await detailDone.click();
  await expect(detailNotice).toHaveText(doneNotice(monthlyTitle, '2026-03-31'));
  await expect.poll(async () => (await serverItem(page.request, householdId, monthlyTitle)).attentionOn).toBe('2026-03-31');
  expect(await serverItem(page.request, householdId, monthlyTitle)).toMatchObject({ attentionOn: '2026-03-31', attention: 'upcoming' });
  await expect.poll(async () => (await serverCompletions(page.request, householdId, monthly.id)).length).toBe(3);
  const afterRedo = await serverCompletions(page.request, householdId, monthly.id);
  expect(afterRedo[2]).toMatchObject({ completedOn: today, cycleAttentionOn: '2026-02-28', nextAttentionOn: '2026-03-31', undoneAt: null });
  expect(afterRedo[2]!.id).not.toBe(afterUndo[1]!.id);

  // 5. A yearly item anchored on a leap day walks the clamped leap years and returns to 29 February.
  await page.getByRole('link', { name: en['nav.home'], exact: true }).click();
  await waitForSettledHome(page, cadenceHouseholdName);
  const yearlyTitle = 'Inspect the chimney flue';
  await addItem(page, { title: yearlyTitle, subject: cadenceLogin, attentionOn: '2028-02-29', repeat: { value: '1', unit: 'year', fluid: false } });
  const yearly = await serverItem(page.request, householdId, yearlyTitle);
  expect(yearly).toMatchObject({ attentionOn: '2028-02-29', recurrence: { intervalValue: 1, intervalUnit: 'year', mode: 'fixed' } });
  await page.getByRole('link', { name: en['itemDetail.open'].replace('{{title}}', yearlyTitle) }).click();
  await expect(page.getByRole('heading', { level: 1, name: yearlyTitle })).toBeVisible();
  await attentionFact('2028-02-29');
  const yearlyDone = main.getByRole('button', { name: en['items.done.label'].replace('{{title}}', yearlyTitle), exact: true });
  const yearlyNotice = main.getByRole('status').filter({ hasText: yearlyTitle });
  const yearlySteps = ['2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29'];
  for (const [index, expected] of yearlySteps.entries()) {
    await yearlyDone.click();
    await expect(yearlyNotice).toHaveText(doneNotice(yearlyTitle, expected));
    await attentionFact(expected);
    await expect.poll(async () => (await serverItem(page.request, householdId, yearlyTitle)).attentionOn).toBe(expected);
    await expect.poll(async () => (await serverCompletions(page.request, householdId, yearly.id)).length).toBe(index + 1);
    expect((await serverCompletions(page.request, householdId, yearly.id))[index]).toMatchObject({
      completedOn: today,
      cycleAttentionOn: index === 0 ? '2028-02-29' : yearlySteps[index - 1],
      nextAttentionOn: expected,
      undoneAt: null,
    });
  }
  await main.getByRole('button', { name: en['items.undo'], exact: true }).click();
  await expect(main.getByRole('status').filter({ hasText: en['itemDetail.completionUndone'] })).toBeVisible();
  await attentionFact('2031-02-28');
  await expect.poll(async () => (await serverCompletions(page.request, householdId, yearly.id)).filter((receipt) => receipt.undoneAt !== null).length).toBe(1);
  expect(await serverItem(page.request, householdId, yearlyTitle)).toMatchObject({ attentionOn: '2031-02-28', attention: 'upcoming', lastCompletedOn: today });
  const yearlyAfterUndo = await serverCompletions(page.request, householdId, yearly.id);
  expect(yearlyAfterUndo).toHaveLength(4);
  expect(yearlyAfterUndo[3]).toMatchObject({ cycleAttentionOn: '2031-02-28', nextAttentionOn: '2032-02-29', undoneAt: expect.any(String) });

  // 6. The same 31 January anchor under a fluid monthly cadence counts from the completion day instead (15 February),
  // which is what makes fluid different from the fixed clamp above.
  await page.getByRole('link', { name: en['nav.home'], exact: true }).click();
  await waitForSettledHome(page, cadenceHouseholdName);
  const fluidTitle = 'Refill the bird feeder';
  await addItem(page, { title: fluidTitle, subject: cadenceLogin, attentionOn: '2026-01-31', repeat: { value: '1', unit: 'month', fluid: true } });
  const fluid = await serverItem(page.request, householdId, fluidTitle);
  expect(fluid).toMatchObject({ attentionOn: '2026-01-31', recurrence: { intervalValue: 1, intervalUnit: 'month', mode: 'after_completion' } });
  await row(page, fluidTitle).getByRole('button', { name: en['items.done.label'].replace('{{title}}', fluidTitle), exact: true }).click();
  await homeNotice(fluidTitle, '2026-02-15');
  await expect.poll(async () => (await serverItem(page.request, householdId, fluidTitle)).attentionOn).toBe('2026-02-15');
  expect(await serverItem(page.request, householdId, fluidTitle)).toMatchObject({ attentionOn: '2026-02-15', attention: 'upcoming', lastCompletedOn: today });
  await expect.poll(async () => (await serverCompletions(page.request, householdId, fluid.id)).length).toBe(1);
  const fluidReceipt = (await serverCompletions(page.request, householdId, fluid.id))[0]!;
  expect(fluidReceipt).toMatchObject({ completedOn: today, cycleAttentionOn: '2026-01-31', nextAttentionOn: '2026-02-15', undoneAt: null });
  expect(fluidReceipt.nextAttentionOn).not.toBe('2026-02-28');
});

test('n6. historical completion initializes recurring cycles, history, undo, and upcoming state', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
  await waitForSettledHome(page, cadenceHouseholdName);

  // Exercise the disclosure at the requested narrow width, then create using the same dates.
  await page.setViewportSize({ width: 360, height: 740 });
  try {
    await page.getByRole('button', { name: en['items.add'], exact: true }).click();
    const form = page.getByRole('form', { name: en['items.add.formLabel'] });
    await form.getByLabel(en['items.title']).fill('Historical fixed monthly January');
    await form.getByLabel(en['items.subject'], { exact: true }).selectOption({ label: cadenceLogin });
    await form.getByRole('switch', { name: en['items.repeat'], exact: true }).check();
    await form.getByRole('spinbutton').fill('1');
    await form.getByRole('combobox', { name: en['items.intervalUnit'] }).selectOption('month');
    await form.getByRole('button', { name: en['items.historical.show'] }).click();
    await expect(form.getByLabel(en['items.historical.label'])).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, '360px horizontal overflow with previous-completion disclosure open').toBeLessThanOrEqual(0);
    await form.getByRole('button', { name: en['items.cancel'] }).click();
  } finally {
    await page.setViewportSize({ width: 1280, height: 720 });
  }

  const fixedTitle = 'Historical fixed monthly January';
  await addItem(page, { title: fixedTitle, subject: cadenceLogin, historicalCompletedOn: '2025-10-31', repeat: { value: '1', unit: 'month', fluid: false } });
  const fixed = await serverItem(page.request, householdId, fixedTitle);
  expect(fixed).toMatchObject({ attentionOn: '2025-11-30', lastCompletedOn: '2025-10-31', attention: 'needs_attention', recurrence: { intervalValue: 1, intervalUnit: 'month', mode: 'fixed' } });
  expect(await serverCompletions(page.request, householdId, fixed.id)).toHaveLength(1);
  expect(await serverCompletions(page.request, householdId, fixed.id)).toMatchObject([{ completedOn: '2025-10-31', cycleAttentionOn: null, nextAttentionOn: '2025-11-30', recurrence: { intervalValue: 1, intervalUnit: 'month', mode: 'fixed' }, undoneAt: null }]);
  await expect(group(page, en['items.group.needs']).getByRole('listitem').filter({ hasText: fixedTitle })).toBeVisible();
  // The row marks a repeat with a glyph only; the interval and the fixed-or-fluid sentence live in the item detail.
  const fixedRow = page.getByRole('main').getByRole('listitem').filter({ hasText: fixedTitle });
  await expect(fixedRow.getByRole('img', { name: en['itemDetail.fact.repeat'] })).toBeVisible();
  await expect(fixedRow).not.toContainText(en['itemDetail.repeat.fixed']);

  await page.getByRole('link', { name: en['itemDetail.open'].replace('{{title}}', fixedTitle) }).click();
  await expect(page.getByRole('heading', { level: 1, name: fixedTitle })).toBeVisible();
  const dateLabel = (value: string) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));
  // The detail states each fact once: a visible term and its bare value.
  await expect(page.locator('[data-item-fact="lastDone"] dt')).toHaveText(en['itemDetail.fact.lastDone']);
  await expect(page.locator('[data-item-fact="lastDone"] dd')).toHaveText(dateLabel('2025-10-31'));
  await expect(page.locator('[data-item-fact="repeat"]')).toContainText(en['itemDetail.repeat.fixed']);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: fixedTitle })).toBeVisible();
  await expect(page.locator('ol').getByRole('listitem')).toHaveCount(1);
  await expect(page.locator('ol').getByRole('listitem')).toContainText(en['itemDetail.historyDone'].replace('{{date}}', dateLabel('2025-10-31')));

  await page.getByRole('link', { name: en['nav.home'], exact: true }).click();
  await waitForSettledHome(page, cadenceHouseholdName);
  await row(page, fixedTitle).getByRole('button', { name: en['items.done'] }).click();
  await expect.poll(async () => (await serverCompletions(page.request, householdId, fixed.id)).length).toBe(2);
  // The anchor established by the 31 October completion survives the clamped 30 November cycle (RECURRENCE "fixed anchor restoration").
  expect(await serverItem(page.request, householdId, fixedTitle)).toMatchObject({ attentionOn: '2026-01-31', lastCompletedOn: today });
  await page.getByRole('button', { name: en['items.undo'] }).click();
  await expect(row(page, fixedTitle).getByRole('button', { name: en['items.done'] })).toBeFocused();
  await expect.poll(async () => (await serverItem(page.request, householdId, fixedTitle)).attentionOn).toBe('2025-11-30');
  expect(await serverItem(page.request, householdId, fixedTitle)).toMatchObject({ attentionOn: '2025-11-30', lastCompletedOn: '2025-10-31' });

  const fluidTitle = 'Historical fluid monthly February';
  await addItem(page, { title: fluidTitle, subject: cadenceLogin, historicalCompletedOn: '2025-10-31', repeat: { value: '1', unit: 'month', fluid: true } });
  const fluid = await serverItem(page.request, householdId, fluidTitle);
  expect(fluid).toMatchObject({ attentionOn: '2025-11-30', lastCompletedOn: '2025-10-31', recurrence: { intervalValue: 1, intervalUnit: 'month', mode: 'after_completion' } });
  expect(await serverCompletions(page.request, householdId, fluid.id)).toHaveLength(1);
  await expect(page.getByRole('main').getByRole('listitem').filter({ hasText: fluidTitle }).getByRole('img', { name: en['itemDetail.fact.repeat'] })).toBeVisible();
  await expect(page.getByRole('main').getByRole('listitem').filter({ hasText: fluidTitle })).not.toContainText('1 month');
  // Fixed and fluid stay distinct where the item detail states the mode.
  await page.getByRole('link', { name: en['itemDetail.open'].replace('{{title}}', fluidTitle) }).click();
  await expect(page.locator('[data-item-fact="repeat"]')).toContainText(en['itemDetail.repeat.fluid']);
  await expect(page.locator('[data-item-fact="repeat"]')).not.toContainText(en['itemDetail.repeat.fixed']);
  await page.getByRole('link', { name: en['nav.home'], exact: true }).click();
  await waitForSettledHome(page, cadenceHouseholdName);
  await row(page, fluidTitle).getByRole('button', { name: en['items.done'] }).click();
  await expect.poll(async () => (await serverCompletions(page.request, householdId, fluid.id)).length).toBe(2);
  expect(await serverItem(page.request, householdId, fluidTitle)).toMatchObject({ attentionOn: '2026-02-15', lastCompletedOn: today });

  const upcomingTitle = 'Historical upcoming monthly February';
  await addItem(page, { title: upcomingTitle, subject: cadenceLogin, historicalCompletedOn: '2025-12-31', repeat: { value: '1', unit: 'month', fluid: false } });
  const upcoming = await serverItem(page.request, householdId, upcomingTitle);
  expect(upcoming).toMatchObject({ attentionOn: '2026-01-31', lastCompletedOn: '2025-12-31', attention: 'upcoming' });
  const upcomingRow = group(page, en['items.group.upcoming']).getByRole('listitem').filter({ hasText: upcomingTitle });
  await expect(upcomingRow).toBeVisible();
  await expect(upcomingRow).toContainText('Jan 31');
  await expect(upcomingRow).not.toContainText('Jan 31, 2026');

  const ordinaryTitle = 'Ordinary repeating no history';
  await addItem(page, { title: ordinaryTitle, subject: cadenceLogin, repeat: { value: '1', unit: 'month', fluid: false } });
  const ordinary = await serverItem(page.request, householdId, ordinaryTitle);
  expect(ordinary).toMatchObject({ lastCompletedOn: null, attentionOn: null });
  expect(await serverCompletions(page.request, householdId, ordinary.id)).toEqual([]);
});
