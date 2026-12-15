import { expect, test, type ConsoleMessage, type Page, type Request, type Route } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { addItem, applyReadDelay, chooseRowAction, escapeRegExp, homeHeadings, required, signInSession, trackInFlightApiFetches, waitForSettledHome, waitForSettledHouseholdRequests } from './appPage';
import { pragueDate, serverItem } from './itemsApi';

// n29: residual browser controls recover against the production API and PostgreSQL. The spec owns a runner-seeded
// household (scripts/e2e_db_fixtures.py) with its owner, the owner's linked person and one passwordless ordinary
// member with that member's linked person. It creates its own unlinked person, item, receipt and invitations, so it
// reads no journey state, and no other test uses this household.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const householdId = required('E2E_RESIDUAL_HOUSEHOLD_ID');
const ownerLogin = required('E2E_RESIDUAL_OWNER_LOGIN');
const memberLogin = required('E2E_RESIDUAL_MEMBER_LOGIN');
const expectedCompletionDate = pragueDate(required('E2E_CLOCK_NOW'));
const householdName = `${ownerLogin} household`;
const problem503 = { type: 'about:blank', title: 'Unavailable', status: 503, code: 'unavailable' };

type InjectedFailure = { key: string; url: string };
type FailureWindow = { injected: InjectedFailure[]; declared: string[]; observed: string[] };

/**
 * Judges the page the way the serial journey judged it. Inside an open failure window every failed API request
 * (including net::ERR_ABORTED, which logs no console error) and every response of 400 or more is recorded for that
 * window's exact ledger, and only the console errors of its injected or declared failures are excused. Outside a
 * window, no console error, page error or failed response is excused at all.
 */
