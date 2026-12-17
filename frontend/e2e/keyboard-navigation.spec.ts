import { expect } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { ownedHouseholdTest, required } from './appPage';

// n16b is one cohesive keyboard-only journey: the item is filed under the subject created in its People step.
// This dedicated runner-seeded household is not shared with later tests, so its created records need no archive cleanup.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const householdId = required('E2E_KEYBOARDNAV_HOUSEHOLD_ID');
const ownerLogin = required('E2E_KEYBOARDNAV_OWNER_LOGIN');
const test = ownedHouseholdTest(baseURL, ownerLogin, existingAccountPassword);

test('n16b. keyboard only: People add/type/edit/archive/undo, Members invite/revoke cancel/confirm, All items search/open/back', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const subjectsPath = `/api/v1/households/${householdId}/subjects`;
  const invitationsPath = `/api/v1/households/${householdId}/invitations`;
  const subjectName = 'Keyboard navigation shed';
  const renamedSubject = 'Keyboard navigation garden';
  const itemTitle = 'Keyboard navigation search target';
  const main = page.getByRole('main');
  const tabTo = async (target: import('@playwright/test').Locator, description: string) => {
    await expect(target, `${description} rendered`).toBeVisible();
    for (let i = 0; i < 200; i += 1) {
      if (await target.evaluate((element) => element === document.activeElement)) return;
      await page.keyboard.press('Tab');
    }
    throw new Error(`Could not tab to ${description} within 200 stops`);
  };
  const startFromTop = async () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const activeSubjects = async () => {
    const response = await page.request.get(subjectsPath, { params: { archived: 'false', limit: '100' } });
    expect(response.status()).toBe(200);
    return (await response.json()) as { items: Array<{ id: string; name: string; type: string; archived: boolean }>; nextCursor: string | null };
  };
  const invitationList = async () => {
    // Same filter as the Members UI, so the last API row is the last UI row.
    const response = await page.request.get(invitationsPath, { params: { limit: '100', includeExpired: 'false' } });
    expect(response.status()).toBe(200);
    return (await response.json()) as { items: Array<{ id: string; status: string }>; nextCursor: string | null };
  };
  // People: Add → name → type radio by arrow key → submit; Archive → Undo restores focus to the row; Edit → Save.
  const before = await activeSubjects();
  expect(before.items.length, 'n16b People fixture fits on the first UI page').toBeLessThan(50);
  await page.goto('/people');
  await expect(page.getByRole('heading', { level: 1, name: en['subjects.title'] })).toBeVisible();
  await startFromTop();
  await tabTo(main.getByRole('button', { name: en['subjects.add'], exact: true }), 'People Add');
  await page.keyboard.press('Enter');
  const addForm = main.getByRole('form', { name: en['subjects.add.formLabel'] });
  await expect(addForm.getByLabel(en['subjects.name'])).toBeFocused();
  await page.keyboard.type(subjectName);
  await tabTo(addForm.getByRole('radio', { name: en['subjects.type.person'] }), 'checked Person type');
  await page.keyboard.press('ArrowRight');
  await expect(addForm.getByRole('radio', { name: en['subjects.type.home'] })).toBeChecked();
  await tabTo(addForm.getByRole('button', { name: en['subjects.add.submit'], exact: true }), 'People submit');
  await page.keyboard.press('Enter');
  await expect(main.getByRole('status')).toContainText(en['subjects.notice.added'].replace('{{name}}', subjectName));
  const created = (await activeSubjects()).items.find((subject) => subject.name === subjectName);
  expect(created, 'n16b keyboard-added subject persisted').toMatchObject({ type: 'home', archived: false });
  const subjectId = created!.id;

  // The row's actions menu is the keyboard path to Edit: its trigger opens a group whose first row is Edit.
  const rowMenu = main.getByRole('button', { name: en['subjects.actions.label'].replace('{{name}}', subjectName), exact: true });
  await tabTo(rowMenu, 'Row actions before archive');
  await page.keyboard.press('Enter');
  await tabTo(main.getByRole('group', { name: en['subjects.actions.label'].replace('{{name}}', subjectName), exact: true }).getByRole('button', { name: en['subjects.edit'], exact: true }), 'Edit in row menu');
  await page.keyboard.press('Enter');
  const editDialogForm = main.getByRole('form', { name: en['subjects.edit.label'].replace('{{name}}', subjectName) });
  await expect(editDialogForm.getByLabel(en['subjects.name']), 'n16b edit dialog focuses the name').toBeFocused();
  // Close the dialog with Cancel (focus returns to the row's trigger), then archive from that trigger's menu.
  await tabTo(editDialogForm.getByRole('button', { name: en['subjects.cancel'], exact: true }), 'Cancel edit before archive');
  await page.keyboard.press('Enter');
  await expect(main.getByRole('button', { name: en['subjects.actions.label'].replace('{{name}}', subjectName), exact: true }), 'n16b cancel returns focus to the row').toBeFocused();
  await page.keyboard.press('Enter');
  await tabTo(main.getByRole('group', { name: en['subjects.actions.label'].replace('{{name}}', subjectName), exact: true }).getByRole('button', { name: en['subjects.archive'], exact: true }), 'Archive in row menu');
  await page.keyboard.press('Enter');
  await expect(main.getByRole('status')).toContainText(en['subjects.notice.archived'].replace('{{name}}', subjectName));
  expect((await activeSubjects()).items.some((subject) => subject.id === subjectId), 'n16b archived subject leaves active list').toBe(false);
  await tabTo(main.getByRole('button', { name: en['subjects.undo'], exact: true }), 'Undo archive');
  await page.keyboard.press('Enter');
  const editButton = main.getByRole('button', { name: en['subjects.actions.label'].replace('{{name}}', subjectName), exact: true });
  await expect(editButton, 'n16b undo returns focus to the restored row').toBeFocused();
  expect((await activeSubjects()).items.some((subject) => subject.id === subjectId), 'n16b undo restores subject').toBe(true);

  // Focus is back on the row's menu trigger, so reopen it and choose Edit from the keyboard, as before.
  await page.keyboard.press('Enter');
  await tabTo(main.getByRole('group', { name: en['subjects.actions.label'].replace('{{name}}', subjectName), exact: true }).getByRole('button', { name: en['subjects.edit'], exact: true }), 'Edit in row menu after undo');
  await page.keyboard.press('Enter');
  const editName = main.getByLabel(en['subjects.name']);
  await expect(editName).toBeFocused();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(renamedSubject);
  await tabTo(main.getByRole('button', { name: en['subjects.save'], exact: true }), 'People Save');
  await page.keyboard.press('Enter');
  await expect(main.getByRole('button', { name: en['subjects.actions.label'].replace('{{name}}', renamedSubject), exact: true }), 'n16b save returns focus to the row').toBeFocused();
  expect((await activeSubjects()).items.find((subject) => subject.id === subjectId), 'n16b keyboard rename persisted').toMatchObject({ name: renamedSubject, type: 'home' });

  // Members: Create invitation link focuses the link; Revoke → Cancel restores focus; Revoke → Yes revokes.
  const invitationsBefore = await invitationList();
  expect(invitationsBefore.nextCursor, 'n16b invitations fit on one API page').toBeNull();
  expect(invitationsBefore.items.length, 'n16b invitations fit on the first UI page').toBeLessThan(49);
  await page.goto('/members');
  await expect(page.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
  await startFromTop();
  await tabTo(main.getByRole('button', { name: en['members.invite.action'], exact: true }), 'Create invitation link');
  await page.keyboard.press('Enter');
  const link = main.getByLabel(en['members.invite.link']);
  await expect(link, 'n16b new invite link takes focus').toBeFocused();
  await expect(link).toHaveValue(/\/invite#/);
  const added = (await invitationList()).items.filter((invitation) => !invitationsBefore.items.some((old) => old.id === invitation.id));
  expect(added, 'n16b exactly one invitation created').toHaveLength(1);
  expect(added[0]!.status).toBe('pending');
  const invitationRows = main.getByRole('heading', { name: en['members.invitations.title'], exact: true }).locator('xpath=following-sibling::ul[1]/li');
  const newestRow = invitationRows.last(); // invitations are listed oldest first by ID
  const revoke = newestRow.getByRole('button', { name: en['members.invitation.revoke'], exact: true });
  await tabTo(revoke, 'Revoke newest invitation');
  await page.keyboard.press('Enter');
  await expect(newestRow.getByRole('button', { name: en['members.invitation.yes'], exact: true }), 'n16b confirm takes focus').toBeFocused();
  await page.keyboard.press('Tab');
  await expect(newestRow.getByRole('button', { name: en['members.invitation.cancel'], exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(revoke, 'n16b cancel restores focus to Revoke').toBeFocused();
  expect((await invitationList()).items.find((invitation) => invitation.id === added[0]!.id)?.status, 'n16b cancel keeps invitation pending').toBe('pending');
  await page.keyboard.press('Enter');
  await expect(newestRow.getByRole('button', { name: en['members.invitation.yes'], exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  // The Members notice container (role=status, tabIndex=-1) receives focus, not <body>.
  const revokedNotice = main.getByRole('status').filter({ hasText: en['members.invite.revoked'] });
  await expect(revokedNotice).toHaveCount(1);
  await expect(revokedNotice, 'n16b revoke notice takes focus').toBeFocused();
  expect((await invitationList()).items.find((invitation) => invitation.id === added[0]!.id)?.status, 'n16b keyboard revoke persisted').toBe('revoked');

  // All items: search field → Enter applies q; result link → detail heading; Back link restores the filtered URL.
  const create = await page.request.post(`/api/v1/households/${householdId}/items`, {
    headers: { Origin: baseURL, 'Idempotency-Key': `e2e-keyboard-navigation-${crypto.randomUUID()}` },
    data: { title: itemTitle, subjectId },
  });
  expect(create.status()).toBe(201);
  const itemId = ((await create.json()) as { id: string }).id;
  const persistedItem = await page.request.get(`/api/v1/households/${householdId}/items/${itemId}`);
  expect(persistedItem.status()).toBe(200);
  expect(await persistedItem.json()).toMatchObject({ title: itemTitle, subjectId, done: false });
  await page.goto('/items');
  await expect(page.getByRole('heading', { level: 1, name: en['allItems.title'] })).toBeVisible();
  await startFromTop();
  const search = main.getByRole('searchbox', { name: en['allItems.search'], exact: true });
  await tabTo(search, 'All items search');
  await page.keyboard.type(itemTitle);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/[?&]q=Keyboard\+navigation\+search\+target/);
  const result = main.getByRole('link', { name: itemTitle, exact: true });
  await expect(main.getByRole('region', { name: en['allItems.results'] }).getByRole('link')).toHaveCount(1);
  await tabTo(result, 'search result');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: itemTitle })).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`/items/${itemId}$`));
  await startFromTop();
  await tabTo(page.getByRole('link', { name: en['itemDetail.backAllItems'], exact: true }), 'Back to all items');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/items\?q=Keyboard\+navigation\+search\+target$/);
  await expect(main.getByRole('searchbox', { name: en['allItems.search'], exact: true })).toHaveValue(itemTitle);
  await expect(main.getByRole('link', { name: itemTitle, exact: true })).toBeVisible();
});
