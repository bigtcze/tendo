import { expect, type Request } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { ownedHouseholdTest, required, waitForSettledHome } from './appPage';
import { linkedPersonId } from './itemsApi';

// n13: Home loads subject labels in id batches for the rows it renders only, an archived subject still resolves
// through that batch, Show more fetches just the newly seen subjects, and the add form's chooser walks the complete
// active catalogue; its catalogue requests never ask for archived subjects. This spec owns a runner-seeded household and owner
// (scripts/e2e_db_fixtures.py); the test provisions its own subjects and 30 in-progress items through that owner's
// API session, so every subject Home can render or offer is one the household itself holds.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const householdId = required('E2E_LABELS_HOUSEHOLD_ID');
const labelsLogin = required('E2E_LABELS_OWNER_LOGIN');
const labelsHouseholdName = `${labelsLogin} household`;

const test = ownedHouseholdTest(baseURL, labelsLogin, existingAccountPassword);

test('n13. home batch-loads labels only for rendered subjects, including archived references', async ({ page }) => {
  type HomeItem = { id: string; title: string; subjectId: string };
  const subjectRequests: URL[] = [];
  const onSubjectRequest = (req: Request) => {
    const url = new URL(req.url());
    if (req.method() === 'GET' && url.pathname === `/api/v1/households/${householdId}/subjects`) subjectRequests.push(url);
  };
  await page.goto('/');
  await waitForSettledHome(page, labelsHouseholdName);
  // Three active subjects for the rows to cycle through; besides them the household holds only the owner's person.
  const subjects: Array<{ id: string; name: string }> = [];
  for (const [name, type] of [['N13 cottage', 'home'], ['N13 van', 'vehicle'], ['N13 cat', 'pet']] as const) {
    const created = await page.request.post(`/api/v1/households/${householdId}/subjects`, { headers: { Origin: baseURL, 'Idempotency-Key': `e2e-n13-subject-${type}` }, data: { name, type } });
    expect(created.status()).toBe(201);
    subjects.push(await created.json() as { id: string; name: string });
  }
  const extraSubjectResponse = await page.request.post(`/api/v1/households/${householdId}/subjects`, { headers: { Origin: baseURL, 'Idempotency-Key': 'e2e-n13-extra-subject' }, data: { name: 'N13 extra active subject', type: 'vehicle' } });
  expect(extraSubjectResponse.status()).toBe(201);
  const extraSubject = await extraSubjectResponse.json() as { id: string };
  const extraSubjectId = extraSubject.id;
  const archiveResponse = await page.request.post(`/api/v1/households/${householdId}/subjects`, { headers: { Origin: baseURL, 'Idempotency-Key': 'e2e-n13-archived-subject' }, data: { name: 'N13 archived reference', type: 'home' } });
  expect(archiveResponse.status()).toBe(201);
  const archivedSubject = await archiveResponse.json() as { id: string; name: string };
  const archivedSubjectId = archivedSubject.id;

  const sessionResponse = await page.request.get('/api/v1/session');
  expect(sessionResponse.status()).toBe(200);
  const ownerId = (await sessionResponse.json() as { userId: string }).userId;
  const visibleTitles: string[] = [];
  for (let index = 0; index < 30; index++) {
    const subjectId = index === 0 ? archivedSubject.id : index === 25 ? extraSubject.id : subjects[index % subjects.length]!.id;
    const title = `N13 rendered ${String(index).padStart(2, '0')}`;
    const created = await page.request.post(`/api/v1/households/${householdId}/items`, { headers: { Origin: baseURL, 'Idempotency-Key': `e2e-n13-create-${index}` }, data: { title, subjectId, ...(index % 9 === 0 ? { responsibleUserId: ownerId } : {}) } });
    expect(created.status()).toBe(201);
    const createdItem = await created.json() as HomeItem;
    visibleTitles.push(title);
    const currentItem = await page.request.get(`/api/v1/households/${householdId}/items/${createdItem.id}`);
    expect(currentItem.status()).toBe(200);
    const moved = await page.request.patch(`/api/v1/households/${householdId}/items/${createdItem.id}`, { headers: { Origin: baseURL, 'If-Match': currentItem.headers()['etag']! }, data: { workflowState: 'in_progress' } });
    expect(moved.status()).toBe(200);
  }
  const archiveSubjectCurrent = await page.request.get(`/api/v1/households/${householdId}/subjects/${archivedSubject.id}`);
  expect(archiveSubjectCurrent.status()).toBe(200);
  const archived = await page.request.patch(`/api/v1/households/${householdId}/subjects/${archivedSubject.id}`, { headers: { Origin: baseURL, 'If-Match': archiveSubjectCurrent.headers()['etag']! }, data: { archived: true } });
  expect(archived.status()).toBe(200);

  page.on('request', onSubjectRequest);
  await page.goto('/');
  await waitForSettledHome(page, labelsHouseholdName);
  const main = page.getByRole('main');
  await expect(main.getByRole('listitem').filter({ hasText: visibleTitles[0]! })).toBeVisible();
  const renderedSubjectIDs = await main.locator('[data-item-id]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-item-id')!));
  const renderedItems = await Promise.all(renderedSubjectIDs.map(async (id) => {
    const response = await page.request.get(`/api/v1/households/${householdId}/items/${id}`);
    expect(response.status()).toBe(200);
    return await response.json() as HomeItem;
  }));
  const initialUniqueSubjects = new Set(renderedItems.map((item) => item.subjectId));
  expect(initialUniqueSubjects.size).toBe(4);
  // The household is this test's own, so the first page renders exactly its archived subject and the three it cycles.
  expect([...initialUniqueSubjects].sort()).toEqual([archivedSubjectId, ...subjects.map((subject) => subject.id)].sort());
  const archivedRowSubject = main.locator('li[data-item-id]').filter({ hasText: visibleTitles[0]! }).locator('[data-subject-pill]').first();
  await expect(archivedRowSubject).toBeVisible();
  // V4 shows the subject as its own pill; an archived subject still resolves through the label batch.
  await expect(archivedRowSubject).toHaveText(archivedSubject.name);
  await expect.poll(() => subjectRequests.length).toBe(2 * Math.ceil(initialUniqueSubjects.size / 100));
  expect(subjectRequests.every((url) => url.searchParams.has('id'))).toBe(true);
  expect(subjectRequests.filter((url) => url.searchParams.get('archived') === 'true')).toHaveLength(Math.ceil(initialUniqueSubjects.size / 100));
  expect(subjectRequests.filter((url) => url.searchParams.get('archived') === 'false')).toHaveLength(Math.ceil(initialUniqueSubjects.size / 100));
  for (const url of subjectRequests) for (const id of url.searchParams.getAll('id')) expect(initialUniqueSubjects.has(id)).toBe(true);

  const beforeMore = subjectRequests.length;
  const more = main.locator('[data-group-more="inProgress"]');
  await expect(more).toHaveCount(1);
  await more.click();
  await expect(main.getByRole('listitem').filter({ hasText: visibleTitles[25]! })).toBeVisible();
  const allRenderedIDs = await main.locator('[data-item-id]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-item-id')!));
  const allRenderedItems = await Promise.all(allRenderedIDs.map(async (id) => {
    const response = await page.request.get(`/api/v1/households/${householdId}/items/${id}`);
    expect(response.status()).toBe(200);
    return await response.json() as HomeItem;
  }));
  const newlySeen = [...new Set(allRenderedItems.map((item) => item.subjectId))].filter((id) => !initialUniqueSubjects.has(id));
  expect(newlySeen).toContain(extraSubjectId);
  expect(newlySeen).toEqual([extraSubjectId]);
  await expect.poll(() => subjectRequests.length).toBe(beforeMore + (newlySeen.length ? 2 : 0));
  for (const url of subjectRequests.slice(beforeMore)) {
    expect(url.searchParams.getAll('id').sort()).toEqual(newlySeen.sort());
    expect(url.searchParams.get('archived')).toMatch(/^(true|false)$/);
  }

  const expectedActiveIDs: string[] = [];
  for (let cursor: string | null = null, pages = 0; ; pages++) {
    expect(pages).toBeLessThan(50);
    const walk = await page.request.get(`/api/v1/households/${householdId}/subjects?archived=false&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    expect(walk.status()).toBe(200);
    const body = await walk.json() as { items: Array<{ id: string }>; nextCursor: string | null };
    expectedActiveIDs.push(...body.items.map((entry) => entry.id));
    if (!body.nextCursor) break;
    cursor = body.nextCursor;
  }
  expect(expectedActiveIDs).toContain(extraSubjectId);
  expect(expectedActiveIDs).not.toContain(archivedSubjectId);
  // The active catalogue is exactly the owner's linked person, the three cycled subjects and the extra one.
  const ownerPersonId = await linkedPersonId(page.request, householdId, labelsLogin);
  expect([...expectedActiveIDs].sort()).toEqual([ownerPersonId, ...subjects.map((subject) => subject.id), extraSubjectId].sort());
  const expectedActiveCount = expectedActiveIDs.length;
  const beforeAdd = subjectRequests.length;
  await main.getByRole('button', { name: en['items.add'], exact: true }).click();
  await expect(page.getByRole('form', { name: en['items.add.formLabel'] })).toBeVisible();
  await expect.poll(() => subjectRequests.length).toBe(beforeAdd + Math.ceil(expectedActiveCount / 100));
  const activeCatalogueRequests = subjectRequests.slice(beforeAdd);
  expect(activeCatalogueRequests).toHaveLength(Math.ceil(expectedActiveCount / 100));
  expect(activeCatalogueRequests.every((url) => !url.searchParams.has('id') && url.searchParams.get('archived') === 'false')).toBe(true);
  expect(subjectRequests.filter((url) => !url.searchParams.has('id') && url.searchParams.get('archived') === 'true')).toHaveLength(0);
  const chooser = page.getByRole('form', { name: en['items.add.formLabel'] }).getByLabel(en['items.subject'], { exact: true });
  const chooserIDs = await chooser.locator('option').evaluateAll((nodes) => nodes.map((node) => (node as HTMLOptionElement).value));
  expect([...chooserIDs].sort()).toEqual([...expectedActiveIDs].sort());
  await page.getByRole('dialog').locator('header button[aria-label="Close"]').click();
});
