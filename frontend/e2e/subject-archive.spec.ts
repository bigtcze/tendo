import { expect } from '@playwright/test';
import { en } from '../src/i18n/en';
import { ownedHouseholdTest, required, row } from './appPage';

// Journey l: exercise People archive and restore with a dedicated runner-seeded owner/household. The two subjects
// are provisioned through the API, while archive/restore and their visible-list behavior remain real browser actions.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const householdId = required('E2E_SUBJECT_ARCHIVE_HOUSEHOLD_ID');
const ownerLogin = required('E2E_SUBJECT_ARCHIVE_OWNER_LOGIN');

const test = ownedHouseholdTest(baseURL, ownerLogin, existingAccountPassword);

test('l. archiving hides a subject, and Show archived lets you restore it', async ({ page }) => {
  type ServerSubject = { id: string; name: string };
  const subjectsPath = `/api/v1/households/${householdId}/subjects`;
  const serverSubjects = async (archived: boolean) => {
    const response = await page.request.get(`${subjectsPath}?archived=${archived}`);
    expect(response.status()).toBe(200);
    return ((await response.json()) as { items: ServerSubject[] }).items;
  };
  const createSubject = async (name: string, type: string, key: string) => {
    const response = await page.request.post(subjectsPath, {
      headers: { Origin: baseURL, 'Idempotency-Key': key },
      data: { name, type },
    });
    expect(response.status()).toBe(201);
    return await response.json() as ServerSubject;
  };
  const anicka = await createSubject('Anička', 'person', 'e2e-subject-archive-anicka');
  const octavia = await createSubject('Octavia RS', 'vehicle', 'e2e-subject-archive-octavia');

  await page.goto('/people');
  await expect(row(page, 'Anička')).toBeVisible();
  await expect(row(page, 'Octavia RS')).toBeVisible();

  // Archive lives inside the edit dialog (V3-11), never as a twin of Edit on every row.
  await page.getByRole('button', { name: en['subjects.edit.label'].replace('{name}', 'Octavia RS') }).click();
  const archiveForm = page.getByRole('dialog', { name: en['subjects.edit.label'].replace('{name}', 'Octavia RS') })
    .getByRole('form', { name: en['subjects.edit.label'].replace('{name}', 'Octavia RS') });
  await archiveForm.getByRole('button', { name: en['subjects.archive'], exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(
    page.getByRole('status').filter({ hasText: en['subjects.notice.archived'].replace('{name}', 'Octavia RS') }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: en['subjects.undo'] })).toBeVisible();
  await expect(row(page, 'Octavia RS')).toHaveCount(0);
  await expect(row(page, 'Anička')).toBeVisible();

  expect((await serverSubjects(true)).map((subject) => subject.name)).toEqual(['Octavia RS']);
  expect((await serverSubjects(false)).map((subject) => subject.name).sort()).toEqual([ownerLogin, 'Anička'].sort());

  await page.getByRole('button', { name: en['subjects.showArchived'] }).click();
  await expect(page.getByRole('heading', { level: 2, name: en['subjects.archived.title'] })).toBeVisible();
  await expect(row(page, 'Octavia RS')).toBeVisible();
  await page.getByRole('button', { name: en['subjects.restore.label'].replace('{name}', 'Octavia RS') }).click();
  await expect(row(page, 'Octavia RS')).toHaveCount(0);

  expect(await serverSubjects(true)).toEqual([]);
  const restoredSubjects = await serverSubjects(false);
  expect(restoredSubjects.map((subject) => subject.name).sort()).toEqual([ownerLogin, 'Anička', 'Octavia RS'].sort());
  expect(restoredSubjects.find((subject) => subject.name === 'Octavia RS')?.id).toBe(octavia.id);
  expect(restoredSubjects.find((subject) => subject.name === 'Anička')?.id).toBe(anicka.id);

  await page.getByRole('button', { name: en['subjects.showCurrent'] }).click();
  await expect(page.getByRole('heading', { level: 2, name: en['subjects.archived.title'] })).toHaveCount(0);
  await expect(row(page, 'Octavia RS')).toBeVisible();
  await expect(row(page, 'Anička')).toBeVisible();
});
