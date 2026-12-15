import { expect, test } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { pageLedger } from './pageLedger';
import { required, row, signInSession, trackInFlightApiFetches } from './appPage';
import { linkedPersonId, serverItem } from './itemsApi';

// n10: a foreign household's items, subjects and households look exactly like missing data to this owner. The
// household is a runner-seeded, isolated one (scripts/e2e_db_fixtures.py), so the only items and people it lists are
// the ones this spec provisions. It signs in as its own seeded owner in its own context and touches no journey state.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const foreignHouseholdId = required('E2E_FOREIGN_HOUSEHOLD_ID');
const foreignSubjectId = required('E2E_FOREIGN_SUBJECT_ID');
const foreignItemId = required('E2E_FOREIGN_ITEM_ID');
const householdId = required('E2E_TENANCY_HOUSEHOLD_ID');
const ownerLogin = required('E2E_TENANCY_OWNER_LOGIN');
const itemTitle = 'Tenancy isolation item';

test('n10. foreign household and resource access is indistinguishable from missing data', async ({ browser }) => {
  // The sign-in poll waits up to 75 s for the throttle, so this budget is longer than that: the poll then fails with
  // its own message instead of the test timeout.
  test.setTimeout(90_000);
  const context = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'America/New_York' });
  const page = await context.newPage();
  await trackInFlightApiFetches(page);
  const ledger = pageLedger(page, 'n10');
  // The deep link to the foreign item answers 404 once (the detail screen's lookup); nothing else may fail.
  const foreignDetailPath = `/api/v1/households/${householdId}/items/${foreignItemId}`;
  const revokeDeepLink = ledger.allow(foreignDetailPath, 404);
  try {
    await signInSession(page.request, baseURL, ownerLogin, existingAccountPassword);
    // The owner's own item, provisioned explicitly so the list checks below have a real row to find.
    const created = await page.request.post(`/api/v1/households/${householdId}/items`, {
      headers: { Origin: baseURL, 'Idempotency-Key': 'e2e-tenancy-n10-item' },
      data: { title: itemTitle, subjectId: await linkedPersonId(page.request, householdId, ownerLogin), recurrence: null },
    });
    expect(created.status()).toBe(201);

    const deepLink = await page.goto(`/items/${foreignItemId}`);
    expect(deepLink?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1, name: en['itemDetail.gone'], exact: true })).toBeVisible();
    await expect(page.getByText(en['itemDetail.goneBody'], { exact: true })).toBeVisible();
    const browserText = await page.locator('body').innerText();
    expect(browserText).not.toContain('Foreign gutter check');
    expect(browserText).not.toContain('Foreign cottage');
    revokeDeepLink();

    await page.goto('/');
    await expect(page.getByRole('listitem').filter({ hasText: itemTitle }).first()).toBeVisible();
    await expect(page.locator('body')).not.toContainText('Foreign gutter check');
    await expect(page.locator('body')).not.toContainText('Foreign cottage');
    await page.goto('/people');
    await expect(page.getByRole('heading', { level: 1, name: en['subjects.title'] })).toBeVisible();
    await expect(row(page, ownerLogin)).toBeVisible();
    await expect(page.locator('body')).not.toContainText('Foreign gutter check');
    await expect(page.locator('body')).not.toContainText('Foreign cottage');

    const missingId = '01890000-0000-7000-8000-000000000000';
    const missing = await page.request.get(`/api/v1/households/${missingId}`);
    expect(missing.status()).toBe(404);
    expect(missing.headers()['content-type']).toBe('application/problem+json');
    const baseline = await missing.json() as Record<string, unknown>;
    expect(baseline).toEqual({ type: 'about:blank', title: 'Not Found', status: 404, code: 'not_found' });
    const mutationHeaders = { Origin: baseURL, 'If-Match': '"1"' };
    const attempts = [
      await page.request.get(`/api/v1/households/${foreignHouseholdId}`),
      await page.request.get(`/api/v1/households/${foreignHouseholdId}/subjects`),
      await page.request.get(`/api/v1/households/${foreignHouseholdId}/items`),
      await page.request.get(`/api/v1/households/${foreignHouseholdId}/members`),
      await page.request.get(`/api/v1/households/${foreignHouseholdId}/items/${foreignItemId}`),
      await page.request.get(`/api/v1/households/${foreignHouseholdId}/items/${foreignItemId}/completions`),
      await page.request.get(`/api/v1/households/${householdId}/items/${foreignItemId}`),
      await page.request.get(`/api/v1/households/${householdId}/subjects/${foreignSubjectId}`),
      await page.request.patch(`/api/v1/households/${householdId}/items/${foreignItemId}`, { headers: mutationHeaders, data: { title: 'Hijack' } }),
      await page.request.patch(`/api/v1/households/${foreignHouseholdId}/items/${foreignItemId}`, { headers: mutationHeaders, data: { title: 'Hijack' } }),
      await page.request.post(`/api/v1/households/${foreignHouseholdId}/items/${foreignItemId}/completions`, { headers: { ...mutationHeaders, 'Idempotency-Key': 'e2e-foreign-completion' }, data: {} }),
      await page.request.post(`/api/v1/households/${foreignHouseholdId}/subjects`, { headers: { Origin: baseURL, 'Idempotency-Key': 'e2e-foreign-subject' }, data: { name: 'Hijack subject', type: 'home' } }),
      await page.request.patch(`/api/v1/households/${foreignHouseholdId}/subjects/${foreignSubjectId}`, { headers: mutationHeaders, data: { archived: true } }),
    ];
    for (const response of attempts) {
      expect(response.status(), response.url()).toBe(404);
      expect(response.headers()['etag'], response.url()).toBeUndefined();
      expect(response.headers()['content-type'], response.url()).toBe('application/problem+json');
      expect(await response.json(), response.url()).toEqual(baseline);
    }

    const listPaths = [
      `/api/v1/households/${householdId}/items?archived=false`,
      `/api/v1/households/${householdId}/items?archived=true`,
      `/api/v1/households/${householdId}/items?done=true`,
      `/api/v1/households/${householdId}/subjects?archived=false`,
      `/api/v1/households/${householdId}/subjects?archived=true`,
    ];
    for (const path of listPaths) {
      const response = await page.request.get(path);
      expect(response.status(), path).toBe(200);
      const body = JSON.stringify(await response.json());
      expect(body).not.toContain(foreignItemId);
      expect(body).not.toContain(foreignSubjectId);
    }
    expect((await serverItem(page.request, householdId, itemTitle)).title).toBe(itemTitle);
    // The ledger is exact: the one foreign deep-link 404 (allowed above, then revoked) and nothing else.
    ledger.assertClean([`GET ${foreignDetailPath} 404`]);
  } finally {
    await context.close();
  }
});
