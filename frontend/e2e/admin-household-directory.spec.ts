import { expect, test, type Request } from '@playwright/test';
import cs from '../src/i18n/locales/cs.json' with { type: 'json' };
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { applyReadDelay, chooseLocale, escapeRegExp, householdRowName, required, signInSession, trackInFlightApiFetches, waitForSettledHome, waitForSettledHouseholdRequests } from './appPage';
import { pageLedger } from './pageLedger';
import { waitForSettledAnimations } from './motion';

test.use({ locale: 'en-US' });

const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const unknownHouseholdId = '6d1f0b7a-0000-4000-8000-000000000000';

test('n7d. the installation administrator lists every household and manages household accounts without opening them', async ({ page }) => {
  test.setTimeout(120_000);
  await applyReadDelay(page.context());
  await trackInFlightApiFetches(page);
  const ledger = pageLedger(page, 'admin household directory');
  const directoryHouseholdId = required('E2E_ADMIN_HOUSEHOLD_DIRECTORY_HOUSEHOLD_ID');
  const directoryAdminLogin = required('E2E_ADMIN_HOUSEHOLD_DIRECTORY_ADMIN_LOGIN');
  const memberLogin = required('E2E_ADMIN_HOUSEHOLD_DIRECTORY_MEMBER_LOGIN');
  const foreignHouseholdId = required('E2E_ADMIN_HOUSEHOLD_DIRECTORY_FOREIGN_HOUSEHOLD_ID');
  const foreignAdminLogin = required('E2E_ADMIN_HOUSEHOLD_DIRECTORY_FOREIGN_ADMIN_LOGIN');
  // The fixture names each isolated household `<login> household` (scripts/e2e_db_fixtures.py). The foreign one instead
  // carries the longest name the server accepts as one unbroken token, which must wrap at 320 px (#680).
  const directoryHouseholdName = `${directoryAdminLogin} household`;
  const foreignHouseholdName = required('E2E_ADMIN_HOUSEHOLD_DIRECTORY_FOREIGN_HOUSEHOLD_NAME');
  expect([...foreignHouseholdName], 'the foreign household name has the maximum length').toHaveLength(100);
  expect(foreignHouseholdName, 'the foreign household name is one unbroken token').toMatch(/^\S+$/);
  await signInSession(page.request, baseURL, directoryAdminLogin, existingAccountPassword);
  const session = await page.request.get('/api/v1/session');
  expect(session.status()).toBe(200);
  expect(await session.json()).toMatchObject({ instanceAdmin: true, defaultHouseholdId: directoryHouseholdId });
  const adminHouseholdsPath = '/api/v1/admin/households';
  const unknownAccountsPath = `${adminHouseholdsPath}/${unknownHouseholdId}/accounts`;
  const foreignAccountsPath = `${adminHouseholdsPath}/${foreignHouseholdId}/accounts`;
  const promoteLabel = (login: string) => en['admin.action.promoteLabel'].replace('{{login}}', login);
  const demoteLabel = (login: string) => en['admin.action.demoteLabel'].replace('{{login}}', login);
  const removeLabel = (login: string) => en['admin.action.removeLabel'].replace('{{login}}', login);
  const leaveLabel = (login: string) => en['admin.action.leaveLabel'].replace('{{login}}', login);
  /** The role the installation's own account route reports: the UI change is only proven once it is persisted. */
  const installedRole = async (login: string) => {
    const response = await page.request.get(`${adminHouseholdsPath}/${directoryHouseholdId}/accounts?limit=50`);
    expect(response.status()).toBe(200);
    const items = (await response.json() as { items: Array<{ login: string; role: string }> }).items;
    return items.find((item) => item.login === login)?.role;
  };

  // Every section link is a 44 px target in both languages; the Czech labels are the short ones ("Účty").
  let czechFailure: unknown;
  await chooseLocale(page, 'cs');
  try {
    await page.goto('/admin/households');
    await expect(page.getByRole('heading', { level: 1, name: cs['install.page.title'] })).toBeVisible();
    // The installation sections are the switcher's only links: Households, Accounts and AI apps.
    const czechSwitcher = page.getByRole('navigation', { name: cs['admin.sections.label'] });
    await expect(czechSwitcher.getByRole('link')).toHaveCount(3);
    // The page's entry animation translates the links; mid-flight a 44 px link measures 43.99998 px.
    await waitForSettledAnimations(page);
    const czechSections = await czechSwitcher.getByRole('link')
      .evaluateAll((nodes) => nodes.map((node) => {
        const box = node.getBoundingClientRect();
        return { name: node.textContent ?? '', width: box.width, height: box.height };
      }));
    expect(czechSections).toHaveLength(3);
    for (const section of czechSections) {
      expect(section.width, `Czech admin section ${section.name} width`).toBeGreaterThanOrEqual(44);
      expect(section.height, `Czech admin section ${section.name} height`).toBeGreaterThanOrEqual(44);
    }
  } catch (error) { czechFailure = error; }
  // Every later step reads the owner's page in English; a cleanup failure never hides the check's own failure.
  try { await chooseLocale(page, 'en'); } catch (error) { czechFailure ??= error; }
  if (czechFailure) throw czechFailure;

  // The navigation's Admin center entry is the one way to the installation list; it shows only for the installation grant.
  await page.goto('/');
  await waitForSettledHome(page, directoryHouseholdName);
  const householdNav = page.getByRole('navigation', { name: en['nav.label'] });
  await householdNav.getByRole('link', { name: en['nav.adminInstallation'], exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/households$/);
  const switcher = page.getByRole('navigation', { name: en['admin.sections.label'] });
  await expect(switcher.getByRole('link')).toHaveCount(3);
  await expect(switcher.getByRole('link', { name: en['admin.sections.households'], exact: true })).toHaveAttribute('aria-current', 'page');
  await switcher.getByRole('link', { name: en['admin.sections.households'], exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/households$/);
  await expect(page.getByRole('heading', { level: 1, name: en['install.page.title'] })).toBeVisible();
  await expect(switcher.getByRole('link', { name: en['admin.sections.households'], exact: true })).toHaveAttribute('aria-current', 'page');

  // The rendered list is the real installation: this administrator's own household plus every other seeded household,
  // and no row the server did not report.
  const listedResponse = await page.request.get(`${adminHouseholdsPath}?limit=50`);
  expect(listedResponse.status()).toBe(200);
  const listedBody = await listedResponse.json() as { items: Array<{ id: string; name: string }>; nextCursor: string | null };
  expect(listedBody.nextCursor, 'dedicated installation fixtures fit on the first page').toBeNull();
  const listed = listedBody.items;
  expect(listed.some((entry) => entry.id === directoryHouseholdId && entry.name === directoryHouseholdName), 'own household is listed').toBe(true);
  expect(listed.some((entry) => entry.id === foreignHouseholdId && entry.name === foreignHouseholdName), 'the seeded foreign household is listed').toBe(true);
  expect(listed.length, 'the seeded installation holds more than one household').toBeGreaterThanOrEqual(2);
  const main = page.getByRole('main');
  const householdList = main.getByRole('list', { name: en['install.title'] });
  await expect(householdList.getByRole('listitem')).toHaveCount(listed.length);
  for (const entry of listed) {
    await expect(householdList.getByRole('listitem').filter({ hasText: entry.name }).getByRole('link', { name: householdRowName(entry.name) })).toBeVisible();
  }
  await expectNoAxeViolations(page, 'admin-installation-households');

  // This administrator's own row opens that household's account list; since B2b the rows are actionable from here.
  // The probe starts before that click, so the detail load itself is covered.
  const ownHouseholdAccountRequests: string[] = [];
  const recordOwnHouseholdAccountRoutes = (request: Request) => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.startsWith(`/api/v1/households/${directoryHouseholdId}/accounts`)) {
      ownHouseholdAccountRequests.push(`${request.method()} ${pathname}`);
    }
  };
  page.on('request', recordOwnHouseholdAccountRoutes);
  await householdList.locator(`li[data-install-household-id="${directoryHouseholdId}"]`).getByRole('link', { name: householdRowName(directoryHouseholdName) }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/households/${directoryHouseholdId}$`));
  await expect(page.getByRole('heading', { level: 1, name: directoryHouseholdName })).toBeVisible();
  const accounts = main.getByRole('list', { name: en['admin.list.title'] });
  const accountRow = (login: string) => accounts.locator('li[data-install-account-id]').filter({ has: page.locator('[data-install-login]', { hasText: new RegExp(`^${escapeRegExp(login)}$`) }) });
  const ownerRow = accountRow(directoryAdminLogin);
  const memberRow = accountRow(memberLogin);
  await expect(ownerRow.locator('[data-install-login]')).toHaveText(directoryAdminLogin);
  await expect(memberRow.locator('[data-install-login]')).toHaveText(memberLogin);
  await expect(ownerRow).toContainText(en['members.role.admin']);
  await expect(ownerRow).toContainText(en['admin.signIn.password']);
  await expect(memberRow).toContainText(en['members.role.member']);
  await expect(memberRow).toContainText(en['admin.signIn.password']);
  // Each row carries the same two membership actions as on the household's Members page: a role change and a
  // membership change. The viewer's own row asks about leaving, never about removing someone else.
  await expect(ownerRow.getByRole('button')).toHaveCount(2);
  await expect(memberRow.getByRole('button')).toHaveCount(2);
  await expect(ownerRow.getByRole('button', { name: demoteLabel(directoryAdminLogin), exact: true })).toBeVisible();
  await expect(ownerRow.getByRole('button', { name: leaveLabel(directoryAdminLogin), exact: true })).toBeVisible();
  await expect(ownerRow.getByRole('button', { name: removeLabel(directoryAdminLogin) })).toHaveCount(0);
  await expect(memberRow.getByRole('button', { name: promoteLabel(memberLogin), exact: true })).toBeVisible();
  await expect(memberRow.getByRole('button', { name: removeLabel(memberLogin), exact: true })).toBeVisible();
  await expect(memberRow.getByRole('button', { name: leaveLabel(memberLogin) })).toHaveCount(0);
  await expect(accounts.getByRole('link')).toHaveCount(0);
  await expectNoAxeViolations(page, 'admin-installation-household');

  // V5-10 B2b: a change made here really lands in the household, and it uses the installation's account routes
  // only. The viewer's own default-household provider read (`GET /api/v1/households/{id}`) is expected here; its
  // Admin account routes are not. The confirmation dialog is scanned open, and confirming proves the round trip.
  try {
    await memberRow.getByRole('button', { name: promoteLabel(memberLogin), exact: true }).click();
    const promoteDialog = page.getByRole('dialog');
    await expect(promoteDialog.getByRole('heading', { name: en['admin.dialog.promote.title'].replace('{{login}}', memberLogin) })).toBeVisible();
    await expectNoAxeViolations(page, 'admin-installation-household-dialog');
    await promoteDialog.getByRole('button', { name: en['admin.action.promote'], exact: true }).click();
    await expect(page.getByText(en['admin.notice.promoted'].replace('{{login}}', memberLogin))).toBeVisible();
    await expect(memberRow).toContainText(en['members.role.admin']);
    expect(await installedRole(memberLogin), 'the promotion is persisted').toBe('admin');

    // Demote back at once. The member is left exactly as found, and the final read asserts that rather than
    // trusting it: every later step sees the directory member as a member.
    await memberRow.getByRole('button', { name: demoteLabel(memberLogin), exact: true }).click();
    const demoteDialog = page.getByRole('dialog');
    await expect(demoteDialog.getByRole('heading', { name: en['admin.dialog.demote.title'].replace('{{login}}', memberLogin) })).toBeVisible();
    await demoteDialog.getByRole('button', { name: en['admin.action.demote'], exact: true }).click();
    await expect(page.getByText(en['admin.notice.demoted'].replace('{{login}}', memberLogin))).toBeVisible();
    await expect(memberRow).toContainText(en['members.role.member']);
    expect(await installedRole(memberLogin), 'the demotion is persisted').toBe('member');
  } finally {
    page.off('request', recordOwnHouseholdAccountRoutes);
  }
  expect(ownHouseholdAccountRequests, 'installation detail never uses the household Admin account routes').toEqual([]);

  await page.getByRole('link', { name: en['install.household.back'], exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/households$/);
  await expect(page.getByRole('heading', { level: 1, name: en['install.page.title'] })).toBeVisible();
  await expect(householdList.getByRole('listitem')).toHaveCount(listed.length);

  // The foreign household has only its seeded administrator, so the deterministic action is the last-administrator
  // refusal; there is nothing to restore. The probe starts before the click, so the detail load is covered too.
  const foreignHouseholdRouteRequests: string[] = [];
  const recordHouseholdRoute = (request: Request) => {
    const pathname = new URL(request.url()).pathname;
    if (pathname === `/api/v1/households/${foreignHouseholdId}` || pathname.startsWith(`/api/v1/households/${foreignHouseholdId}/`)) {
      foreignHouseholdRouteRequests.push(`${request.method()} ${pathname}`);
    }
  };
  page.on('request', recordHouseholdRoute);
  try {
    const foreignRowLink = householdList.locator(`li[data-install-household-id="${foreignHouseholdId}"]`).getByRole('link', { name: householdRowName(foreignHouseholdName) });
    await foreignRowLink.click();
    await expect(page).toHaveURL(new RegExp(`/admin/households/${foreignHouseholdId}$`));
    await expect(page.getByRole('heading', { level: 1, name: foreignHouseholdName })).toBeVisible();
    const foreignAccounts = main.getByRole('list', { name: en['admin.list.title'] });
    await expect(foreignAccounts.getByRole('listitem')).toHaveCount(1);
    const soleAdminRow = foreignAccounts.getByRole('listitem').first();
    await expect(soleAdminRow).toContainText(foreignAdminLogin);
    await expect(soleAdminRow).toContainText(en['members.role.admin']);
    const foreignUserId = await soleAdminRow.getAttribute('data-install-account-id');
    if (!foreignUserId) throw new Error('the foreign household row carries no account id');

    // Demoting the only administrator is disabled before any request, with the reason visible and attached to the
    // control: the row and this screen stay exactly as they were.
    const soleDemote = soleAdminRow.getByRole('button', { name: demoteLabel(foreignAdminLogin), exact: true });
    await expect(soleDemote).toBeDisabled();
    const soleReason = soleAdminRow.getByText(en['admin.error.lastAdmin'], { exact: true });
    await expect(soleReason).toBeVisible();
    const soleReasonId = await soleReason.getAttribute('id');
    expect(soleReasonId, 'the visible reason has an id the control describes').toBeTruthy();
    await expect(soleDemote).toHaveAttribute('aria-describedby', soleReasonId!);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: foreignHouseholdName })).toBeVisible();
    // The server keeps the guard: a direct demotion is refused with last_admin. This is a page.request call, which
    // the page ledger does not record, so it needs no allowance.
    const refusalPath = `${foreignAccountsPath}/${foreignUserId}`;
    const currentForeign = await page.request.get(refusalPath);
    expect(currentForeign.status()).toBe(200);
    const refusedDemotion = await page.request.patch(refusalPath, {
      headers: { Origin: baseURL, 'If-Match': currentForeign.headers()['etag']! },
      data: { role: 'member' },
    });
    expect(refusedDemotion.status()).toBe(409);
    expect((await refusedDemotion.json()).code).toBe('last_admin');
    // The refusal changed nothing in the installation's own read either, not just in the rendered row.
    const foreignAfterRefusal = await page.request.get(`${foreignAccountsPath}?limit=50`);
    expect(foreignAfterRefusal.status()).toBe(200);
    const foreignAfter = (await foreignAfterRefusal.json() as { items: Array<{ login: string; role: string }> }).items;
    expect(foreignAfter.find((item) => item.login === foreignAdminLogin)?.role, 'the refusal left the sole administrator an administrator').toBe('admin');

    await page.getByRole('link', { name: en['install.household.back'], exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/households$/);
  } finally {
    page.off('request', recordHouseholdRoute);
  }
  expect(foreignHouseholdRouteRequests, 'managing the foreign household from the installation screen makes no requests to its ordinary household routes').toEqual([]);

  // 320 CSS px: neither the list nor the detail scrolls sideways. Both geometry reads wait for the entry animation,
  // which translates the content while a route is settling.
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(householdList.getByRole('listitem').first()).toBeVisible();
  await waitForSettledAnimations(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '320px household list overflow').toBeLessThanOrEqual(0);
  // The maximum-length unbroken name wraps inside the viewport in full (#680): the link stays a 44 px target, the
  // name is neither clipped nor cut short, and it really breaks over several lines instead of hiding the excess.
  const longRowLink = householdList.locator(`li[data-install-household-id="${foreignHouseholdId}"]`).getByRole('link', { name: householdRowName(foreignHouseholdName) });
  await expect(longRowLink.locator('[data-install-household-name]')).toHaveText(foreignHouseholdName);
  const longRow = await longRowLink.evaluate((link) => {
    // The name is its own span inside the link; measuring it (not the `max-w-full` link box) is what sees an overflow.
    const name = link.querySelector('[data-install-household-name]');
    if (!(name instanceof HTMLElement)) throw new Error('the row link holds its name in a named span');
    const nameBox = name.getBoundingClientRect();
    const style = getComputedStyle(name);
    return {
      left: nameBox.left, right: nameBox.right, height: link.getBoundingClientRect().height, viewport: window.innerWidth,
      clipped: name.scrollWidth - name.clientWidth, lines: Math.round(nameBox.height / parseFloat(style.lineHeight)),
      textOverflow: style.textOverflow,
    };
  });
  expect(longRow.left, '320px long household name starts inside the viewport').toBeGreaterThanOrEqual(0);
  expect(longRow.right, '320px long household name ends inside the viewport').toBeLessThanOrEqual(longRow.viewport);
  expect(longRow.clipped, '320px long household name is not clipped').toBeLessThanOrEqual(0);
  expect(longRow.textOverflow, '320px long household name has no ellipsis').toBe('clip');
  expect(longRow.lines, '320px long household name wraps').toBeGreaterThan(1);
  expect(longRow.height, '320px long household row link touch target').toBeGreaterThanOrEqual(44);
  // The chevron stays on screen beside the wrapped name, and a press in the row's trailing padding, past the chevron's
  // edge, still opens the household: the whole row is the link, not only its text.
  const chevron = await longRowLink.locator('svg').boundingBox();
  const rowBox = await longRowLink.boundingBox();
  if (!chevron || !rowBox) throw new Error('the long row link and its chevron are laid out');
  expect(chevron.x, '320px chevron starts inside the viewport').toBeGreaterThanOrEqual(0);
  expect(chevron.x + chevron.width, '320px chevron ends inside the viewport').toBeLessThanOrEqual(320);
  // Its detail heading (a block heading, where `break-words` already wraps) carries the same name and wraps too.
  await longRowLink.click({ position: { x: rowBox.width - 4, y: rowBox.height / 2 } });
  await expect(page).toHaveURL(new RegExp(`/admin/households/${foreignHouseholdId}$`));
  const longHeading = page.getByRole('heading', { level: 1, name: foreignHouseholdName });
  await expect(longHeading).toHaveText(foreignHouseholdName);
  await expect(page.getByRole('main').getByRole('list', { name: en['admin.list.title'] })).toBeVisible();
  await waitForSettledAnimations(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '320px long household detail overflow').toBeLessThanOrEqual(0);
  expect(await longHeading.evaluate((heading) => heading.scrollWidth - heading.clientWidth), '320px long household heading is not clipped').toBeLessThanOrEqual(0);
  expect(await longHeading.evaluate((heading) => Math.max(...[...heading.getClientRects(), ...[...heading.querySelectorAll('span')].flatMap((span) => [...span.getClientRects()])].map((box) => box.right)) - window.innerWidth), '320px long household heading text ends inside the viewport').toBeLessThanOrEqual(0);
  // The foreign household's own administrator reads the same long name in the Members page's household settings, which wraps too.
  const foreignContext = await page.context().browser()!.newContext({ baseURL, locale: 'en-US', viewport: { width: 320, height: 640 } });
  try {
    const foreignPage = await foreignContext.newPage();
    const foreignLedger = pageLedger(foreignPage, 'admin household directory foreign administrator');
    await signInSession(foreignPage.request, baseURL, foreignAdminLogin, existingAccountPassword);
    await foreignPage.goto('/members');
    await expect(foreignPage.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
    await waitForSettledAnimations(foreignPage);
    expect(await foreignPage.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '320px Members overflow for the long household').toBeLessThanOrEqual(0);
    const householdName = foreignPage.getByRole('main').locator('[data-household-name]');
    await expect(householdName).toHaveText(foreignHouseholdName);
    expect(await householdName.evaluate((name) => name.scrollWidth - name.clientWidth), '320px long household name on Members is not clipped').toBeLessThanOrEqual(0);
    expect(await householdName.evaluate((name) => Math.max(...[...name.getClientRects()].map((box) => box.right)) - window.innerWidth), '320px long household name ends inside the viewport').toBeLessThanOrEqual(0);
    foreignLedger.assertClean([]);
  } finally {
    await foreignContext.close();
  }
  await page.goto(`/admin/households/${directoryHouseholdId}`);
  // A direct load carries no name from the list. The screen reads the household's own record and then shows its name,
  // so the heading is asserted against the real name, which waits for that read instead of racing the generic title.
  await expect(page.getByRole('heading', { level: 1, name: directoryHouseholdName, exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByRole('list', { name: en['admin.list.title'] })).toBeVisible();
  await waitForSettledAnimations(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '320px household detail overflow').toBeLessThanOrEqual(0);

  // An address that is not a household page is simply not a page: no request is made for it.
  await page.goto('/admin/households/not-a-uuid');
  await expect(page.getByRole('heading', { level: 1, name: en['app.notFound.title'] })).toBeVisible();

  // A well-formed household that is gone is answered by the server and reported as such, with the way back.
  // The screen also reads the household's own record (for its name and deletion state), which is refused the same way.
  const revokeNotFound = ledger.allow(unknownAccountsPath, 404);
  const revokeRecordNotFound = ledger.allow(`${adminHouseholdsPath}/${unknownHouseholdId}`, 404);
  try {
    await page.goto(`/admin/households/${unknownHouseholdId}`);
    await expect(page.getByRole('heading', { level: 1, name: en['install.household.title'] })).toBeVisible();
    await expect(page.getByRole('heading', { name: en['install.gone.title'] })).toBeVisible();
    await expect(page.getByRole('main').getByRole('list', { name: en['admin.list.title'] })).toHaveCount(0);
    await expect(page.getByRole('link', { name: en['install.household.back'], exact: true })).toBeVisible();
    expect((await page.request.get(unknownAccountsPath)).status()).toBe(404);
    // The record read is issued on mount and may still be in flight when the heading settles: wait for it here, while
    // its 404 is still allowed, so no late refusal reaches the ledger after the allowance is revoked.
    await waitForSettledHouseholdRequests(page);
  } finally { revokeNotFound(); revokeRecordNotFound(); }
  ledger.assertClean([`GET ${unknownAccountsPath} 404`, `GET ${adminHouseholdsPath}/${unknownHouseholdId} 404`]);
});
