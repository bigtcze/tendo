import { expect } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { assertFieldsAtLeast16px } from './visual/capture';
import { chooseRowAction, ownedHouseholdTest, required, waitForSettledHouseholdRequests } from './appPage';

const baseURL = required('E2E_BASE_URL');
const ownerLogin = required('E2E_MEMBER_PROFILE_OWNER_LOGIN');
const memberLogin = required('E2E_MEMBER_PROFILE_MEMBER_LOGIN');
const ownerPassword = required('E2E_EXISTING_PASSWORD');
const householdId = required('E2E_MEMBER_PROFILE_HOUSEHOLD_ID');
const test = ownedHouseholdTest(baseURL, ownerLogin, ownerPassword);

test('n8b. member profiles are name-only, and an unlinked person can be reassociated without a merge', async ({ page }) => {
  await page.goto('/people');
  await expect(page.getByRole('heading', { level: 1, name: en['subjects.title'] })).toBeVisible();
  await waitForSettledHouseholdRequests(page);
  const subjectRow = (name: string) => page.getByRole('listitem').filter({ has: page.locator('[data-subject-name]', { hasText: name }) });
  const memberMarker = (login: string) => en['subjects.member.row'].replace('{{login}}', login);
  const editLabel = (name: string) => en['subjects.edit.label'].replace('{{name}}', name);
  const version = (etag: string | undefined) => Number((etag ?? '').replaceAll('"', ''));
  const saveSubject = async (form: ReturnType<typeof page.getByRole>) => {
    const responsePromise = page.waitForResponse((response) => response.request().method() === 'PATCH' && new URL(response.url()).pathname.includes('/subjects/'));
    await form.getByRole('button', { name: en['subjects.save'] }).click();
    const response = await responsePromise;
    expect(response.status()).toBe(200);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    return response.request().postDataJSON() as Record<string, unknown>;
  };
  const openSubjectEdit = async (name: string) => {
    await chooseRowAction(page, name, 'subjects.edit');
    const dialog = page.getByRole('dialog', { name: editLabel(name) });
    return { dialog, form: dialog.getByRole('form', { name: editLabel(name) }) };
  };

  const memberResponse = await page.request.get(`/api/v1/households/${householdId}/members`);
  expect(memberResponse.status()).toBe(200);
  const member = ((await memberResponse.json()) as { items: Array<{ userId: string; login: string }> }).items.find((entry) => entry.login === memberLogin);
  expect(member).toBeDefined();

  // The seeded owner and ordinary member each have exactly one linked person profile.
  await expect(subjectRow(ownerLogin)).toContainText(memberMarker(ownerLogin));
  await expect(subjectRow(member!.login)).toContainText(memberMarker(member!.login));

  // A member's profile is locked to its name: no type, account selector or archive.
  // The row's menu offers Edit for the member's own person, and never Archive.
  const ownerMenuTrigger = en['subjects.actions.label'].replace('{{name}}', ownerLogin);
  await page.getByRole('main').getByRole('button', { name: ownerMenuTrigger, exact: true }).click();
  const ownerMenu = page.getByRole('group', { name: ownerMenuTrigger, exact: true });
  await expect(ownerMenu.getByRole('button', { name: en['subjects.edit'], exact: true })).toBeVisible();
  await expect(ownerMenu.getByRole('button', { name: en['subjects.archive'], exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  const ownerEdit = await openSubjectEdit(ownerLogin);
  await expect(ownerEdit.form.getByRole('radiogroup')).toHaveCount(0);
  await expect(ownerEdit.form.getByRole('combobox')).toHaveCount(0);
  await expect(ownerEdit.form.getByText(en['subjects.member.editHint'])).toBeVisible();
  await ownerEdit.form.getByLabel(en['subjects.name']).fill('Owner profile');
  expect(await saveSubject(ownerEdit.form)).toEqual({ name: 'Owner profile' });
  await expect(subjectRow('Owner profile')).toContainText(memberMarker(ownerLogin));
  await waitForSettledHouseholdRequests(page);
  const ownerRestore = await openSubjectEdit('Owner profile');
  await ownerRestore.form.getByLabel(en['subjects.name']).fill(ownerLogin);
  expect(await saveSubject(ownerRestore.form)).toEqual({ name: ownerLogin });
  await expect(subjectRow(ownerLogin)).toContainText(memberMarker(ownerLogin));
  await waitForSettledHouseholdRequests(page);

  // New people are ordinary, unlinked records: the create form has no account field.
  const manualName = 'N8b manual person';
  await page.getByRole('button', { name: en['subjects.add'], exact: true }).click();
  const add = page.getByRole('form', { name: en['subjects.add.formLabel'] });
  await expect(add.getByRole('combobox')).toHaveCount(0);
  await expect(add.getByText(en['subjects.member.editHint'])).toHaveCount(0);
  await add.getByLabel(en['subjects.name']).fill(manualName);
  await add.getByRole('button', { name: en['subjects.add.submit'] }).click();
  await expect(subjectRow(manualName)).toContainText(en['subjects.type.person']);
  await expect(subjectRow(manualName).locator('[data-subject-member]')).toHaveCount(0);
  await waitForSettledHouseholdRequests(page);
  const subjectsResponse = await page.request.get(`/api/v1/households/${householdId}/subjects?archived=false`);
  expect(subjectsResponse.status()).toBe(200);
  const manual = ((await subjectsResponse.json()) as { items: Array<{ id: string; name: string; type: string; linkedUserId: string | null; archived: boolean }> }).items.find((entry) => entry.name === manualName);
  expect(manual).toMatchObject({ type: 'person', linkedUserId: null, archived: false });
  const manualPath = `/api/v1/households/${householdId}/subjects/${manual!.id}`;
  const manualCurrent = await page.request.get(manualPath);
  expect(manualCurrent.status()).toBe(200);

  const itemTitle = 'N8b item keeps its subject';
  const itemResponse = await page.request.post(`/api/v1/households/${householdId}/items`, {
    headers: { Origin: baseURL, 'Idempotency-Key': 'e2e-member-profile-transfer-item' },
    data: { title: itemTitle, subjectId: manual!.id, recurrence: null },
  });
  expect(itemResponse.status()).toBe(201);
  const transferItem = await itemResponse.json() as { id: string };

  const memberPersonPath = `/api/v1/households/${householdId}/members/${member!.userId}/person`;
  const currentPersonResponse = await page.request.get(memberPersonPath);
  expect(currentPersonResponse.status()).toBe(200);
  const currentPerson = await currentPersonResponse.json() as { id: string; name: string };

  const manualEdit = await openSubjectEdit(manualName);
  await manualEdit.dialog.getByRole('button', { name: en['subjects.transfer.action'], exact: true }).click();
  const memberSelect = manualEdit.dialog.getByRole('combobox', { name: en['subjects.transfer.memberLabel'] });
  await expect(memberSelect).toBeVisible();
  await assertFieldsAtLeast16px(page, 'person transfer member select');
  await memberSelect.selectOption(member!.userId);
  await expect(manualEdit.dialog.getByText(en['subjects.transfer.confirm'].replace('{{name}}', manualName)
    .replace('{{login}}', member!.login).replace('{{current}}', currentPerson.name))).toBeVisible();
  await page.setViewportSize({ width: 360, height: 740 });
  try {
    await expect(memberSelect).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '360px transfer overflow').toBeLessThanOrEqual(0);
  } finally { await page.setViewportSize({ width: 1280, height: 720 }); }

  const putPromise = page.waitForRequest((request) => request.method() === 'PUT' && new URL(request.url()).pathname === memberPersonPath);
  const transferResponsePromise = page.waitForResponse((response) => response.request().method() === 'PUT' && new URL(response.url()).pathname === memberPersonPath);
  await manualEdit.dialog.getByRole('button', { name: en['subjects.transfer.confirmAction'] }).click();
  const put = await putPromise;
  expect((await transferResponsePromise).status()).toBe(200);
  expect(put.postDataJSON()).toEqual({
    subjectId: manual!.id,
    subjectVersion: version(manualCurrent.headers()['etag']),
    currentSubjectId: currentPerson.id,
    currentSubjectVersion: version(currentPersonResponse.headers()['etag']),
  });

  await expect(page.getByRole('status').filter({ hasText: en['subjects.notice.transferred']
    .replace('{{name}}', manualName).replace('{{login}}', member!.login).replace('{{previous}}', currentPerson.name) })).toBeVisible();
  await expect(subjectRow(manualName)).toContainText(memberMarker(member!.login));
  await expect(subjectRow(currentPerson.name)).toBeVisible();
  await expect(subjectRow(currentPerson.name).locator('[data-subject-member]')).toHaveCount(0);

  await waitForSettledHouseholdRequests(page);
  const memberPersonAfter = await page.request.get(memberPersonPath);
  expect(memberPersonAfter.status()).toBe(200);
  expect(await memberPersonAfter.json()).toMatchObject({
    id: manual!.id, name: manualName, type: 'person', linkedUserId: member!.userId, archived: false,
  });
  const previousAfter = await page.request.get(`/api/v1/households/${householdId}/subjects/${currentPerson.id}`);
  expect(previousAfter.status()).toBe(200);
  expect(await previousAfter.json()).toMatchObject({
    id: currentPerson.id, name: currentPerson.name, type: 'person', linkedUserId: null, archived: false,
  });
  const transferredItem = await page.request.get(`/api/v1/households/${householdId}/items/${transferItem.id}`);
  expect(transferredItem.status()).toBe(200);
  expect(await transferredItem.json()).toMatchObject({ id: transferItem.id, subjectId: manual!.id, title: itemTitle });

  await page.setViewportSize({ width: 360, height: 740 });
  try {
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  } finally { await page.setViewportSize({ width: 1280, height: 720 }); }
});
