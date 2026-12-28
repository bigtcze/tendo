import { expect, type APIRequestContext, type Request } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { escapeRegExp, ownedHouseholdTest, required } from './appPage';
import { addDays, linkedPersonId, pragueDate, type ServerCompletion } from './itemsApi';

// n0 and n26: completion history paging on item detail. This spec owns a runner-seeded household and owner
// (scripts/e2e_db_fixtures.py); each test creates its own fixed daily items under the seeded owner's linked person,
// records its receipts through the public API with that owner's session, then walks History in the production UI.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const e2eClockNow = required('E2E_CLOCK_NOW');
const householdId = required('E2E_HISTORY_HOUSEHOLD_ID');
const historyLogin = required('E2E_HISTORY_OWNER_LOGIN');
// Household today in Europe/Prague, derived from the server's deterministic test business clock.
const today = pragueDate(e2eClockNow);
const itemsPath = `/api/v1/households/${householdId}/items`;

const test = ownedHouseholdTest(baseURL, historyLogin, existingAccountPassword);

type HistoryButton = 'itemDetail.historyNextPage' | 'itemDetail.historyPreviousPage' | 'itemDetail.historyFirstPage';

// A history row's first line is its done date. Dates render as one non-breaking unit (V4-17); RegExp matchers see the
// raw U+00A0, so the expected text uses it explicitly.
function doneRow(value: string) {
  const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));
  return new RegExp(`^${escapeRegExp(en['itemDetail.historyDone'].replace('{{date}}', date.replace(/\s/g, '\u00a0')))}`);
}

