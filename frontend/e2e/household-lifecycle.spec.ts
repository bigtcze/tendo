import { expect, request as playwrightRequest, test, type APIRequestContext } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { acceptInvitationAsNewAccount, applyReadDelay, householdSelector, required, signInSession, trackInFlightApiFetches, waitForSettledHome } from './appPage';
import { pageLedger } from './pageLedger';

// Household rename and permanent deletion (#717) in the shared database. Every household this spec touches is one it
// creates, so no other spec's households or membership counts change.
//
// Setup, through real routes only:
// - the installation owner (`owner_e2e`, from onboarding) creates `kept` with itself as administrator;
// - a new administrator and a plain member join `kept` by real invitations, accepted at the public endpoint;
// - the owner creates `doomed` with the new administrator as its only administrator.
// The administrator's default is `kept` (the household it joined first), so the spec moves the default to `doomed`
// through the session route the switcher uses, then works in the Admin center.
//
// Not reached here: the single-household state (Delete disabled, 409 last_household). It needs the shared database to
// hold one household; its invariant is covered by the real-PostgreSQL backend tests and the component tests. The
// installation household screen's UI is covered by component tests; this spec checks its API grant once.
//
// Sign-ins: owner, new administrator, member. Invitation acceptances: two. Both are throttled, and the shared helpers
// wait the throttle out. The invitation is accepted from a fresh request context, so no acceptance signs in the owner.
test.use({ timezoneId: 'America/New_York' });

const baseURL = required('E2E_BASE_URL');
const ownerPassword = required('E2E_OWNER_PASSWORD');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const householdsPath = '/api/v1/admin/households';
const runId = crypto.randomUUID().replaceAll('-', '').slice(0, 8);
const adminLogin = `lifecycle_admin_${runId}`;
const memberLogin = `lifecycle_member_${runId}`;
const password = `${existingAccountPassword}-lifecycle`;
const keptName = `Životnost ${runId} zůstává`;
const keptNextName = `${keptName} 2`;
const doomedName = `Životnost ${runId} domácnost`;
const renamed = `Životnost ${runId} přejmenovaná`;
const keyHeader = () => crypto.randomUUID().replaceAll('-', '');

async function createHousehold(request: APIRequestContext, name: string, adminUserId: string): Promise<string> {
  const created = await request.post(householdsPath, {
    headers: { Origin: baseURL, 'Idempotency-Key': keyHeader() },
    data: { name, timezone: 'Europe/Prague', adminUserId },
  });
  expect(created.status(), `the owner creates ${name}`).toBe(201);
  return (await created.json() as { id: string }).id;
}

/** The invitation is made by an administrator of the household; it is accepted from a fresh context with no session. */
async function inviteAndAccept(request: APIRequestContext, householdId: string, login: string) {
  const invitation = await request.post(`/api/v1/households/${householdId}/invitations`, {
    headers: { Origin: baseURL, 'Idempotency-Key': keyHeader() }, data: {},
  });
  expect(invitation.status(), `${login} needs a real invitation`).toBe(201);
  const { token } = await invitation.json() as { token: string };
  const anonymous = await playwrightRequest.newContext({ baseURL });
  try {
    return await acceptInvitationAsNewAccount(anonymous, baseURL, token, login, password);
  } finally {
    await anonymous.dispose();
  }
}

