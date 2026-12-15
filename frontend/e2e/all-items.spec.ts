import { expect } from '@playwright/test';
import cs from '../src/i18n/locales/cs.json' with { type: 'json' };
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { chooseDetailAction, chooseLocale, ownedHouseholdTest, required, waitForSettledHome } from './appPage';

// n12: All items finds and manages items among 1,050 seeded ones with bounded pages. It opens from Home with one
// summary and one list request, searches an unaccented Czech phrase, filters by status, subject and Repeat and walks
// every filtered page against the API, returns from a page-three detail to the exact page, archives a searched item
// from its detail screen, fits 360/768 px with an unbreakable title and switches to Czech and back. This spec owns a
// runner-seeded household and owner (scripts/e2e_db_fixtures.py); the test creates its own subjects and items through
// that owner's API session, so every count and walk it compares is exactly what it seeded.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const householdId = required('E2E_ALLITEMS_HOUSEHOLD_ID');
const allItemsLogin = required('E2E_ALLITEMS_OWNER_LOGIN');
const allItemsHouseholdName = `${allItemsLogin} household`;

const test = ownedHouseholdTest(baseURL, allItemsLogin, existingAccountPassword);

test('n12. all items finds and manages items among 1000+ seeded items with bounded pages', async ({ page }) => {
  test.setTimeout(240_000);
  type SeedItem = { id: string; title: string; recurrence: null | { intervalUnit: 'day' | 'week' | 'month' | 'year'; intervalValue: number; mode: 'fixed' | 'after_completion' }; attentionOn?: string; subjectId: string };
  type ListBody = { items: Array<{ id: string; title: string }>; nextCursor: string | null };
  type Summary = { evaluatedOn: string; total: number; needsAttention: number; inProgress: number; waiting: number; upcoming: number; paused: number; done: number; archived: number };
  const seeded: SeedItem[] = [];
  const requests: string[] = [];
  const onRequest = (req: import('@playwright/test').Request) => {
    const path = new URL(req.url()).pathname;
    if (path === `/api/v1/households/${householdId}/items` || path === `/api/v1/households/${householdId}/items/summary`) requests.push(`${req.method()} ${req.url()}`);
  };
  const apiWalk = async (query: Record<string, string> = {}) => {
    const results: Array<{ id: string; title: string }> = [];
    let cursor: string | undefined;
    do {
      const params = new URLSearchParams({ limit: '100', ...query, ...(cursor ? { cursor } : {}) });
      const response = await page.request.get(`/api/v1/households/${householdId}/items?${params}`);
      expect(response.status()).toBe(200);
      const body = await response.json() as ListBody;
      results.push(...body.items);
      cursor = body.nextCursor ?? undefined;
    } while (cursor);
    return results;
  };
  const getSummary = async (query = '') => {
    const response = await page.request.get(`/api/v1/households/${householdId}/items/summary${query ? `?${query}` : ''}`);
    expect(response.status()).toBe(200);
    return await response.json() as Summary;
  };
  const updateItem = async (id: string, body: Record<string, unknown>) => {
    const current = await page.request.get(`/api/v1/households/${householdId}/items/${id}`);
    expect(current.status()).toBe(200);
    const response = await page.request.patch(`/api/v1/households/${householdId}/items/${id}`, {
      headers: { Origin: baseURL, 'If-Match': current.headers()['etag']! }, data: body,
    });
    expect(response.status()).toBe(200);
    return response;
  };
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await waitForSettledHome(page, allItemsHouseholdName);
  // Two active subjects of the test's own to spread the seed over; besides them the household holds only the owner's
  // person, so the subject filter below sees exactly the items seeded under subjects[0].
  const subjects: Array<{ id: string; name: string }> = [];
  for (const [name, type] of [['N12 garage', 'home'], ['N12 estate car', 'vehicle']] as const) {
    const created = await page.request.post(`/api/v1/households/${householdId}/subjects`, { headers: { Origin: baseURL, 'Idempotency-Key': `e2e-n12-subject-${type}` }, data: { name, type } });
    expect(created.status()).toBe(201);
    subjects.push(await created.json() as { id: string; name: string });
  }
  expect(subjects.length).toBe(2);
  const labelSubjectResponse = await page.request.post(`/api/v1/households/${householdId}/subjects`, { headers: { Origin: baseURL, 'Idempotency-Key': 'e2e-n12-home-archive-subject' }, data: { name: 'N12 archived home subject', type: 'home' } });
  expect(labelSubjectResponse.status()).toBe(201);
  const archivedHomeSubject = await labelSubjectResponse.json() as { id: string };
  const sessionResponse = await page.request.get('/api/v1/session');
  const ownerId = (await sessionResponse.json() as { userId: string }).userId;

  const seedStarted = Date.now();
  const batches = Array.from({ length: 42 }, (_, batch) => Array.from({ length: 25 }, (_, offset) => batch * 25 + offset));
  for (const batch of batches) {
    const responses = await Promise.all(batch.map(async (index) => {
      const repeated = index % 3 !== 0;
      const recurrence = repeated ? { intervalUnit: (['day', 'week', 'month', 'year'] as const)[index % 4], intervalValue: (index % 4) + 1, mode: (index % 2 ? 'fixed' : 'after_completion') as 'fixed' | 'after_completion' } : null;
      const payload = {
        title: index % 131 === 0 ? `Výměna filtru Škoda ${String(index).padStart(4, '0')}` : index === 17 ? `LongUnbreakableHouseholdItemTitle${'x'.repeat(150)}` : `All items seed ${String(index).padStart(4, '0')}`,
        subjectId: index % 100 === 0 ? archivedHomeSubject.id : subjects[index % 2]!.id,
        ...(index % 5 === 0 ? { responsibleUserId: ownerId } : {}),
        ...(index % 4 === 0 ? { attentionOn: '2025-01-10' } : index % 4 === 1 ? { attentionOn: '2027-01-10' } : {}),
        recurrence,
      };
      const response = await page.request.post(`/api/v1/households/${householdId}/items`, {
        headers: { Origin: baseURL, 'Idempotency-Key': `e2e-n12-create-${index}` }, data: payload,
      });
      expect(response.status(), `seed item ${index}`).toBe(201);
      return { ...(await response.json() as SeedItem), recurrence, subjectId: payload.subjectId };
    }));
    seeded.push(...responses);
  }
  const seedDuration = Date.now() - seedStarted;
  console.log(`n12 seeded ${seeded.length} items in ${seedDuration}ms`);
  for (let i = 0; i < 12; i++) await updateItem(seeded[100 + i]!.id, { workflowState: i % 2 ? 'paused' : 'in_progress' });
  for (let i = 0; i < 10; i++) await updateItem(seeded[200 + i]!.id, { archived: true });
  const archiveSubjectCurrent = await page.request.get(`/api/v1/households/${householdId}/subjects/${archivedHomeSubject.id}`);
  expect(archiveSubjectCurrent.status()).toBe(200);
  const archiveSubjectResponse = await page.request.patch(`/api/v1/households/${householdId}/subjects/${archivedHomeSubject.id}`, { headers: { Origin: baseURL, 'If-Match': archiveSubjectCurrent.headers()['etag']! }, data: { archived: true } });
  expect(archiveSubjectResponse.status()).toBe(200);
  const oneOffEntries = seeded.filter((item) => item.recurrence === null && !item.title.startsWith('Výměna')).slice(0, 10);
  for (let i = 0; i < oneOffEntries.length; i++) {
    const entry = oneOffEntries[i]!;
    expect(entry.recurrence).toBeNull();
    const current = await page.request.get(`/api/v1/households/${householdId}/items/${entry.id}`);
    expect(current.status()).toBe(200);
    const completed = await page.request.post(`/api/v1/households/${householdId}/items/${entry.id}/completions`, {
      headers: { Origin: baseURL, 'If-Match': current.headers()['etag']!, 'Idempotency-Key': `e2e-n12-done-${i}` }, data: {},
    });
    expect(completed.status()).toBe(201);
  }

  page.on('request', onRequest);
  await page.goto('/');
  await waitForSettledHome(page, allItemsHouseholdName);
  const homeMain = page.getByRole('main');
  await expect(homeMain.getByRole('heading', { level: 2 }).first()).toBeVisible();
  const beforeNavigation = requests.length;
  await page.getByRole('link', { name: en['home.allItems'], exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: en['allItems.title'] })).toBeVisible();
  const summary = await getSummary();
  const activeCount = summary.needsAttention + summary.inProgress + summary.waiting + summary.upcoming + summary.paused;
  // The household is this test's own, so its counts are exactly what it seeded: 1,050 items less 10 done and 10 archived,
  // with 6 paused and 6 in progress. needsAttention/upcoming are left unpinned: they depend on the evaluation date.
  expect(summary).toMatchObject({ total: seeded.length, done: 10, archived: 10, paused: 6, inProgress: 6, waiting: 0 });
  expect(activeCount).toBe(seeded.length - 20);
  const statusSelect = page.getByLabel(en['allItems.status.label']);
  await expect(statusSelect.locator('option').filter({ hasText: `Active (${activeCount})` })).toHaveCount(1);
  await expect(page.getByRole('heading', { level: 2, name: `Showing 1–25 of ${activeCount}` })).toBeVisible();
  const openingCalls = requests.slice(beforeNavigation).filter((entry) => entry.startsWith('GET '));
  expect(openingCalls.filter((entry) => entry.includes('/items/summary')).length).toBe(1);
  expect(openingCalls.filter((entry) => new URL(entry.replace(/^GET /, '')).pathname === `/api/v1/households/${householdId}/items`).length).toBe(1);
  expect(openingCalls.length).toBeLessThanOrEqual(6); // summary + first items page + subjects (active/archive) + members, with a small pagination allowance

  const searchInput = page.getByRole('searchbox');
  await searchInput.fill('vymena filtru skoda');
  await page.getByRole('button', { name: en['allItems.searchButton'], exact: true }).click();
  const accented = seeded.filter((item) => item.title.startsWith('Výměna filtru Škoda'));
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(accented.length);
  await expect(page).toHaveURL(/q=vymena\+filtru\+skoda/);
  await expect(page.getByRole('heading', { level: 2, name: `Showing 1–${accented.length} of ${accented.length}` })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: `Showing 1–${accented.length} of ${accented.length}` })).toHaveAttribute('aria-atomic', 'true');

  await searchInput.fill('All items seed');
  await page.getByRole('button', { name: en['allItems.searchButton'], exact: true }).click();
  await statusSelect.selectOption('done');
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(10);
  await statusSelect.selectOption('archived');
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(10);
  await statusSelect.selectOption('active');
  await searchInput.fill('');
  await page.getByRole('button', { name: en['allItems.searchButton'], exact: true }).click();

  const subjectSelect = page.getByLabel(en['items.subject']);
  const filterDisclosure = page.locator('[data-all-items-filter-disclosure]');
  if (await filterDisclosure.isVisible()) {
    if (await filterDisclosure.getAttribute('aria-expanded') !== 'true') await filterDisclosure.click();
    await expect(filterDisclosure).toHaveAttribute('aria-expanded', 'true');
  } else {
    await expect(subjectSelect).toBeVisible();
  }
  await subjectSelect.selectOption(subjects[0]!.id);
  // The select's accessible name is its label plus its option text, and each repeating row's glyph is named
  // "Repeats". Address the select as a combobox whose name starts with the label, so the glyph never matches.
  const repeatSelect = page.getByRole('combobox', { name: new RegExp(`^${en['allItems.repeat']}\\b`) });
  await expect(repeatSelect).toBeVisible();
  await repeatSelect.selectOption('false');
  const filterQuery = `subjectId=${encodeURIComponent(subjects[0]!.id)}&recurring=false`;
  const filteredSummary = await getSummary(filterQuery);
  const expectedWalk = await apiWalk({ subjectId: subjects[0]!.id, recurring: 'false', archived: 'false', done: 'false', sort: 'attention_on', attentionDate: (await getSummary(filterQuery)).evaluatedOn });
  const filterTotal = filteredSummary.needsAttention + filteredSummary.inProgress + filteredSummary.waiting + filteredSummary.upcoming + filteredSummary.paused;
  // Active one-off items of subjects[0] (index % 6 === 0, not under the archived subject): 171, less 5 done and 1 archived.
  expect(filterTotal).toBe(165);
  expect(expectedWalk.length).toBe(filterTotal);
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(Math.min(25, filterTotal));
  const walkIds: string[] = [];
  const pageCount = Math.ceil(filterTotal / 25);
  for (let i = 0; i < pageCount; i++) {
    const visibleIds = await page.locator('[data-item-id]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-item-id')!));
    expect(visibleIds.length).toBeLessThanOrEqual(25);
    expect(new Set(visibleIds).size).toBe(visibleIds.length);
    walkIds.push(...visibleIds);
    if (i < pageCount - 1) {
      const before = requests.length;
      await page.getByRole('button', { name: en['allItems.next'] }).click();
      await expect(page.locator('[data-item-id]')).toHaveCount(Math.min(25, filterTotal - (i + 1) * 25));
      await expect.poll(() => requests.length - before).toBe(2); // one summary freshness/count request, then one list-page request
    }
  }
  expect(walkIds.length).toBe(expectedWalk.length);
  expect(new Set(walkIds).size).toBe(walkIds.length);
  expect([...walkIds].sort()).toEqual(expectedWalk.map((item) => item.id).sort());
  const domElements = await page.locator('*').count();
  console.log(`n12 filtered list DOM element count=${domElements}`);
  expect(domElements).toBeLessThan(1500); // measured bound allows headroom above the 25-row results and filter controls

  // Search context can be paged independently. Open a page-three row and verify exact return restoration.
  if (await filterDisclosure.isVisible() && await filterDisclosure.getAttribute('aria-expanded') !== 'true') await filterDisclosure.click();
  await expect(repeatSelect).toBeVisible();
  await repeatSelect.selectOption('');
  await subjectSelect.selectOption('');
  await searchInput.fill('All items seed');
  await page.getByRole('button', { name: en['allItems.searchButton'], exact: true }).click();
  const searchSummary = await getSummary('q=All+items+seed');
  const searchTotal = searchSummary.needsAttention + searchSummary.inProgress + searchSummary.waiting + searchSummary.upcoming + searchSummary.paused;
  await expect(page.getByRole('heading', { level: 2, name: `Showing 1–25 of ${searchTotal}` })).toBeVisible();
  expect(searchTotal).toBeGreaterThan(50);
  await expect.poll(() => page.getByRole('button', { name: en['allItems.next'] }).count()).toBe(1);
  await page.getByRole('button', { name: en['allItems.next'] }).click();
  await expect(page.getByRole('heading', { level: 2, name: /Showing 26–50 of/ })).toBeVisible();
  await page.getByRole('button', { name: en['allItems.next'] }).click();
  await expect(page.getByRole('heading', { level: 2, name: /Showing 51–75 of/ })).toBeVisible();
  const beforeDetailUrl = new URL(page.url());
  const beforeDetailRows = await page.locator('[data-item-id]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-item-id')));
  await page.locator('[data-item-id]').first().getByRole('link').click();
  await page.getByRole('link', { name: en['itemDetail.backAllItems'], exact: true }).click();
  await expect(page).toHaveURL(beforeDetailUrl.toString());
  await expect.poll(() => page.locator('[data-item-id]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-item-id')))).toEqual(beforeDetailRows);

  // Archive one uniquely searched result through its detail screen, then verify the result/count update.
  await searchInput.fill('vymena filtru skoda 0000');
  await page.getByRole('button', { name: en['allItems.searchButton'], exact: true }).click();
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(1);
  const archivedSearchItem = page.getByRole('link', { name: 'Výměna filtru Škoda 0000' });
  await archivedSearchItem.click();
  await chooseDetailAction(page, en['subjects.archive']);
  await page.getByRole('link', { name: en['itemDetail.backAllItems'], exact: true }).click();
  await expect(page.getByRole('main').getByRole('heading', { name: en['allItems.noMatch'] })).toBeVisible();
  await expect(page.getByRole('main').getByRole('status').filter({ hasText: en['allItems.noMatch'] })).toHaveAttribute('aria-atomic', 'true');
  const recoveredFilters = page.locator('[data-all-items-filter-disclosure]');
  if (await recoveredFilters.isVisible() && await recoveredFilters.getAttribute('aria-expanded') !== 'true') await recoveredFilters.click();
  await statusSelect.selectOption('archived');
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(1);

  for (const width of [360, 768]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/items?q=LongUnbreakableHouseholdItemTitle');
    await expect(page.getByText(/LongUnbreakableHouseholdItemTitle/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${width}px All items overflow`).toBeLessThanOrEqual(0);
  }
  await chooseLocale(page, 'cs');
  await page.goto('/items');
  await expect(page.getByRole('heading', { level: 1, name: cs['allItems.title'] })).toBeVisible();
  await expect(page.getByLabel(cs['allItems.status.label']).getByRole('option', { name: new RegExp(cs['allItems.status.active']) })).toHaveCount(1);
  await chooseLocale(page, 'en');
  await page.goto('/items');
  await expect(page.getByRole('heading', { level: 1, name: en['allItems.title'] })).toBeVisible();
});