function watchPage(page: Page) {
  const issues: string[] = [];
  const failures: string[] = [];
  let window: FailureWindow | undefined;
  page.on('console', (message: ConsoleMessage) => {
    if (message.type() !== 'error') return;
    const path = new URL(message.location().url || 'about:blank').pathname;
    if (window && message.text().includes('Failed to load resource')) {
      if (window.injected.some((failure) => failure.url === message.location().url)) return;
      const match = message.text().match(/status of (\d{3})/);
      if (match && window.declared.some((entry) => entry.endsWith(` ${path} ${match[1]}`))) return;
    }
    issues.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => issues.push(`pageerror: ${error.message}`));
  page.on('requestfailed', (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (window && path.startsWith('/api/')) window.observed.push(`${request.method()} ${path} ${request.failure()?.errorText ?? 'unknown failure'}`);
  });
  page.on('response', (response) => {
    if (response.status() < 400) return;
    const failure = `${response.request().method()} ${new URL(response.url()).pathname} ${response.status()}`;
    if (window) window.observed.push(failure);
    else failures.push(failure);
  });
  return {
    current: () => window,
    open: (declared: string[]) => {
      if (window) throw new Error('n29 failure window already open');
      window = { injected: [], declared, observed: [] };
    },
    close: () => { const closed = window; window = undefined; return closed; },
    assertClean: () => {
      expect(issues, 'n29 console and page errors').toEqual([]);
      expect(failures, 'n29 failed responses outside its failure windows').toEqual([]);
    },
  };
}

test('n29. residual controls recover against the production API and PostgreSQL', async ({ browser }) => {
  // The owner's sign-in may wait out the shared sign-in throttle (up to 75 s) on top of the journey's original 120 s.
  test.setTimeout(195_000);
  const context = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'America/New_York' });
  await applyReadDelay(context);
  const page = await context.newPage();
  await trackInFlightApiFetches(page);
  const watched = watchPage(page);
  const ownedRoutes: Array<{ url: RegExp; handler: (route: Route) => void | Promise<void> }> = [];
  let primaryFailure: unknown;
  let cleanupFailure: unknown;
  const openWindow = async (declared: string[] = []) => {
    // Open only at API quiescence so an earlier step's in-flight request cannot fail inside this window.
    await waitForSettledHouseholdRequests(page);
    watched.open(declared);
  };
  const inject = async (url: RegExp, method: string, opts: { times?: number; abort?: boolean; match?: (req: Request) => boolean } = {}) => {
    let count = 0;
    const handler = async (route: Route) => {
      const req = route.request();
      if (req.method() !== method || (opts.match && !opts.match(req)) || count >= (opts.times ?? 1)) return route.fallback();
      const window = watched.current();
      if (!window) throw new Error('n29 injection requires an open failure window');
      count += 1;
      const requestURL = req.url();
      const path = new URL(requestURL).pathname;
      window.injected.push({ key: `${method} ${path} ${opts.abort ? 'net::ERR_FAILED' : 503}`, url: requestURL });
      if (opts.abort) { await route.fetch(); return route.abort('failed'); }
      return route.fulfill({ status: 503, contentType: 'application/problem+json', body: JSON.stringify(problem503) });
    };
    ownedRoutes.push({ url, handler });
    await page.route(url, handler);
    return { count: () => count, stop: async () => { await page.unroute(url, handler); ownedRoutes.splice(ownedRoutes.findIndex((entry) => entry.handler === handler), 1); } };
  };
  const closeWindow = async (routes: Array<{ stop: () => Promise<void> }> = []) => {
    if (!watched.current()) throw new Error('n29 failure window is not open');
    await waitForSettledHouseholdRequests(page);
    for (const route of routes) await route.stop();
    const window = watched.close()!;
    expect([...window.observed].sort()).toEqual([...window.injected.map((entry) => entry.key), ...window.declared].sort());
  };
  const getSubjectByName = async (name: string) => {
    const response = await page.request.get(`/api/v1/households/${householdId}/subjects?archived=false`);
    expect(response.status()).toBe(200);
    return ((await response.json()) as { items: Array<{ id: string; name: string; linkedUserId: string | null }> }).items.find((subject) => subject.name === name);
  };
  try {
    await signInSession(page.request, baseURL, ownerLogin, existingAccountPassword);
    await page.goto('/');
    await waitForSettledHome(page, householdName);
    // The unlinked person the item and label steps file under is created here over the real API.
    const anickaResponse = await page.request.post(`/api/v1/households/${householdId}/subjects`, {
      headers: { Origin: baseURL, 'Idempotency-Key': randomBytes(16).toString('hex') },
      data: { name: 'Anička', type: 'person' },
    });
    expect(anickaResponse.status()).toBe(201);
    expect(await anickaResponse.json()).toMatchObject({ name: 'Anička', type: 'person', linkedUserId: null });

    // Catalogue lookup uses limit/archived query; label reads carry id= and remain untouched.
    const cataloguePath = `/api/v1/households/${householdId}/subjects`;
    const catalogueUrl = new RegExp(`^${escapeRegExp(baseURL)}${escapeRegExp(cataloguePath)}\\?.*$`);
    await openWindow();
    const catalogueFailure = await inject(catalogueUrl, 'GET', { times: 2, match: (req) => { const query = new URL(req.url()).searchParams; return query.get('limit') === '100' && query.get('archived') === 'false' && !query.has('id'); } });
    const addItemButton = page.getByRole('button', { name: en['items.add'], exact: true });
    await addItemButton.click();
    await expect(page.getByText(en['items.subjects.error'], { exact: true })).toBeVisible();
    await page.getByRole('dialog').locator('header button[aria-label="Close"]').click();
    await expect(page.getByText(en['items.subjects.error'], { exact: true })).toHaveCount(0);
    await expect(page.getByRole('form', { name: en['items.add.formLabel'] })).toHaveCount(0);
    await expect(addItemButton).toBeFocused();
    await addItemButton.click();
    await expect(page.getByText(en['items.subjects.error'], { exact: true })).toBeVisible();
    expect(catalogueFailure.count()).toBe(2);
    await page.getByRole('button', { name: en['app.error.retry'], exact: true }).click();
    await expect(page.getByRole('form', { name: en['items.add.formLabel'] })).toBeVisible();
    await page.getByRole('form', { name: en['items.add.formLabel'] }).getByRole('button', { name: en['items.cancel'], exact: true }).click();
    await expect(addItemButton).toBeFocused();
    await closeWindow([catalogueFailure]);

    // Use a real persisted item and receipt, then exercise both independent detail loaders.
    await addItem(page, { title: 'N29 detail retry persisted', subject: 'Anička', historicalCompletedOn: expectedCompletionDate, repeat: { value: '1', unit: 'week', fluid: false } });
    const createdItem = await serverItem(page.request, householdId, 'N29 detail retry persisted');
    const itemPath = `/api/v1/households/${householdId}/items/${createdItem.id}`;
    const itemResponse = await page.request.get(itemPath);
    expect(itemResponse.status()).toBe(200);
    const itemBody = await itemResponse.json() as { id: string; attentionOn: string | null };
    expect(itemBody).toMatchObject({ id: createdItem.id, attentionOn: createdItem.attentionOn });
    const itemGetPath = itemPath;
    const homePath = `/api/v1/households/${householdId}/items/summary`;
    const groupPath = `/api/v1/households/${householdId}/items`;
    const homeRouteUrl = new RegExp(`^${escapeRegExp(baseURL)}(?:${escapeRegExp(homePath)}|${escapeRegExp(groupPath)})(?:\\?.*)?$`);
    await openWindow();
    const homeFailures = await inject(homeRouteUrl, 'GET', { times: 2, match: (req) => new URL(req.url()).pathname === homePath || new URL(req.url()).pathname === groupPath });
    await page.goto('/');
    await expect(page.getByText(en['app.error.body'], { exact: true })).toBeVisible();
    await page.getByRole('button', { name: en['app.error.retry'], exact: true }).click();
    await waitForSettledHome(page, householdName);
    // Home may request either summary or groups first, but both paths are independently eligible.
    expect(homeFailures.count()).toBeGreaterThanOrEqual(1);
    await closeWindow([homeFailures]);

    // Both active and archived label lookups are separate requests for the visible home rows.
    const subjectsURL = new RegExp(`^${escapeRegExp(baseURL)}${escapeRegExp(cataloguePath)}\\?.*$`);
    await openWindow();
    const failedLabels = await inject(subjectsURL, 'GET', { times: 2, match: (req) => new URL(req.url()).searchParams.has('id') });
    await page.goto('/');
    await expect(page.getByText(en['items.subjectLabels.error'], { exact: true })).toBeVisible();
    const labelRetry = page.getByRole('button', { name: en['items.subjectLabels.retry'], exact: true });
    await expect(labelRetry).toBeVisible();
    // A visible batch can contain active and archived subject lookups.
    expect(failedLabels.count()).toBeGreaterThanOrEqual(2);
    const labelResponse = page.waitForResponse((response) => response.request().method() === 'GET' && new URL(response.url()).pathname === cataloguePath && new URL(response.url()).searchParams.has('id') && response.status() === 200);
    await labelRetry.click();
    await labelResponse;
    await expect(page.getByText(en['items.subjectLabels.error'], { exact: true })).toHaveCount(0);
    await expect(page.getByRole('main').getByText('Anička', { exact: true }).first()).toBeVisible();
    await expect.poll(() => page.evaluate(() => { const active = document.activeElement; return active instanceof HTMLHeadingElement && active.tagName !== 'H1'; })).toBe(true);
    await closeWindow([failedLabels]);
    await page.getByRole('link', { name: en['nav.allItems'], exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: en['allItems.title'] })).toBeVisible();
    const detailItemRow = page.getByRole('main').getByRole('listitem').filter({ hasText: 'N29 detail retry persisted' });
    await expect(detailItemRow).toBeVisible();
    await openWindow();
    const itemFailure = await inject(new RegExp(`^${escapeRegExp(baseURL)}${escapeRegExp(itemGetPath)}(?:\\?.*)?$`), 'GET');
    await page.getByRole('main').getByRole('link').filter({ hasText: 'N29 detail retry persisted' }).click();
    await expect(page.getByText(en['app.error.body'], { exact: true })).toBeVisible();
    await page.getByRole('button', { name: en['app.error.retry'], exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'N29 detail retry persisted' })).toBeVisible();
    await expect(page.getByRole('heading', { name: en['itemDetail.history'] })).toBeVisible();
    expect(itemFailure.count()).toBe(1);
    await closeWindow([itemFailure]);
    const historyPath = `${itemPath}/completions`;
    await page.getByRole('link', { name: en['nav.home'], exact: true }).click();
    await waitForSettledHome(page, householdName);
    await page.getByRole('link', { name: en['nav.allItems'], exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: en['allItems.title'] })).toBeVisible();
    const historyItemRow = page.getByRole('main').getByRole('listitem').filter({ hasText: 'N29 detail retry persisted' });
    await expect(historyItemRow).toBeVisible();
    await openWindow();
    const historyFailure = await inject(new RegExp(`^${escapeRegExp(baseURL)}${escapeRegExp(historyPath)}(?:\\?.*)?$`), 'GET');
    await historyItemRow.getByRole('link').click();
    await expect(page.getByText(en['itemDetail.historyError'], { exact: true })).toBeVisible();
    await page.getByRole('button', { name: en['app.error.retry'], exact: true }).click();
    await expect(page.locator('ol').getByRole('listitem')).toHaveCount(1);
    const historyAfterRetry = await page.request.get(historyPath);
    expect(historyAfterRetry.status()).toBe(200);
    expect((await historyAfterRetry.json() as { items: unknown[] }).items).toHaveLength(1);
    expect(historyFailure.count()).toBe(1);
    await closeWindow([historyFailure]);

    // People list failure is visibly retryable; a member profile stays marked and a new person can be reassociated.
    await page.goto('/'); await waitForSettledHome(page, householdName);
    const peoplePath = `/api/v1/households/${householdId}/subjects`;
    await openWindow();
    const peopleFailure = await inject(new RegExp(`^${escapeRegExp(baseURL)}${escapeRegExp(peoplePath)}(?:\\?.*)?$`), 'GET');
    await page.goto('/people');
    // The visible notice holds the sentence and Retry; the persistent polite host announces the same sentence.
    const peopleRetry = page.getByRole('main').getByRole('button', { name: en['app.error.retry'], exact: true });
    await expect(peopleRetry.locator('..').getByText(en['app.error.body'], { exact: true })).toBeVisible();
    await expect(page.getByRole('main').locator('p.sr-only[aria-live="polite"]')).toHaveText(en['app.error.body']);
    expect(peopleFailure.count()).toBe(1);
    await closeWindow([peopleFailure]);
    await page.getByRole('button', { name: en['app.error.retry'], exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: en['subjects.title'] })).toBeVisible();
    const members = await page.request.get(`/api/v1/households/${householdId}/members`);
    expect(members.status()).toBe(200);
    const linkedMember = ((await members.json()) as { items: Array<{ login: string; userId: string; role: string }> }).items.find((member) => member.login === memberLogin);
    expect(linkedMember).toMatchObject({ login: memberLogin, role: 'member' });
    await expect(page.getByRole('listitem').filter({ has: page.locator('[data-subject-name]', { hasText: ownerLogin }) }))
      .toContainText(en['subjects.member.row'].replace('{{login}}', ownerLogin));
    const linkedName = 'N29 manual person residual';
    await page.getByRole('button', { name: en['subjects.add'], exact: true }).click();
    const personForm = page.getByRole('form', { name: en['subjects.add.formLabel'] });
    await personForm.getByLabel(en['subjects.name']).fill(linkedName);
    await expect(personForm.getByRole('combobox')).toHaveCount(0);
    await personForm.getByRole('button', { name: en['subjects.add.submit'] }).click();
    await expect(page.getByRole('listitem').filter({ hasText: linkedName })).toContainText(en['subjects.type.person']);
    const linkedSubject = await getSubjectByName(linkedName);
    expect(linkedSubject?.linkedUserId).toBeNull();
    const memberPersonPath = `/api/v1/households/${householdId}/members/${linkedMember!.userId}/person`;
    const currentPerson = await page.request.get(memberPersonPath);
    expect(currentPerson.status()).toBe(200);
    const previous = await currentPerson.json() as { id: string; name: string };
    await chooseRowAction(page, linkedName, 'subjects.edit');
    const linkedDialog = page.getByRole('dialog', { name: en['subjects.edit.label'].replace('{{name}}', linkedName) });
    await linkedDialog.getByRole('button', { name: en['subjects.transfer.action'], exact: true }).click();
    await linkedDialog.getByRole('combobox', { name: en['subjects.transfer.memberLabel'] }).selectOption(linkedMember!.userId);
    const transferResponse = page.waitForResponse((response) => response.request().method() === 'PUT' && new URL(response.url()).pathname === memberPersonPath);
    await linkedDialog.getByRole('button', { name: en['subjects.transfer.confirmAction'] }).click();
    expect((await transferResponse).status()).toBe(200);
    await expect(page.getByRole('listitem').filter({ hasText: linkedName })).toContainText(
      en['subjects.member.row'].replace('{{login}}', linkedMember!.login),
    );
    expect((await (await page.request.get(memberPersonPath)).json() as { id: string }).id).toBe(linkedSubject!.id);
    expect((await (await page.request.get(`${peoplePath}/${previous.id}`)).json() as { linkedUserId: string | null; archived: boolean }))
      .toMatchObject({ linkedUserId: null, archived: false });

    // Members invitation list recovery, clipboard success and rejection fallback.
    await page.goto('/'); await waitForSettledHome(page, householdName);
    const invitationsPath = `/api/v1/households/${householdId}/invitations`;
    const invitationURL = new RegExp(`^${escapeRegExp(baseURL)}${escapeRegExp(invitationsPath)}(?:\\?.*)?$`);
    await openWindow();
    const invitationListFailure = await inject(invitationURL, 'GET');
    await page.goto('/members');
    await expect(page.getByText(en['members.invitations.error'], { exact: true })).toBeVisible();
    expect(invitationListFailure.count()).toBe(1);
    await closeWindow([invitationListFailure]);
    const invitationRetry = page.waitForResponse((response) => response.request().method() === 'GET' && new URL(response.url()).pathname === invitationsPath && response.status() === 200);
    await page.getByRole('button', { name: en['app.error.retry'], exact: true }).click();
    await invitationRetry;
    await expect(page.getByText(en['members.invitations.error'], { exact: true })).toHaveCount(0);
    // The household starts with no invitation, so the recovered list shows its empty state.
    const invitationHeading = page.getByRole('heading', { name: en['members.invitations.title'] });
    const invitationContent = invitationHeading.locator('..');
    await expect(invitationContent.getByText(en['members.invitations.empty'], { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByRole('button', { name: en['members.invite.action'] }).click();
    const linkField = page.getByRole('textbox', { name: en['members.invite.link'] });
    const shownLink = await linkField.inputValue();
    await page.getByRole('button', { name: en['members.invite.copy'], exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(shownLink);
    await page.getByRole('button', { name: en['members.invite.copiedButton'] }).click();
    await expect(page.getByRole('region', { name: en['members.invite.title'] }).getByRole('status')).toContainText(en['members.invite.copied']);
    await page.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: () => Promise.reject(new Error('clipboard denied')) }));
    await page.getByRole('button', { name: en['members.invite.copiedButton'] }).click();
    await expect(page.getByRole('region', { name: en['members.invite.title'] }).getByRole('status')).toContainText(en['members.invite.manualCopy']);
    await expect(linkField).toBeFocused();
    await expect(linkField).toHaveJSProperty('selectionStart', 0);
    await expect(linkField).toHaveJSProperty('selectionEnd', shownLink.length);

    // Lose the first create response after the server commits. Replay and revoke the exact created id.
    const beforeInvitesResponse = await page.request.get(`${invitationsPath}?limit=100`);
    expect(beforeInvitesResponse.status()).toBe(200);
    const beforeIds = new Set(((await beforeInvitesResponse.json()) as { items: Array<{ id: string }> }).items.map((item) => item.id));
    const createInvitePath = invitationsPath;
    const createdKeys: string[] = [];
    const inviteUrl = new RegExp(`^${escapeRegExp(baseURL)}${escapeRegExp(createInvitePath)}$`);
    await openWindow();
    const lostCreate = await inject(inviteUrl, 'POST', { abort: true, times: 1, match: (req) => { createdKeys.push(req.headers()['idempotency-key'] ?? ''); return true; } });
    await page.getByRole('button', { name: en['members.invite.action'] }).click();
    await expect(page.getByRole('button', { name: en['members.invite.checkAgain'] })).toBeVisible();
    await page.getByRole('button', { name: en['members.invite.checkAgain'] }).click();
    await expect(page.getByText(en['members.invite.existingNoLink'], { exact: true })).toBeVisible();
    expect(lostCreate.count()).toBe(1);
    expect(createdKeys).toHaveLength(2);
    expect(createdKeys[1]).toBe(createdKeys[0]);
    const afterInvitesResponse = await page.request.get(`${invitationsPath}?limit=100`);
    expect(afterInvitesResponse.status()).toBe(200);
    const createdInvitations = ((await afterInvitesResponse.json()) as { items: Array<{ id: string; status: string }> }).items.filter((item) => !beforeIds.has(item.id));
    expect(createdInvitations).toHaveLength(1);
    await page.getByRole('button', { name: en['members.invite.revokeRecovered'] }).click();
    await expect(page.getByRole('status').filter({ hasText: en['members.invite.revoked'] })).toBeVisible();
    const persistedInvites = ((await (await page.request.get(`${invitationsPath}?limit=100`)).json()) as { items: Array<{ id: string; status: string }> }).items;
    expect(persistedInvites.find((item) => item.id === createdInvitations[0]!.id)?.status).toBe('revoked');
    await closeWindow([lostCreate]);

    // Invalid token acceptance is a real server 404, declared for this step only.
    await openWindow(['POST /api/v1/invitations/accept 404']);
    await page.goto(`/invite#${'Z'.repeat(43)}`);
    await page.getByRole('button', { name: en['invite.join'], exact: true }).click();
    await closeWindow();
    await expect(page.getByRole('status')).toContainText(en['invite.error.invalid']);
    await expect(page.getByRole('link', { name: en['invite.home'], exact: true })).toBeVisible();
    await page.getByRole('link', { name: en['invite.home'], exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
    // Home's own reads must settle inside the judged page before its ledger is closed.
    await waitForSettledHome(page, householdName);

    expect(itemBody).toMatchObject({ id: createdItem.id, attentionOn: createdItem.attentionOn });
    watched.assertClean();
  } catch (error) { primaryFailure = error; }
  finally {
    for (const entry of ownedRoutes) await page.unroute(entry.url, entry.handler).catch((error: unknown) => { cleanupFailure ??= error; });
    watched.close();
    // The item, the reassociated person, one pending and one revoked invitation stay with this isolated household;
    // nothing else reads it.
    await context.close().catch((error: unknown) => { cleanupFailure ??= error; });
  }
  if (primaryFailure) throw primaryFailure;
  if (cleanupFailure) throw cleanupFailure;
});
