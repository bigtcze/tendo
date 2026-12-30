import { expect, test } from '@playwright/test';
import cs from '../src/i18n/locales/cs.json' with { type: 'json' };
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { chooseLocale, required, signInSession, trackInFlightApiFetches, waitForSettledHome } from './appPage';
import { pageLedger } from './pageLedger';

// Self-contained: each test signs in as its own runner-seeded owner in its own context and never touches
// journey.spec.ts state, so the file does not depend on where it runs within the `e2e-items` project.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const largeHouseholdId = required('E2E_LARGE_HOUSEHOLD_ID');
const largeOwnerLogin = required('E2E_LARGE_OWNER_LOGIN');
// n22 writes 130 subjects and 55 invitations, which would break n28's exact 1001/1002/1001 counts, so it has its own
// dedicated household (scripts/e2e_db_fixtures.py) and owner.
const collectionsHouseholdId = required('E2E_COLLECTIONS_HOUSEHOLD_ID');
const collectionsOwnerLogin = required('E2E_COLLECTIONS_OWNER_LOGIN');

// G7 browser evidence: a runner-seeded, isolated household (scripts/e2e_db_fixtures.py) holds 1001 people,
// 1002 members and 1001 pending invitations interleaved by ID with 100 expired ones (V4-12). The owner is an
// administrator, so the Members page lists the accounts endpoint, which orders by user ID like members does. Every UI page must
// equal the matching authenticated API page; the Members UI asks for includeExpired=false, so expired rows never
// appear on any page and the 1001 remaining invitations still fill whole 50-row pages.
test('n28. People, Members and invitations walk 1000+ rows with bounded pages and stable pager history', async ({ browser }) => {
  test.setTimeout(120_000);
  const large = `/api/v1/households/${largeHouseholdId}`;
  const context = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'UTC' });
  const actor = await context.newPage();
  const errors: string[] = [];
  actor.on('pageerror', (error) => errors.push(error.message));
  // Seeded invitations were created on distinct days, so each row's "Created" date identifies it.
  const createdDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
  type Row = { id: string; label: string };
  const apiPages = async (path: string, query: Record<string, string> = {}) => {
    const pages: Row[][] = [];
    let cursor: string | undefined;
    do {
      const response = await actor.request.get(path, { params: { limit: '50', ...query, ...(cursor ? { cursor } : {}) } });
      expect(response.status(), `n28 API ${path}`).toBe(200);
      const body = await response.json() as { items: Array<{ id?: string; userId?: string; login?: string; name?: string; createdAt?: string }>; nextCursor: string | null };
      pages.push(body.items.map((item) => ({
        id: item.id ?? item.userId!,
        // Raw textContent: the rendered date is one non-breaking unit (V4-17).
        label: item.name ?? item.login ?? en['members.invitation.created'].replace('{{date}}', createdDate.format(new Date(item.createdAt!)).replace(/\s/g, '\u00a0')),
      })));
      cursor = body.nextCursor ?? undefined;
    } while (cursor);
    return pages;
  };
  const walk = async (name: 'subjects' | 'members' | 'invitations', expected: Row[][]) => {
    const kind = name === 'subjects' ? 'subject' : name === 'members' ? 'member' : 'invitation';
    const prefix = name === 'subjects' ? 'subjects' : 'members';
    // The Members page of an administrator pages the accounts endpoint, not the members one: the admin rows are the list.
    const responsePath = name === 'members' ? `${large}/accounts` : `${large}/${name}`;
    const responses: string[][] = [];
    const onResponse = async (response: import('@playwright/test').Response) => {
      if (new URL(response.url()).pathname !== responsePath || response.request().method() !== 'GET') return;
      const body = await response.json().catch(() => ({ items: [] })) as { items: Array<{ id?: string; userId?: string }> };
      responses.push(body.items.map((item) => item.id ?? item.userId!));
    };
    actor.on('response', onResponse);
    try {
      await actor.goto(name === 'subjects' ? '/people' : '/members');
      const main = actor.getByRole('main');
      const scope = name === 'subjects' ? main
        : name === 'members' ? main.getByRole('region', { name: en['members.list.title'] })
          : main.getByRole('region', { name: en['members.invite.title'] });
      const rows = name === 'subjects' ? scope.locator('[data-focus^="row:"]')
        : name === 'members' ? scope.getByRole('list', { name: en['members.list.title'] }).getByRole('listitem')
          : scope.getByRole('list', { name: en['members.invitations.title'] }).getByRole('listitem');
      const pager = scope.locator(`button[data-${kind}-page]`);
      const next = pager.filter({ hasText: en[`${prefix}.page.next`] });
      const visible = async (): Promise<string[]> => name === 'subjects'
        ? rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-focus')!.slice('row:'.length)))
        : rows.evaluateAll((els) => els.map((el) => (el.textContent ?? '').trim()));
      const expectPage = async (index: number, label: string) => {
        const page = expected[index]!;
        if (name === 'subjects') await expect.poll(visible, { message: `n28 ${label} subject IDs` }).toEqual(page.map((row) => row.id));
        else if (name === 'members') {
          // The administrator's account row carries its login in data-account-login; the "(you)" marker sits beside it.
          const logins = () => rows.evaluateAll((els) => els.map((el) => el.querySelector('[data-account-login]')?.textContent ?? ''));
          await expect.poll(logins, { message: `n28 ${label} account logins in API order` })
            .toEqual(page.map((row) => row.label));
        } else {
          // Each invitation row shows its status, then "Created {date} · Expires {date}".
          const created = () => rows.evaluateAll((els) => els.map((el) => (el.querySelector('[data-invitation-details]')?.textContent ?? '').split(' · ')[0]));
          await expect.poll(created, { message: `n28 ${label} invitation created dates in API order` }).toEqual(page.map((row) => row.label));
          expect((await visible()).every((text) => text.startsWith(en['members.invitation.status.pending'])), `n28 ${label} invitations pending`).toBe(true);
        }
        await expect(scope.getByText(en[`${prefix}.page.number`].replace('{{n}}', String(index + 1)), { exact: true })).toBeVisible();
      };
      for (let index = 0; index < expected.length; index += 1) {
        await expectPage(index, `${name} page ${index + 1}`);
        await expect.poll(() => responses.length, { message: `n28 ${name} one request per page` }).toBe(index + 1);
        expect(responses[index], `n28 ${name} page ${index + 1} response equals API walk`).toEqual(expected[index]!.map((row) => row.id));
        // One DOM query: every element minus the household AI apps section (its root and subtree). That section has a
        // fixed size and mounts only on an administrator's Members page, so the bound still guards the rows.
        const domElements = await actor.evaluate(() => {
          const section = document.querySelector('section[aria-labelledby="admin-household-ai-apps-heading"]');
          return document.querySelectorAll('*').length - (section ? section.querySelectorAll('*').length + 1 : 0);
        });
        expect(domElements, `n28 ${name} page ${index + 1} DOM bounded`).toBeLessThan(1500);
        if (index < expected.length - 1) await next.click();
      }
      await expect(next, `n28 ${name} last page has no Next`).toHaveCount(0);
      const seen = responses.flat();
      expect(seen.length, `n28 ${name} walk length`).toBe(expected.flat().length);
      expect(new Set(seen).size, `n28 ${name} no duplicates`).toBe(seen.length);
      // Previous restores the exact earlier page from the cursor stack, then Next returns to the last page.
      const last = expected.length - 1;
      const revisit = async (index: number, count: number, label: string) => {
        await expectPage(index, `${name} ${label}`);
        await expect.poll(() => responses.length, { message: `n28 ${name} ${label} fetched once` }).toBe(count);
        expect(responses[count - 1], `n28 ${name} ${label} response equals API walk`).toEqual(expected[index]!.map((row) => row.id));
      };
      await pager.filter({ hasText: en[`${prefix}.page.previous`] }).click();
      await revisit(last - 1, expected.length + 1, 'previous');
      await next.click();
      await revisit(last, expected.length + 2, 'next again');
    } finally {
      actor.off('response', onResponse);
    }
  };
  try {
    // The sign-in throttle admits ten per client IP and minute, and earlier specs in this invocation have signed in,
    // so the budget is not assumed: a refused attempt answers 429, which the server does not count, and the
    // admitted attempt must be a real sign-in.
    let signedIn = 0;
    await expect.poll(async () => {
      signedIn = (await actor.request.post('/api/v1/session', { headers: { Origin: baseURL }, data: { login: largeOwnerLogin, password: existingAccountPassword } })).status();
      return signedIn;
    }, { message: 'n28 waits only for the sign-in throttle', intervals: [2_000], timeout: 75_000 }).not.toBe(429);
    expect(signedIn, 'n28 large-household owner signs in').toBe(201);
    const subjects = await apiPages(`${large}/subjects`, { archived: 'false' });
    // The administrator's Members page walks the accounts endpoint, so the expected pages come from the same endpoint.
    const members = await apiPages(`${large}/accounts`);
    // The plain members endpoint (the member view's list) pages the same 1002 rows in the same order, so its 1000+ keyset
    // walk keeps endpoint-level evidence here without a second sign-in.
    const plainMembers = await apiPages(`${large}/members`);
    const invitations = await apiPages(`${large}/invitations`, { includeExpired: 'false' });
    // The default (full) list still returns the expired rows as history, interleaved between pending ones.
    const fullInvitations = (await apiPages(`${large}/invitations`)).flat();
    const activeIds = new Set(invitations.flat().map((row) => row.id));
    const hiddenPositions = fullInvitations.flatMap((row, index) => (activeIds.has(row.id) ? [] : [index]));
    expect(fullInvitations.length, 'n28 full invitation history keeps expired rows').toBe(1101);
    expect(hiddenPositions, 'n28 expired invitations are hidden').toHaveLength(100);
    expect(hiddenPositions.filter((index) => index % 50 !== 0 && index % 50 !== 49).length, 'n28 expired rows sit mid-page in the full list').toBeGreaterThan(50);
    expect(plainMembers.map((page) => page.map((row) => row.id)), 'n28 /members pages equal the /accounts walk').toEqual(members.map((page) => page.map((row) => row.id)));
    for (const [name, pages, total] of [['subjects', subjects, 1001], ['members', members, 1002], ['plain members', plainMembers, 1002], ['invitations', invitations, 1001]] as const) {
      expect(pages.flat().length, `n28 ${name} fixture size`).toBe(total);
      expect(new Set(pages.flat().map((row) => row.id)).size, `n28 ${name} fixture IDs unique`).toBe(total);
      expect(pages.slice(0, -1).every((page) => page.length === 50), `n28 ${name} full 50-row pages`).toBe(true);
      expect(pages.at(-1)!.length, `n28 ${name} final page past the 1000-row boundary`).toBe(total - 1000);
    }
    await walk('subjects', subjects);
    await walk('members', members);
    await walk('invitations', invitations);
    expect(errors, 'n28 no page errors').toEqual([]);
  } finally {
    await actor.request.delete('/api/v1/session', { headers: { Origin: baseURL } }).catch(() => undefined);
    await context.close();
  }
});

