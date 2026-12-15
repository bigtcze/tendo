import { expect } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { ownedHouseholdTest, required, row, waitForSettledHouseholdRequests } from './appPage';

const baseURL = required('E2E_BASE_URL');
const ownerLogin = required('E2E_SUBJECT_CREATE_OWNER_LOGIN');
const ownerPassword = required('E2E_EXISTING_PASSWORD');
const householdId = required('E2E_SUBJECT_CREATE_HOUSEHOLD_ID');
const subjectsPath = `/api/v1/households/${householdId}/subjects`;
const test = ownedHouseholdTest(baseURL, ownerLogin, ownerPassword);

const subjectKeys = ['archived', 'createdAt', 'id', 'linkedUserId', 'name', 'type', 'updatedAt'];
type ServerSubject = Record<string, unknown> & { id: string; name: string; type: string; archived: boolean };

async function serverSubjects(page: import('@playwright/test').Page, archived: boolean): Promise<ServerSubject[]> {
  const response = await page.request.get(`${subjectsPath}?archived=${archived}`);
  expect(response.status()).toBe(200);
  return ((await response.json()) as { items: ServerSubject[] }).items;
}

test('i. adding a person and a vehicle shows them and stores subjects without any account field', async ({ page }) => {
  await page.goto('/people');
  await page.getByRole('button', { name: en['subjects.add'], exact: true }).click();
  const form = page.getByRole('form', { name: en['subjects.add.formLabel'] });
  await form.getByLabel(en['subjects.name']).fill('Anička');
  await form.getByRole('radio', { name: en['subjects.type.person'] }).check();
  const createRequestPromise = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith(subjectsPath));
  await form.getByRole('button', { name: en['subjects.add.submit'] }).click();
  const createRequest = await createRequestPromise;
  const createBody = createRequest.postDataJSON() as { name: string; type: string };
  const createKey = createRequest.headers()['idempotency-key'];
  expect(createKey).toMatch(/^[0-9a-f]{32}$/);

  await expect(page.getByRole('status').filter({ hasText: 'Anička' })).toHaveText(
    en['subjects.notice.added'].replace('{{name}}', 'Anička'),
  );
  await expect(row(page, 'Anička')).toBeVisible();
  await expect(row(page, 'Anička')).toContainText(en['subjects.type.person']);

  const afterPerson = await serverSubjects(page, false);
  expect(afterPerson).toHaveLength(2);
  const anicka = afterPerson.find((entry) => entry.name === 'Anička')!;
  expect(anicka).toMatchObject({ name: 'Anička', type: 'person', archived: false, linkedUserId: null });
  expect(Object.keys(anicka).sort()).toEqual(subjectKeys);
  await expect(row(page, 'Anička')).not.toContainText(en['subjects.member']);
  expect(createBody).toEqual({ name: 'Anička', type: 'person' });
  const replay = await page.request.post(subjectsPath, {
    headers: { 'Idempotency-Key': createKey, Origin: new URL(page.url()).origin },
    data: createBody,
  });
  expect(replay.status()).toBe(201);
  expect((await replay.json() as { id: string }).id).toBe(anicka.id);
  const afterReplay = await serverSubjects(page, false);
  expect(afterReplay.filter((entry) => entry.name === 'Anička')).toHaveLength(1);

  await page.getByRole('button', { name: en['subjects.add'], exact: true }).click();
  const second = page.getByRole('form', { name: en['subjects.add.formLabel'] });
  await second.getByLabel(en['subjects.name']).fill('Octavia');
  await second.getByRole('radio', { name: en['subjects.type.vehicle'] }).check();
  await second.getByRole('button', { name: en['subjects.add.submit'] }).click();
  await expect(row(page, 'Octavia')).toBeVisible();
  await expect(row(page, 'Octavia')).toContainText(en['subjects.type.vehicle']);

  const both = await serverSubjects(page, false);
  expect(both.map((s) => `${s.name}:${s.type}`).sort()).toEqual([
    `${ownerLogin}:person`, 'Anička:person', 'Octavia:vehicle',
  ].sort());
  await waitForSettledHouseholdRequests(page);
});
