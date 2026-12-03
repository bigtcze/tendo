import { expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { en } from '../src/i18n/en';
import { accountMenu, addItem, group, homeHeadings, ownedHouseholdTest, required, row, signInSession, trackInFlightApiFetches, waitForSettledHome } from './appPage';
import { addDays, addYearsClamped, linkedPersonId, pragueDate, serverCompletions, serverItem, type ServerItem } from './itemsApi';

// n4 and n5: the item detail screen. n4 walks the workflow states, a Done from Home, history, pause/resume and
// archive/restore on a fixed monthly item; n5 edits Repeat and Fluid and turns Repeat off without touching the
// attention date or the completion history. n27: two separately signed-in sessions edit the same item on its detail
// screen; the stale save and a stale undo are refused without overwriting the persisted state. This spec owns a
// runner-seeded household and owner (scripts/e2e_db_fixtures.py); each test adds its own item (n4/n5 through the
// visible add form, n27 through the API), files it under the seeded owner's linked person (name = login) and reads it
// back through that owner's API session.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const e2eClockNow = required('E2E_CLOCK_NOW');
const householdId = required('E2E_DETAIL_HOUSEHOLD_ID');
const detailLogin = required('E2E_DETAIL_OWNER_LOGIN');
const detailHouseholdName = `${detailLogin} household`;
// Household today in Europe/Prague, derived from the server's deterministic test business clock.
const today = pragueDate(e2eClockNow);

const test = ownedHouseholdTest(baseURL, detailLogin, existingAccountPassword);

async function detailItem<T>(page: Page, itemId: string): Promise<ServerItem & T> {
  const response = await page.request.get(`/api/v1/households/${householdId}/items/${itemId}`);
  expect(response.status()).toBe(200);
  return (await response.json()) as ServerItem & T;
}

test('n4. item detail workflow preserves a fixed monthly schedule and history through archive/restore', async ({ page }) => {
  const anchor = addDays(today, -420);
  const title = 'Inspect the roof';
  await page.goto('/');
  await waitForSettledHome(page, detailHouseholdName);
  await addItem(page, { title, subject: detailLogin, attentionOn: anchor, repeat: { value: '1', unit: 'month', fluid: false } });
  await expect(group(page, en['items.group.needs']).getByRole('listitem').filter({ hasText: title })).toBeVisible();
  const created = await serverItem(page.request, householdId, title);
  const itemId = created.id;
  expect(created).toMatchObject({ attentionOn: anchor, lastCompletedOn: null, recurrence: { intervalValue: 1, intervalUnit: 'month', mode: 'fixed' } });

  const current = () => detailItem<{ workflowState: string; archived: boolean }>(page, itemId);
  async function openDetail() {
    await page.getByRole('link', { name: en['itemDetail.open'].replace('{title}', title) }).click();
    await expect(page).toHaveURL(new RegExp(`/items/${itemId}$`));
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  }
  async function backHome() {
    await page.getByRole('link', { name: en['nav.home'], exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
  }

  await openDetail();
  await page.getByRole('button', { name: en['itemDetail.start'] }).click();
  await expect.poll(async () => (await current()).workflowState).toBe('in_progress');
  expect(await current()).toMatchObject({ attentionOn: anchor, lastCompletedOn: null });
  await backHome();
  await expect(group(page, en['items.group.inProgress']).getByRole('listitem').filter({ hasText: title })).toBeVisible();

  await openDetail();
  await page.getByRole('button', { name: en['itemDetail.waitingAction'] }).click();
  await expect.poll(async () => (await current()).workflowState).toBe('waiting');
  expect(await current()).toMatchObject({ attentionOn: anchor, lastCompletedOn: null });
  expect(await serverCompletions(page.request, householdId, itemId)).toEqual([]);

  await backHome();
  await row(page, title).getByRole('button', { name: en['items.done'] }).click();
  await expect.poll(async () => (await serverCompletions(page.request, householdId, itemId)).length).toBe(1);
  const [completion] = await serverCompletions(page.request, householdId, itemId);
  const [anchorYear, anchorMonth, anchorDay] = anchor.split('-').map(Number);
  const monthFromAnchor = (offset: number) => {
    const target = new Date(Date.UTC(anchorYear, anchorMonth - 1 + offset, 1));
    const year = target.getUTCFullYear();
    const month = target.getUTCMonth() + 1;
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return `${year}-${String(month).padStart(2, '0')}-${String(Math.min(anchorDay, lastDay)).padStart(2, '0')}`;
  };
  let monthOffset = 1;
  let expected = monthFromAnchor(monthOffset);
  while (expected <= completion.completedOn) expected = monthFromAnchor(++monthOffset);
  expect(completion).toMatchObject({ cycleAttentionOn: anchor, nextAttentionOn: expected, undoneAt: null, completedOn: today });
  expect(await serverCompletions(page.request, householdId, itemId)).toHaveLength(1);
  expect(await current()).toMatchObject({ attentionOn: expected, workflowState: 'open', lastCompletedOn: completion.completedOn });

  await openDetail();
  const displayDate = (value: string) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));
  await expect(page.getByRole('heading', { level: 2, name: en['itemDetail.history'] })).toBeVisible();
  const history = page.locator('ol').getByRole('listitem');
  await expect(history).toHaveCount(1);
  await expect(history).toContainText(en['itemDetail.historyDone'].replace('{date}', displayDate(completion.completedOn)));
  await expect(history).toContainText(en['itemDetail.historyNext'].replace('{date}', displayDate(expected)));

  await page.getByRole('button', { name: en['itemDetail.pause'] }).click();
  await expect.poll(async () => (await current()).workflowState).toBe('paused');
  await page.getByRole('button', { name: en['itemDetail.resume'] }).click();
  await expect.poll(async () => (await current()).workflowState).toBe('open');
  await page.getByRole('button', { name: en['subjects.archive'] }).click();
  await expect.poll(async () => (await current()).archived).toBe(true);
  await expect(history).toHaveCount(1);
  await expect(history).toContainText(en['itemDetail.historyDone'].replace('{date}', displayDate(completion.completedOn)));
  await page.getByRole('button', { name: en['subjects.restore'] }).click();
  await expect.poll(async () => (await current()).archived).toBe(false);

  for (const viewport of [{ width: 360, height: 740 }, { width: 768, height: 1024 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(viewport);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${viewport.width}px horizontal overflow on item detail`).toBeLessThanOrEqual(0);
  }
});

test('n5. editing Repeat and Fluid on the detail screen keeps the attention date and completion history', async ({ page }) => {
  const anchor = addDays(today, -30);
  const title = 'Descale the kettle';
  await page.goto('/');
  await waitForSettledHome(page, detailHouseholdName);
  await addItem(page, { title, subject: detailLogin, attentionOn: anchor, repeat: { value: '1', unit: 'year', fluid: false } });
  const itemId = (await serverItem(page.request, householdId, title)).id;
  await row(page, title).getByRole('button', { name: en['items.done'] }).click();
  await expect.poll(async () => (await serverCompletions(page.request, householdId, itemId)).length).toBe(1);
  const history = await serverCompletions(page.request, householdId, itemId);
  const next = addYearsClamped(anchor, 1);
  expect(history[0]).toMatchObject({ cycleAttentionOn: anchor, nextAttentionOn: next, undoneAt: null, completedOn: today });

  const current = () => detailItem<{ notes: string | null }>(page, itemId);
  async function saveEdit(change: (form: Locator) => Promise<void>) {
    await page.getByRole('button', { name: en['itemDetail.edit.button'], exact: true }).click();
    const form = page.getByRole('form', { name: en['itemDetail.edit.formLabel'] });
    await expect(form.getByLabel(en['items.title'])).toHaveValue(title);
    await change(form);
    await form.getByRole('button', { name: en['itemDetail.save'] }).click();
    await expect(page.getByRole('form', { name: en['itemDetail.edit.formLabel'] })).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: en['itemDetail.updated'] })).toBeVisible();
  }

  await page.getByRole('link', { name: en['itemDetail.open'].replace('{title}', title) }).click();
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();

  await saveEdit(async (form) => {
    await expect(form.getByRole('switch', { name: en['items.repeat'], exact: true })).toBeChecked();
    const fluid = form.getByRole('switch', { name: /Count the next/ });
    await expect(fluid).not.toBeChecked();
    await fluid.check();
    await form.getByRole('button', { name: en['items.notes.show'] }).click();
    await form.getByLabel(en['items.notes']).fill('Call the technician first');
  });
  expect(await current()).toMatchObject({ attentionOn: next, notes: 'Call the technician first', recurrence: { intervalValue: 1, intervalUnit: 'year', mode: 'after_completion' } });
  expect(await serverCompletions(page.request, householdId, itemId)).toEqual(history);

  await saveEdit(async (form) => {
    await form.getByRole('switch', { name: en['items.repeat'], exact: true }).uncheck();
    await expect(form.getByRole('switch', { name: /Count the next/ })).toHaveCount(0);
  });
  expect(await current()).toMatchObject({ attentionOn: next, recurrence: null, done: false });
  expect(await serverCompletions(page.request, householdId, itemId)).toEqual(history);
  await expect(page.locator('ol').getByRole('listitem')).toHaveCount(1);

  await page.getByRole('link', { name: en['nav.home'], exact: true }).click();
  await row(page, title).getByRole('button', { name: en['items.done'] }).click();
  await expect.poll(async () => (await serverCompletions(page.request, householdId, itemId)).length).toBe(2);
  const after = await serverCompletions(page.request, householdId, itemId);
  expect(after[0]).toEqual(history[0]);
  expect(after[1]).toMatchObject({ cycleAttentionOn: next, nextAttentionOn: null, recurrence: null, completedOn: today });
  expect(await current()).toMatchObject({ done: true });
});

test('n27. two signed-in sessions reject stale item edits and undo without overwriting persisted state', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await waitForSettledHome(page, detailHouseholdName);
  const subjectId = await linkedPersonId(page.request, householdId, detailLogin);
  const title = 'Two-session concurrency E2E';
  const create = await page.request.post(`/api/v1/households/${householdId}/items`, {
    headers: { Origin: baseURL, 'Idempotency-Key': `e2e-two-session-${crypto.randomUUID()}` },
    data: { title, subjectId },
  });
  expect(create.status()).toBe(201);
  const created = await create.json() as { id: string };
  const itemPath = `/api/v1/households/${householdId}/items/${created.id}`;
  const completionsPath = `${itemPath}/completions`;
  const contexts: BrowserContext[] = [];
  // Each actor is its own browser context with its own session cookie, never the fixture page's. Sign-in is setup
  // here, not the behaviour under test, so it goes through the context's request client and waits only while the
  // shared per-IP sign-in throttle answers 429 (a refused form sign-in would fail the test for an unrelated reason).
  const actorContext = async () => {
    const context = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'Europe/Prague' });
    contexts.push(context); // owned by the cleanup below before any step can fail
    const actor = await context.newPage();
    await trackInFlightApiFetches(actor);
    await signInSession(context.request, baseURL, detailLogin, existingAccountPassword);
    await actor.goto('/');
    await expect(accountMenu(actor)).toBeVisible();
    await actor.goto(`/items/${created.id}`);
    await expect(actor.getByRole('heading', { level: 1, name: title })).toBeVisible();
    return { context, actor };
  };
  let primaryFailure: unknown;
  try {
    const first = await actorContext();
    const second = await actorContext();
    // Both item detail forms load version 1 (asynchronous GET + choices) before session A commits.
    await first.actor.getByRole('button', { name: en['itemDetail.edit.button'], exact: true }).click();
    await second.actor.getByRole('button', { name: en['itemDetail.edit.button'], exact: true }).click();
    const formA = first.actor.getByRole('form', { name: en['itemDetail.edit.formLabel'] });
    const formB = second.actor.getByRole('form', { name: en['itemDetail.edit.formLabel'] });
    await expect(formA.getByLabel(en['items.title'])).toHaveValue(title);
    await expect(formB.getByLabel(en['items.title'])).toHaveValue(title);
    await formA.getByLabel(en['items.title']).fill('Two-session winner');
    await formA.getByRole('button', { name: en['itemDetail.save'] }).click();
    await expect(first.actor.getByRole('status')).toContainText(en['itemDetail.updated']);
    await formB.getByLabel(en['items.title']).fill('Two-session stale draft');
    await formB.getByRole('button', { name: en['itemDetail.save'] }).click();
    await expect(second.actor.getByText(en['itemDetail.edit.conflict'], { exact: true })).toBeVisible();
    await expect(second.actor.getByText(en['itemDetail.edit.conflictHint'], { exact: true })).toBeVisible();
    await expect(formB.getByLabel(en['items.title'])).toHaveValue('Two-session stale draft');
    await expect(second.actor.getByText('Two-session winner', { exact: true })).toBeVisible();

    // The documented recovery is an explicit second save against the rebased ETag.
    await formB.getByRole('button', { name: en['itemDetail.save'] }).click();
    await expect(second.actor.getByRole('status')).toContainText(en['itemDetail.updated']);
    let current = await second.actor.request.get(itemPath);
    expect(current.status()).toBe(200);
    expect(current.headers()['etag']).toBe('"3"');
    expect(await current.json()).toMatchObject({ id: created.id, title: 'Two-session stale draft', done: false });
    const staleETag = current.headers()['etag']!;

    // Session A completes with the current ETag; session B tries to undo using its captured stale version.
    const completion = await first.actor.request.post(completionsPath, {
      headers: { Origin: baseURL, 'If-Match': staleETag, 'Idempotency-Key': `e2e-two-session-complete-${crypto.randomUUID()}` },
      data: { completedOn: today },
    });
    expect(completion.status()).toBe(201);
    const receipt = await completion.json() as { id: string; undoneAt: string | null };
    expect(receipt.undoneAt).toBeNull();
    const completedItem = await first.actor.request.get(itemPath);
    expect(completedItem.status()).toBe(200);
    const completionETag = completedItem.headers()['etag']!;
    expect(completionETag).toBe('"4"');
    const staleUndo = await second.actor.request.patch(`${completionsPath}/${receipt.id}`, {
      headers: { Origin: baseURL, 'If-Match': staleETag }, data: { undone: true },
    });
    expect(staleUndo.status(), 'stale completion undo must be rejected with 412').toBe(412);
    current = await second.actor.request.get(itemPath);
    expect(current.status()).toBe(200);
    expect(current.headers()['etag']).toBe(completionETag);
    expect(await current.json()).toMatchObject({ id: created.id, title: 'Two-session stale draft', done: true, lastCompletedOn: today });
    const history = await second.actor.request.get(completionsPath);
    expect(history.status()).toBe(200);
    const receipts = ((await history.json()) as { items: Array<{ id: string; undoneAt: string | null }> }).items;
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ id: receipt.id, undoneAt: null });
  } catch (error) {
    primaryFailure = error;
  }
  // Close every actor context; a cleanup failure is reported only when the test body passed.
  const cleanupFailures: unknown[] = [];
  for (const context of contexts) await context.close().catch((error: unknown) => cleanupFailures.push(error));
  if (primaryFailure) throw primaryFailure;
  if (cleanupFailures.length) throw cleanupFailures[0];
});
