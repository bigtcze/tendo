import { expect } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { ownedHouseholdTest, required, waitForSettledHome } from './appPage';
import { linkedPersonId, serverCompletions, serverItem } from './itemsApi';

// n16: standalone keyboard-only add, Done/Undo, open, edit and save flow.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const householdId = required('E2E_KEYBOARD_HOUSEHOLD_ID');
const ownerLogin = required('E2E_KEYBOARD_OWNER_LOGIN');
const test = ownedHouseholdTest(baseURL, ownerLogin, existingAccountPassword);

test('n16. keyboard only: add, complete, undo, open, edit and save an item', async ({ page }) => {
  const originalTitle = 'Keyboard journey unique item';
  const savedTitle = 'Keyboard journey renamed item';
  const ownerSubjectId = await linkedPersonId(page.request, householdId, ownerLogin);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
  await waitForSettledHome(page, `${ownerLogin} household`);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const pressTabUntil = async (predicate: (name: string) => boolean, description: string) => {
    for (let i = 0; i < 200; i += 1) {
      const active = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement | null;
        return element ? (element.getAttribute('aria-label') || element.innerText || element.getAttribute('title') || element.tagName).trim() : '';
      });
      if (predicate(active)) return;
      await page.keyboard.press('Tab');
    }
    throw new Error(`Could not tab to ${description} within 200 stops`);
  };

  await pressTabUntil((name) => name === en['items.add'], 'Add item');
  await page.keyboard.press('Enter');
  const main0 = () => page.getByRole('main');
  const form = main0().getByRole('form', { name: en['items.add.formLabel'] });
  await expect(form.getByLabel(en['items.title'])).toBeFocused();
  await page.keyboard.type(originalTitle);
  await page.keyboard.press('Tab'); // subject select
  await page.keyboard.press('Home');
  await page.keyboard.press('Tab'); // next form control: responsible select or submit
  // Focus the submit button by tabbing the remaining controls, without DOM focus helpers.
  for (let i = 0; i < 12; i += 1) {
    const active = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || (document.activeElement as HTMLElement | null)?.innerText?.trim() || '');
    if (active === en['items.add.submit']) break;
    await page.keyboard.press('Tab');
  }
  const activeSubmit = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || (document.activeElement as HTMLElement | null)?.innerText?.trim() || '');
  expect(activeSubmit).toContain(en['items.add.submit']);
  await page.keyboard.press('Enter');
  await expect(form).toHaveCount(0);
  await expect(main0().getByRole('button', { name: en['items.add'], exact: true })).toBeFocused();
  await expect(page.getByRole('main').getByRole('listitem').filter({ hasText: originalTitle })).toBeVisible();

  const main = page.getByRole('main');
  const itemRow = main.getByRole('listitem').filter({ hasText: originalTitle });
  const tabToRowButton = async (name: string) => {
    for (let i = 0; i < 200; i += 1) {
      const activeName = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement | null;
        return element ? (element.getAttribute('aria-label') || element.innerText || element.getAttribute('title') || '').trim() : '';
      });
      if (activeName === name || activeName.includes(name)) return;
      await page.keyboard.press('Tab');
    }
    throw new Error(`Could not tab to ${name}`);
  };
  await tabToRowButton(en['items.done.label'].replace('{{title}}', originalTitle));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: originalTitle })).toContainText(en['items.notice.done'].replace('{{title}}', originalTitle));
  // The notice itself is the focused element (the card carries tabindex -1 and role=status), so Undo is the next
  // Tab stop and the outcome is announced from the control the reader is standing on.
  await expect.poll(() => page.evaluate(() => {
    const active = document.activeElement;
    if (!active) return '';
    const status = active.matches('[role="status"]') ? active : active.querySelector('[role="status"]');
    return status?.textContent ?? '';
  })).toContain(en['items.notice.done'].replace('{{title}}', originalTitle));
  await pressTabUntil((name) => name === en['items.undo'], 'Undo');
  await page.keyboard.press('Enter');
  await expect(itemRow).toBeVisible();
  await expect(itemRow.getByRole('button', { name: en['items.done.label'].replace('{{title}}', originalTitle) })).toBeFocused();

  const titleLink = main.getByRole('link', { name: en['itemDetail.open'].replace('{{title}}', originalTitle), exact: true });
  for (let i = 0; i < 200 && !(await titleLink.evaluate((element) => element === document.activeElement)); i += 1) await page.keyboard.press('Tab');
  await expect(titleLink).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: originalTitle })).toBeFocused();
  // Edit lives in the adjacent More actions menu: reach the trigger, open it, then reach Edit as its first row.
  await pressTabUntil((name) => name === en['itemDetail.moreActions'], 'More actions');
  await page.keyboard.press('Enter');
  await pressTabUntil((name) => name === en['itemDetail.edit.button'], 'Edit');
  await page.keyboard.press('Enter');
  const editForm = page.getByRole('main').getByRole('form', { name: en['itemDetail.edit.formLabel'] });
  const titleInput = editForm.getByLabel(en['items.title']);
  await expect(titleInput).toBeFocused();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(savedTitle);
  await expect(titleInput).toBeFocused();
  await expect(titleInput).toHaveValue(savedTitle);
  // Save is reached through the form's normal tab order; submitting with Enter is equivalent to activating the focused submit.
  await page.keyboard.press('Tab');
  for (let i = 0; i < 16; i += 1) {
    const name = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || (document.activeElement as HTMLElement | null)?.innerText?.trim() || '');
    if (name === en['itemDetail.save']) break;
    await page.keyboard.press('Tab');
  }
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || (document.activeElement as HTMLElement | null)?.innerText?.trim() || '')).toContain(en['itemDetail.save']);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: savedTitle })).toBeVisible();
  await expect(page.getByRole('main').getByRole('status').filter({ hasText: en['itemDetail.updated'] })).toBeFocused();

  const saved = await serverItem(page.request, householdId, savedTitle);
  expect(saved.done).toBe(false);
  const persistedItem = await page.request.get(`/api/v1/households/${householdId}/items/${saved.id}`);
  expect(persistedItem.status()).toBe(200);
  expect(await persistedItem.json()).toMatchObject({ title: savedTitle, subjectId: ownerSubjectId, done: false });
  const completions = await serverCompletions(page.request, householdId, saved.id);
  expect(completions).toHaveLength(1);
  expect(completions[0]!.undoneAt).not.toBeNull();
});
