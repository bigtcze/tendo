import { expect } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { chooseDetailAction, ownedHouseholdTest, required, row, waitForSettledHome, waitForSettledHouseholdRequests } from './appPage';
import { serverItem } from './itemsApi';

// A one-off assignment journey in its own runner-seeded household. The ordinary member is seeded independently of
// the invitation flows in journey.spec.ts; the owner remains the only browser session needed to assign the item.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const householdId = required('E2E_ASSIGNMENT_HOUSEHOLD_ID');
const ownerLogin = required('E2E_ASSIGNMENT_OWNER_LOGIN');
const memberLogin = required('E2E_ASSIGNMENT_MEMBER_LOGIN');
const householdName = `${ownerLogin} household`;
const test = ownedHouseholdTest(baseURL, ownerLogin, existingAccountPassword);

test('n8. an owner assigns a member to an item and can clear the assignment', async ({ page }) => {
  await page.goto('/');
  await waitForSettledHome(page, householdName);
  const memberResponse = await page.request.get(`/api/v1/households/${householdId}/members`);
  expect(memberResponse.status()).toBe(200);
  const member = ((await memberResponse.json()) as { items: Array<{ userId: string; login: string; role: string }> }).items.find((entry) => entry.login === memberLogin);
  expect(member).toBeDefined();
  expect(member!.role).toBe('member');
  const title = 'Responsible member journey item';
  await page.getByRole('button', { name: en['items.add'], exact: true }).click();
  const form = page.getByRole('form', { name: en['items.add.formLabel'] });
  await form.getByLabel(en['items.title']).fill(title);
  await form.getByLabel(en['items.subject'], { exact: true }).selectOption({ label: ownerLogin });
  await form.getByLabel(en['items.responsible.label']).selectOption(member!.userId);
  await form.getByRole('button', { name: en['items.add.submit'] }).click();
  await expect(page.getByRole('form', { name: en['items.add.formLabel'] })).toHaveCount(0);
  // Home is the owner's Overview (own and unassigned items), so the item assigned to the member is not on it. Its
  // assignee label is checked on All items below. The Home row controls are checked on an unassigned item the owner
  // still sees, so Done stays secondary to Add item on Home without weakening that check.
  await expect(row(page, title)).toHaveCount(0);
  const ownRowTitle = 'Unassigned journey row';
  await page.getByRole('button', { name: en['items.add'], exact: true }).click();
  const ownForm = page.getByRole('form', { name: en['items.add.formLabel'] });
  await ownForm.getByLabel(en['items.title']).fill(ownRowTitle);
  await ownForm.getByLabel(en['items.subject'], { exact: true }).selectOption({ label: ownerLogin });
  await ownForm.getByRole('button', { name: en['items.add.submit'] }).click();
  await expect(page.getByRole('form', { name: en['items.add.formLabel'] })).toHaveCount(0);
  const ownRowDone = row(page, ownRowTitle).getByRole('button', { name: en['items.done.label'].replace('{{title}}', ownRowTitle), exact: true });
  // The row action is its own control and does not borrow the shared Button's primary styling.
  await expect(ownRowDone).toHaveAttribute('data-action', 'done');
  await expect(ownRowDone).not.toHaveAttribute('data-variant');
  await expect(page.getByRole('button', { name: en['items.add'], exact: true })).toHaveAttribute('data-variant', 'primary');
  await page.getByRole('navigation', { name: en['nav.label'] }).getByRole('link', { name: en['nav.allItems'] }).click();
  await expect(row(page, title)).toContainText(en['items.responsible.read'].replace('{{name}}', member!.login));
  const created = await serverItem(page.request, householdId, title);
  await row(page, title).locator(`a[href="/items/${created.id}"]`).click();
  const responsible = page.locator('[data-item-fact="responsible"]');
  await expect(responsible.locator('dt')).toHaveText(en['itemDetail.fact.responsible']);
  await expect(responsible.locator('dd')).toHaveText(member!.login);
  expect(created.responsibleUserId).toBe(member!.userId);
  await chooseDetailAction(page, en['itemDetail.edit.button']);
  const edit = page.getByRole('form', { name: en['itemDetail.edit.formLabel'] });
  await edit.getByLabel(en['items.responsible.label']).selectOption('');
  await edit.getByRole('button', { name: en['itemDetail.save'] }).click();
  // The read view is unmounted while the edit dialog is open: wait for the saved read view before asserting absence.
  await expect(edit).toHaveCount(0);
  await expect(page.getByText(en['itemDetail.updated'], { exact: true })).toBeVisible();
  await expect(page.locator('[data-item-fact="responsible"]')).toHaveCount(0);
  expect((await serverItem(page.request, householdId, title)).responsibleUserId).toBeNull();
  // Wait for follow-up reads to settle before the exact response ledger is checked.
  await waitForSettledHouseholdRequests(page);
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});