test('the household administrator renames and deletes a household, and the API refuses members and stale versions', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await applyReadDelay(page.context());
  await trackInFlightApiFetches(page);
  const ledger = pageLedger(page, 'household lifecycle');

  // 1. The owner creates `kept`, reads it as an installation administrator, and takes a stale-version check on it.
  await signInSession(page.request, baseURL, 'owner_e2e', ownerPassword);
  const owner = await (await page.request.get('/api/v1/session')).json() as { userId: string };
  const keptId = await createHousehold(page.request, keptName, owner.userId);
  const instanceRead = await page.request.get(`${householdsPath}/${keptId}`);
  expect(instanceRead.status(), 'the installation grant reads the household').toBe(200);
  expect((await instanceRead.json() as { deletable?: boolean }).deletable, 'another household exists, so it is deletable').toBe(true);

  const keptRead = await page.request.get(`/api/v1/households/${keptId}`);
  expect(keptRead.status()).toBe(200);
  const keptTag = keptRead.headers()['etag'];
  expect(keptTag, 'the household carries a version tag').toBeTruthy();
  const keptRenamed = await page.request.patch(`/api/v1/households/${keptId}`, {
    headers: { Origin: baseURL, 'If-Match': keptTag }, data: { name: keptNextName },
  });
  expect(keptRenamed.status(), 'the current version renames').toBe(200);
  const stale = await page.request.patch(`/api/v1/households/${keptId}`, {
    headers: { Origin: baseURL, 'If-Match': keptTag }, data: { name: 'Nope' },
  });
  expect(stale.status(), 'the superseded version is refused').toBe(412);

  // 2. A new administrator and a plain member join `kept` by real invitations.
  const admin = await inviteAndAccept(page.request, keptId, adminLogin);
  expect(admin).toMatchObject({ householdId: keptId, role: 'member' });
  const member = await inviteAndAccept(page.request, keptId, memberLogin);
  expect(member).toMatchObject({ householdId: keptId, role: 'member' });

  // 3. The owner creates `doomed`, whose only administrator is the new administrator.
  const doomedId = await createHousehold(page.request, doomedName, admin.userId);

  // 4. A plain member of `kept` is refused the household's own writes: 403 admin_required, after a real read for the tag.
  const memberContext = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'America/New_York', storageState: { cookies: [], origins: [] } });
  try {
    await signInSession(memberContext.request, baseURL, memberLogin, password);
    const memberRead = await memberContext.request.get(`/api/v1/households/${keptId}`);
    expect(memberRead.status(), 'a member reads the household').toBe(200);
    const memberTag = memberRead.headers()['etag'];
    const refusedRename = await memberContext.request.patch(`/api/v1/households/${keptId}`, {
      headers: { Origin: baseURL, 'If-Match': memberTag }, data: { name: 'Nope' },
    });
    expect(refusedRename.status(), 'a member cannot rename').toBe(403);
    expect(await refusedRename.json()).toMatchObject({ code: 'admin_required' });
    const refusedDelete = await memberContext.request.delete(`/api/v1/households/${keptId}`, {
      headers: { Origin: baseURL, 'If-Match': memberTag },
    });
    expect(refusedDelete.status(), 'a member cannot delete').toBe(403);
    expect(await refusedDelete.json()).toMatchObject({ code: 'admin_required' });
  } finally {
    await memberContext.close();
  }

  // 5. The new administrator signs in. Its default is `kept`, so the spec moves the default to `doomed` as the switcher does.
  await page.context().clearCookies();
  await signInSession(page.request, baseURL, adminLogin, password);
  const switched = await page.request.patch('/api/v1/session', { headers: { Origin: baseURL }, data: { defaultHouseholdId: doomedId } });
  expect(switched.status(), 'the administrator moves its default to the new household').toBe(200);
  await page.goto('/');
  await waitForSettledHome(page, doomedName);

  // 6. Rename on Members, where a household administrator manages the household: the new name shows in the settings and
  //    in the switcher.
  await page.goto('/members');
  const settings = page.getByRole('region', { name: en['household.settings.title'] });
  await expect(settings).toBeVisible();
  await settings.getByRole('button', { name: en['household.settings.rename'], exact: true }).click();
  const renameDialog = page.getByRole('dialog');
  await expect(renameDialog.getByRole('heading', { name: en['household.rename.title'] })).toBeVisible();
  const field = renameDialog.getByLabel(en['household.rename.label'], { exact: true });
  await expect(field).toBeFocused();
  await field.fill(renamed);
  await renameDialog.getByRole('button', { name: en['household.rename.submit'], exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText(en['household.notice.renamed'].replace('{{household}}', renamed), { exact: true })).toBeVisible();
  await expect(settings.getByText(renamed, { exact: true })).toBeVisible();
  await expect(page.getByRole('banner').getByRole('button', { name: householdSelector(renamed) })).toBeVisible();

  // 6b. The time zone changes on the same screen: the saved zone shows in the settings and the server holds it.
  await settings.getByRole('button', { name: en['household.settings.timezoneChange'], exact: true }).click();
  const zoneDialog = page.getByRole('dialog');
  await expect(zoneDialog.getByRole('heading', { name: en['household.timezone.title'] })).toBeVisible();
  await zoneDialog.getByLabel(en['household.timezone.label'], { exact: true }).selectOption('America/New_York');
  await zoneDialog.getByRole('button', { name: en['household.timezone.submit'], exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(settings.getByText('New York', { exact: false })).toBeVisible();
  const zoned = await page.request.get(`/api/v1/households/${doomedId}`);
  expect(await zoned.json(), 'the saved zone is the server’s').toMatchObject({ timezone: 'America/New_York' });

  // 7. Delete is enabled (other households exist). At phone width the confirmation names the household, warns, and fits.
  const remove = settings.getByRole('button', { name: en['household.settings.delete'], exact: true });
  await expect(remove).toBeEnabled();
  await expect(remove).not.toHaveAttribute('aria-describedby', /.+/);
  await page.setViewportSize({ width: 390, height: 844 });
  await remove.click();
  const confirm = page.getByRole('dialog');
  await expect(confirm.getByRole('heading', { name: en['household.delete.title'].replace('{{household}}', renamed) })).toBeVisible();
  await expect(confirm).toContainText(en['household.delete.accounts']);
  const confirmButton = confirm.getByRole('button', { name: en['household.delete.confirm'], exact: true });
  await expect(confirmButton).toBeInViewport();
  const box = await confirmButton.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 390, 'the confirm button fits the 390 px width').toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '390 px page overflow').toBeLessThanOrEqual(0);
  await expectNoAxeViolations(page, 'household-delete-dialog-390');

  // 8. Desktop: Cancel leaves the household untouched and returns focus to the trigger.
  await page.setViewportSize({ width: 1440, height: 900 });
  await confirm.getByRole('button', { name: en['admin.action.cancel'], exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(remove).toBeFocused();
  await expect(page.getByRole('banner').getByRole('button', { name: householdSelector(renamed) })).toBeVisible();

  // 9. Confirm: the administrator lands on Home in its remaining household, which the notice names, and the deleted
  // household is gone from the switcher and no longer readable.
  await remove.click();
  await page.getByRole('dialog').getByRole('button', { name: en['household.delete.confirm'], exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await waitForSettledHome(page, keptNextName);
  await expect(page.getByText(en['home.notice.deleted.households'].replace('{{household}}', renamed), { exact: true })).toBeVisible();
  await expect(page.getByRole('banner').getByRole('button', { name: householdSelector(renamed) })).toHaveCount(0);
  const gone = await page.request.get(`/api/v1/households/${doomedId}`);
  expect(gone.status(), 'the deleted household is no longer readable').toBe(404);

  // Browser-side refusals are judged by the ledger; the API checks above are asserted directly, so none is expected here.
  ledger.assertClean([]);
});