// n22 (originally a journey step): the People list and the Members page walk large collections one page at a time.
// The household is dedicated to this test, so the rows it creates are the only ones it has: nothing is archived or
// revoked afterwards, and the context closes in `finally`. Its member count is read from the API, not assumed.
test('n22. People and things and Members page large collections one page at a time', async ({ browser }) => {
  test.setTimeout(180_000);
  const subjectsPath = `/api/v1/households/${collectionsHouseholdId}/subjects`;
  const invitationsPath = `/api/v1/households/${collectionsHouseholdId}/invitations`;
  const context = await browser.newContext({ baseURL, locale: 'en-US', timezoneId: 'America/New_York' });
  const page = await context.newPage();
  await trackInFlightApiFetches(page);
  const ledger = pageLedger(page, 'n22');
  const subjectListGets = { count: 0 };
  const onRequest = (request: import('@playwright/test').Request) => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname === subjectsPath && !url.searchParams.has('id')) subjectListGets.count += 1;
  };
  try {
    await signInSession(page.request, baseURL, collectionsOwnerLogin, existingAccountPassword);
    await page.goto('/');
    await waitForSettledHome(page, `${collectionsOwnerLogin} household`);
    const walkSubjects = async () => {
      const result: Array<{ id: string; name: string }> = [];
      let cursor: string | undefined;
      do {
        const response = await page.request.get(subjectsPath, { params: { archived: 'false', limit: '100', ...(cursor ? { cursor } : {}) } });
        expect(response.status()).toBe(200);
        const body = await response.json() as { items: Array<{ id: string; name: string }>; nextCursor: string | null };
        result.push(...body.items);
        cursor = body.nextCursor ?? undefined;
      } while (cursor);
      return result;
    };
    const walkInvitations = async () => {
      const result: Array<{ id: string; status: string }> = [];
      let cursor: string | undefined;
      do {
        // Same filter as the Members UI, so API and UI page counts compare like for like.
        const response = await page.request.get(invitationsPath, { params: { limit: '100', includeExpired: 'false', ...(cursor ? { cursor } : {}) } });
        expect(response.status()).toBe(200);
        const body = await response.json() as { items: Array<{ id: string; status: string }>; nextCursor: string | null };
        result.push(...body.items);
        cursor = body.nextCursor ?? undefined;
      } while (cursor);
      return result;
    };

    const preexistingCount = (await walkSubjects()).length;
    for (let start = 0; start < 130; start += 25) {
      const batch = Array.from({ length: Math.min(25, 130 - start) }, (_, offset) => start + offset);
      const responses = await Promise.all(batch.map((index) => page.request.post(subjectsPath, {
        headers: { Origin: baseURL, 'Idempotency-Key': `e2e-n22-subject-${index}` },
        data: { name: `N22 subject ${String(index).padStart(3, '0')}`, type: 'custom' },
      })));
      for (let index = 0; index < responses.length; index += 1) {
        expect(responses[index]!.status(), `seed subject ${start + index}`).toBe(201);
      }
    }
    const serverPageWalk = await walkSubjects();
    expect(serverPageWalk).toHaveLength(preexistingCount + 130);
    const expectedIds = new Set(serverPageWalk.map((subject) => subject.id));
    expect(expectedIds.size).toBe(serverPageWalk.length);

    page.on('request', onRequest);
    subjectListGets.count = 0;
    await page.getByRole('link', { name: en['home.people'], exact: true }).click();
    const main = page.getByRole('main');
    await expect(page.getByRole('heading', { level: 1, name: en['subjects.title'] })).toBeVisible();
    const subjectRows = main.locator('[data-focus^="row:"]');
    const pageOneIds = await subjectRows.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-focus')!.slice('row:'.length)));
    expect(pageOneIds.length).toBeLessThanOrEqual(50);
    await expect(main.getByText(en['subjects.page.number'].replace('{{n}}', '1'), { exact: true })).toBeVisible();
    await expect(main.getByRole('button', { name: en['subjects.page.next'], exact: true })).toBeVisible();
    await expect(main.getByRole('button', { name: en['subjects.page.first'], exact: true })).toHaveCount(0);
    expect(subjectListGets.count).toBe(1);

    const apiPages: Array<{ ids: string[]; nextCursor: string | null }> = [];
    let apiCursor: string | undefined;
    do {
      const response = await page.request.get(subjectsPath, { params: { archived: 'false', limit: '50', ...(apiCursor ? { cursor: apiCursor } : {}) } });
      expect(response.status()).toBe(200);
      const body = await response.json() as { items: Array<{ id: string }>; nextCursor: string | null };
      apiPages.push({ ids: body.items.map((subject) => subject.id), nextCursor: body.nextCursor });
      apiCursor = body.nextCursor ?? undefined;
    } while (apiCursor);
    const seenIds = new Set<string>();
    let walkedCount = 0;
    let pageNumber = 1;
    while (true) {
      const ids = await subjectRows.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-focus')!.slice('row:'.length)));
      expect(ids).toEqual(apiPages[pageNumber - 1]?.ids ?? []);
      expect(ids.length).toBeLessThanOrEqual(50);
      for (const id of ids) { expect(seenIds.has(id), `subject ${id} is not repeated`).toBe(false); seenIds.add(id); }
      walkedCount += ids.length;
      const next = main.getByRole('button', { name: en['subjects.page.next'], exact: true });
      if (!(await next.isVisible().catch(() => false))) {
        expect(apiPages[pageNumber - 1]?.nextCursor).toBeNull();
        break;
      }
      expect(apiPages[pageNumber - 1]?.nextCursor).not.toBeNull();
      pageNumber += 1;
      const before = subjectListGets.count;
      await next.click();
      await expect(main.getByText(en['subjects.page.number'].replace('{{n}}', String(pageNumber)), { exact: true })).toBeVisible();
      await expect.poll(() => subjectListGets.count).toBe(before + 1);
      expect(subjectListGets.count).toBe(pageNumber);
    }
    expect(walkedCount).toBe(serverPageWalk.length);
    expect(seenIds).toEqual(expectedIds);
    const domCount = await page.locator('*').count();
    expect(domCount).toBeLessThan(1500);

    if (pageNumber > 1) {
      while (pageNumber > 1) {
        const previousLabel = pageNumber === 2 ? en['subjects.page.first'] : en['subjects.page.previous'];
        await main.getByRole('button', { name: previousLabel, exact: true }).click();
        pageNumber -= 1;
        const expectedPreviousIds = apiPages[pageNumber - 1]?.ids ?? [];
        await expect.poll(async () => subjectRows.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-focus')!.slice('row:'.length)))).toEqual(expectedPreviousIds);
        if (pageNumber > 1) await expect(main.getByText(en['subjects.page.number'].replace('{{n}}', String(pageNumber)), { exact: true })).toBeVisible();
      }
      const restoredIds = await subjectRows.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-focus')!.slice('row:'.length)));
      expect(restoredIds).toEqual(apiPages[0]!.ids);
    }

    if (serverPageWalk.length > 50) {
      const next = main.getByRole('button', { name: en['subjects.page.next'], exact: true });
      await next.focus();
      await page.keyboard.press('Enter');
      const secondRows = main.locator('[data-focus^="row:"]');
      await expect.poll(async () => secondRows.first().evaluate((element) => document.activeElement === element)).toBe(true);
    }

    const invitationIdsBefore = new Set((await walkInvitations()).map((invitation) => invitation.id));
    for (let start = 0; start < 55; start += 25) {
      const batch = Array.from({ length: Math.min(25, 55 - start) }, (_, offset) => start + offset);
      const responses = await Promise.all(batch.map((index) => page.request.post(invitationsPath, {
        headers: { Origin: baseURL, 'Idempotency-Key': `e2e-n22-invite-${index}` }, data: {},
      })));
      for (let offset = 0; offset < responses.length; offset += 1) {
        expect(responses[offset]!.status(), `seed invitation ${start + offset}`).toBe(201);
      }
    }
    const invitationWalk = await walkInvitations();
    const newInvitationIds = invitationWalk.map((invitation) => invitation.id).filter((id) => !invitationIdsBefore.has(id));
    expect(newInvitationIds).toHaveLength(55);
    expect(new Set(newInvitationIds).size).toBe(55);
    expect(invitationWalk.filter((invitation) => newInvitationIds.includes(invitation.id)).every((invitation) => invitation.status === 'pending')).toBe(true);
    const expectedInvitationPageTwoSize = invitationWalk.length - 50;

    await page.getByRole('link', { name: en['home.members'], exact: true }).click();
    const memberSection = page.getByRole('heading', { name: en['members.list.title'] }).locator('..');
    const memberRows = memberSection.locator('ul').first().getByRole('listitem');
    // The first page of members holds the whole member list here: the dedicated household has only its owner.
    await expect.poll(async () => memberRows.count()).toBe(1);
    const memberPageOne = await memberRows.allTextContents();
    const invitationHeading = page.getByRole('heading', { name: en['members.invitations.title'] });
    const invitationSection = invitationHeading.locator('..');
    const invitationRows = invitationSection.getByRole('list', { name: en['members.invitations.title'] }).getByRole('listitem');
    await expect.poll(async () => invitationRows.count()).toBe(50);
    const firstInvitationRows = await invitationRows.allTextContents();
    expect(firstInvitationRows.length).toBe(50);
    await page.getByRole('button', { name: en['members.page.next'], exact: true }).click();
    await expect.poll(async () => invitationRows.count()).toBe(expectedInvitationPageTwoSize);
    const secondInvitationPage = await invitationRows.allTextContents();
    expect(secondInvitationPage).toHaveLength(expectedInvitationPageTwoSize);
    // The member list stays on page one while invitations page.
    expect(await memberRows.allTextContents()).toEqual(memberPageOne);
    expect(firstInvitationRows.length + secondInvitationPage.length).toBe(invitationWalk.length);
    const secondStatuses = secondInvitationPage.map((row) => row.slice(0, row.indexOf('Created')));
    const statusText: Record<string, string> = { pending: en['members.invitation.status.pending'], accepted: en['members.invitation.status.accepted'], revoked: en['members.invitation.status.revoked'], expired: en['members.invitation.status.expired'] };
    expect(secondStatuses).toEqual(invitationWalk.slice(50).map((invitation) => statusText[invitation.status]));

    await page.getByRole('link', { name: en['home.people'], exact: true }).click();
    const peopleMain = page.getByRole('main');
    await peopleMain.getByRole('button', { name: en['subjects.page.next'], exact: true }).click();
    await expect(peopleMain.getByRole('button', { name: en['subjects.page.first'], exact: true })).toBeVisible();
    // Locale now lives on Account, and visiting it remounts People; an in-place switch is not user-reachable here.
    // SubjectsScreen.test.tsx covers the same page-two/request-count invariant through the real i18n setter.
    await chooseLocale(page, 'cs');
    await page.goto('/people');
    await peopleMain.getByRole('button', { name: cs['subjects.page.next'], exact: true }).click();
    await expect(peopleMain.getByText(cs['subjects.page.number'].replace('{{n}}', '2'), { exact: true })).toBeVisible();
    await expect(peopleMain.getByRole('button', { name: cs['subjects.page.first'], exact: true })).toBeVisible();
    await chooseLocale(page, 'en');
    await page.goto('/people');
    await peopleMain.getByRole('button', { name: en['subjects.page.next'], exact: true }).click();
    await expect(peopleMain.getByRole('button', { name: en['subjects.page.first'], exact: true })).toBeVisible();
    await page.setViewportSize({ width: 320, height: 740 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, '320px People and things overflow on page two').toBeLessThanOrEqual(0);
    const pagingButtons = peopleMain.locator('[data-subject-page]');
    for (const button of await pagingButtons.all()) {
      await button.scrollIntoViewIfNeeded();
      const box = await button.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(320);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.height).toBeLessThanOrEqual(740);
    }
    // Only the expected empty ledger: a clean run has no failed responses or console errors.
    ledger.assertClean([]);
  } finally {
    page.off('request', onRequest);
    await context.close();
  }
});
