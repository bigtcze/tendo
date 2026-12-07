import { expect, test as base, type Page } from '@playwright/test';
import { en } from '../src/i18n/en';
import { applyReadDelay, ownerSessionState, required, row, trackInFlightApiFetches, type SessionState } from './appPage';
import { pageLedger } from './pageLedger';

const baseURL = required('E2E_BASE_URL');
const ownerLogin = required('E2E_SUBJECT_EDIT_OWNER_LOGIN');
const ownerPassword = required('E2E_EXISTING_PASSWORD');
const subjectsPath = `/api/v1/households/${required('E2E_SUBJECT_EDIT_HOUSEHOLD_ID')}/subjects`;

// Both tests use the same seeded owner but a fresh context and a different vehicle. Neither needs another test's edit.
const test = base.extend<object, { ownerState: SessionState }>({
  ownerState: [async ({ browser }, provide) => {
    await provide(await ownerSessionState(browser, baseURL, ownerLogin, ownerPassword));
  }, { scope: 'worker', timeout: 90_000 }],
  storageState: async ({ ownerState }, provide) => { await provide(ownerState); },
  context: async ({ context }, provide) => {
    await applyReadDelay(context);
    await provide(context);
  },
});
test.use({ locale: 'en-US', timezoneId: 'America/New_York' });

async function createVehicle(page: Page, name: string, key: string) {
  const created = await page.request.post(subjectsPath, {
    headers: { Origin: baseURL, 'Idempotency-Key': key },
    data: { name, type: 'vehicle' },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json() as { id: string };
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  return { id, path: `${subjectsPath}/${id}` };
}

const editLabel = (name: string) => en['subjects.edit.label'].replace('{name}', name);

test('j. renaming a vehicle saves it and advances the server version', async ({ page }) => {
  await trackInFlightApiFetches(page);
  const ledger = pageLedger(page, 'vehicle rename');
  const { id, path } = await createVehicle(page, 'Octavia', 'e2e-subject-rename');
  const initial = await page.request.get(path);
  expect(initial.headers()['etag']).toBe('"1"');

  await page.goto('/people');
  await page.getByRole('button', { name: editLabel('Octavia'), exact: true }).click();
  const form = page.getByRole('form', { name: editLabel('Octavia'), exact: true });
  await form.getByLabel(en['subjects.name']).fill('Octavia Combi');
  await form.getByRole('button', { name: en['subjects.save'] }).click();

  await expect(row(page, 'Octavia Combi')).toBeVisible();
  await expect(page.getByRole('form')).toHaveCount(0);

  const after = await page.request.get(path);
  expect(after.status()).toBe(200);
  expect(after.headers()['etag']).toBe('"2"');
  expect(await after.json()).toMatchObject({ id, name: 'Octavia Combi', type: 'vehicle', archived: false });
  ledger.assertClean([]);
});

test('k. a stale save gets a conflict notice and never overwrites the newer server name', async ({ page }) => {
  await trackInFlightApiFetches(page);
  const ledger = pageLedger(page, 'stale vehicle edit');
  const { id, path } = await createVehicle(page, 'Fabia', 'e2e-subject-stale-edit');
  const before = await page.request.patch(path, {
    headers: { 'If-Match': '"1"', Origin: baseURL },
    data: { name: 'Fabia Combi' },
  });
  expect(before.status()).toBe(200);
  expect(before.headers()['etag']).toBe('"2"');

  await page.goto('/people');
  await page.getByRole('button', { name: editLabel('Fabia Combi'), exact: true }).click();
  const form = page.getByRole('form', { name: editLabel('Fabia Combi'), exact: true });
  await expect(form.getByLabel(en['subjects.name'])).toHaveValue('Fabia Combi');

  const outOfBand = await page.request.patch(path, {
    headers: { 'If-Match': '"2"', Origin: baseURL },
    data: { name: 'Fabia Wagon' },
  });
  expect(outOfBand.status()).toBe(200);
  expect(outOfBand.headers()['etag']).toBe('"3"');

  ledger.allow(path, 412);
  await form.getByLabel(en['subjects.name']).fill('Fabia RS');
  await form.getByRole('button', { name: en['subjects.save'] }).click();

  await expect(page.getByText(en['subjects.notice.conflict'])).toBeVisible();
  await expect(
    page.getByText(en['subjects.notice.yourEntry'].replace('{name}', `Fabia RS (${en['subjects.type.vehicle']})`)),
  ).toBeVisible();
  const latestForm = page.getByRole('form', { name: editLabel('Fabia Wagon'), exact: true });
  await expect(latestForm.getByLabel(en['subjects.name'])).toHaveValue('Fabia Wagon');

  const unchanged = await page.request.get(path);
  expect(unchanged.headers()['etag']).toBe('"3"');
  expect(await unchanged.json()).toMatchObject({ id, name: 'Fabia Wagon' });

  await latestForm.getByLabel(en['subjects.name']).fill('Fabia RS');
  await latestForm.getByRole('button', { name: en['subjects.save'] }).click();
  await expect(row(page, 'Fabia RS')).toBeVisible();
  await expect(page.getByRole('form')).toHaveCount(0);

  const saved = await page.request.get(path);
  expect(saved.headers()['etag']).toBe('"4"');
  expect(await saved.json()).toMatchObject({ id, name: 'Fabia RS', archived: false });
  ledger.assertClean([`PATCH ${path} 412`]);
});