// Each completion adds exactly one to the item version (the completion POST returns no ETag, api.md), so the seeder
// tracks the version from the create response's ETag instead of re-reading the item before every receipt. The
// concurrency contract for a stale If-Match stays covered by item-detail.spec.ts n27 and the item package's tests.
/** Creates a fixed daily item and records one receipt per date, in order, through the public completion API. */
async function seedItemWithReceipts(request: APIRequestContext, title: string, key: string, dates: string[]): Promise<string> {
  const subjectId = await linkedPersonId(request, householdId, historyLogin);
  const created = await request.post(itemsPath, {
    headers: { Origin: baseURL, 'Idempotency-Key': `e2e-${key}-item` },
    data: { title, subjectId, recurrence: { intervalValue: 1, intervalUnit: 'day', mode: 'fixed' } },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json() as { id: string };
  expect(created.headers()['etag']).toBe('"1"');
  let version = 1;
  for (const [index, completedOn] of dates.entries()) {
    const result = await request.post(`${itemsPath}/${id}/completions`, {
      headers: { Origin: baseURL, 'If-Match': `"${version}"`, 'Idempotency-Key': `e2e-${key}-${index}` },
      data: { completedOn },
    });
    expect(result.status(), `receipt ${index + 1}/${dates.length} for ${title}`).toBe(201);
    version += 1;
  }
  const seeded = await request.get(`${itemsPath}/${id}`);
  expect(seeded.status()).toBe(200);
  expect(seeded.headers()['etag'], `${title} version after ${dates.length} receipts`).toBe(`"${version}"`);
  return id;
}

test('n0. item history pages 20 receipts at a time, newest first, and every receipt stays reachable', async ({ page }) => {
  // 60 receipts recorded in date order (one per day, the last today), so newest-recorded is also the latest date.
  const seededDates = Array.from({ length: 60 }, (_, index) => addDays(today, index - 59));
  const itemId = await seedItemWithReceipts(page.request, 'Water the balcony plants', 'history-pagination', seededDates);
  const completionsPath = `${itemsPath}/${itemId}/completions`;
  const newestFirst = [...seededDates].reverse();
  const detailRequests: URL[] = [];
  page.on('request', (req: Request) => { const url = new URL(req.url()); if (url.pathname === completionsPath && req.method() === 'GET') detailRequests.push(url); });

  await page.goto(`/items/${itemId}`);
  const main = page.getByRole('main');
  const history = main.getByRole('heading', { level: 2, name: en['itemDetail.history'], exact: true }).locator('xpath=ancestor::section[1]');
  const rows = history.getByRole('listitem');
  const button = (key: HistoryButton) => history.getByRole('button', { name: en[key], exact: true });
  // The current page is stated inside the History pages navigation, for sighted and screen-reader users alike.
  const currentPage = history.getByRole('navigation', { name: en['itemDetail.historyPages'] }).getByRole('status');
  const expectPageNumber = (pageNumber: number) => expect(currentPage).toHaveText(en['itemDetail.historyPage'].replace('{{page}}', String(pageNumber)));
  // Every page row, in order.
  const expectPage = async (from: number, to: number) => {
    await expect(rows).toHaveText(newestFirst.slice(from, to).map(doneRow));
  };
  await expectPage(0, 20);
  await expectPageNumber(1);
  // Page 1 shows its boundary: Previous page is present but disabled; First page is not offered.
  await expect(button('itemDetail.historyPreviousPage')).toBeDisabled();
  await expect(button('itemDetail.historyFirstPage')).toHaveCount(0);

  await button('itemDetail.historyNextPage').click();
  await expectPage(20, 40);
  await expectPageNumber(2);
  await expect(main.getByRole('heading', { level: 2, name: en['itemDetail.history'], exact: true })).toBeFocused();

  // 60 receipts fill the third page exactly; the server reports no further cursor, so Next page is disabled.
  await button('itemDetail.historyNextPage').click();
  await expectPage(40, 60);
  await expectPageNumber(3);
  await expect(rows.last()).toHaveText(doneRow(seededDates[0]!));
  await expect(button('itemDetail.historyNextPage')).toBeDisabled();

  await button('itemDetail.historyPreviousPage').click();
  await expectPage(20, 40);
  await expectPageNumber(2);
  await button('itemDetail.historyPreviousPage').click();
  await expectPage(0, 20);
  await expectPageNumber(1);
  // Page 1 shows its boundary: Previous page is present but disabled; First page is not offered.
  await expect(button('itemDetail.historyPreviousPage')).toBeDisabled();
  await expect(button('itemDetail.historyFirstPage')).toHaveCount(0);

  await button('itemDetail.historyNextPage').click();
  await expectPage(20, 40);
  await expectPageNumber(2);
  await button('itemDetail.historyNextPage').click();
  await expectPage(40, 60);
  await expectPageNumber(3);
  // From page 3 on, First page returns to the newest completions in one step.
  await button('itemDetail.historyFirstPage').click();
  await expectPage(0, 20);
  await expectPageNumber(1);
  await expect(button('itemDetail.historyFirstPage')).toHaveCount(0);

  expect(detailRequests.length).toBe(8);
  for (const url of detailRequests) {
    expect(url.searchParams.get('limit'), url.search).toBe('20');
    expect(url.searchParams.get('order'), url.search).toBe('newest');
  }
  expect(detailRequests.map((url) => url.searchParams.has('cursor'))).toEqual([false, true, true, true, false, true, true, false]);
});

test('n26. 999, 1000 and 1001 receipt histories stay reachable through First/Previous/Next page', async ({ page }) => {
  test.setTimeout(600_000);
  const initialDate = new Date('2020-01-01T00:00:00Z');
  for (const count of [999, 1000, 1001]) {
    const oldestFirst = Array.from({ length: count }, (_, index) => {
      const date = new Date(initialDate);
      date.setUTCDate(date.getUTCDate() + index);
      return date.toISOString().slice(0, 10);
    });
    const id = await seedItemWithReceipts(page.request, `History boundary ${count}`, `history-boundary-${count}`, oldestFirst);
    const completionsPath = `${itemsPath}/${id}/completions`;
    const allIds: string[] = [];
    let cursor: string | undefined;
    do {
      const url = new URL(`${baseURL}${completionsPath}`);
      url.searchParams.set('limit', '20');
      url.searchParams.set('order', 'newest');
      if (cursor) url.searchParams.set('cursor', cursor);
      const response = await page.request.get(url.toString());
      expect(response.status()).toBe(200);
      const body = await response.json() as { items: ServerCompletion[]; nextCursor?: string };
      allIds.push(...body.items.map((receipt) => receipt.id));
      cursor = body.nextCursor;
    } while (cursor);
    expect(allIds).toHaveLength(count);
    expect(new Set(allIds).size).toBe(count);

    const historyRequests: URL[] = [];
    const onHistoryRequest = (request: Request) => {
      const url = new URL(request.url());
      if (request.method() === 'GET' && url.pathname === completionsPath) historyRequests.push(url);
    };
    page.on('request', onHistoryRequest);
    await page.goto(`/items/${id}`);
    const history = page.getByRole('main').getByRole('heading', { level: 2, name: en['itemDetail.history'], exact: true }).locator('xpath=ancestor::section[1]');
    const rows = history.getByRole('listitem');
    const button = (key: HistoryButton) => history.getByRole('button', { name: en[key], exact: true });
    const visitedDates: string[] = [];
    const newestDates = [...oldestFirst].reverse();
    const assertPage = async (offset: number) => {
      const dates = newestDates.slice(offset, offset + 20);
      await expect(rows).toHaveText(dates.map(doneRow));
      visitedDates.push(...dates);
    };
    let offset = 0;
    await assertPage(offset);
    expect(await page.getByText(/partial history/i).count()).toBe(0);
    await expect(button('itemDetail.historyPreviousPage')).toBeDisabled();
    while (offset + 20 < count) {
      await button('itemDetail.historyNextPage').click();
      offset += 20;
      await assertPage(offset);
    }
    expect(visitedDates).toEqual(newestDates);
    await expect(button('itemDetail.historyNextPage')).toBeDisabled();
    expect(visitedDates.at(-1)).toBe('2020-01-01');
    visitedDates.length = 0;
    await button('itemDetail.historyPreviousPage').click();
    offset -= 20;
    await assertPage(offset);
    visitedDates.length = 0;
    await button('itemDetail.historyFirstPage').click();
    await assertPage(0);
    await expect(button('itemDetail.historyFirstPage')).toHaveCount(0);
    page.off('request', onHistoryRequest);
    expect(historyRequests.length).toBe(Math.ceil(count / 20) + 2);
    for (const url of historyRequests) {
      expect(url.searchParams.get('limit'), url.search).toBe('20');
      expect(url.searchParams.get('order'), url.search).toBe('newest');
    }
    expect(historyRequests[0]!.searchParams.has('cursor')).toBe(false);
    expect(historyRequests.slice(1, Math.ceil(count / 20) + 1).every((url) => url.searchParams.has('cursor'))).toBe(true);
    expect(historyRequests.at(-2)!.searchParams.has('cursor')).toBe(true);
    expect(historyRequests.at(-1)!.searchParams.has('cursor')).toBe(false);
    // An item with a long receipt history can still be archived.
    const current = await page.request.get(`${itemsPath}/${id}`);
    expect(current.status()).toBe(200);
    const archived = await page.request.patch(`${itemsPath}/${id}`, { headers: { Origin: baseURL, 'If-Match': current.headers()['etag']! }, data: { archived: true } });
    expect(archived.status()).toBe(200);
  }
});
