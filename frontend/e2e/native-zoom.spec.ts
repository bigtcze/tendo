import { chromium, expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import cs from '../src/i18n/locales/cs.json' with { type: 'json' };
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { chooseDetailAction, formSignIn, required, trackInFlightApiFetches, waitForSettledHome, waitForSettledHouseholdRequests } from './appPage';
import { addDays, pragueDate, serverCompletions, serverItem, type ServerItem } from './itemsApi';
import { pageLedger } from './pageLedger';

// n23: real browser page zoom. This spec owns a runner-seeded household and owner (scripts/e2e_db_fixtures.py), signs
// in through the visible form at 200 %, and checks every route at 400 % with the same signed-in session. Nothing here
// reads journey state; the subject the item is filed under is the seeded owner's linked person (name = login).
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const e2eClockNow = required('E2E_CLOCK_NOW');
const householdId = required('E2E_ZOOM_HOUSEHOLD_ID');
const zoomLogin = required('E2E_ZOOM_OWNER_LOGIN');
const zoomHouseholdName = `${zoomLogin} household`;

// n14/n21 emulate zoom with CDP device metrics. This test uses Chromium's own page zoom instead: the
// full Chromium build (channel "chromium", not the headless shell) launched with the profile preference
// that chrome://settings "Page zoom" writes (partition.default_zoom_level, log base 1.2 of the factor),
// with no viewport emulation. The browser itself then lays out a 1280 px window at 640 CSS px and
// DPR 2 (200 %) or 320 CSS px and DPR 4 (400 %), as when a user picks that zoom level.

test('n23. real browser page zoom: sign in and manage an item at 200 %, every household route at 400 %', async () => {
  // Includes room for the form sign-in to wait out the shared sign-in throttle's one-minute window.
  test.setTimeout(255_000);
  const title = 'Native zoom: clean the cooker hood';
  const renamed = 'Native zoom: clean the cooker hood filter';
  const anchor = addDays(pragueDate(e2eClockNow), -3);
  const measured: Array<{ zoom: number; state: string; cssWidth: number; dpr: number; outerWidth: number; bodyFont: number; overflow: number }> = [];
  const profiles: string[] = [];
  const contexts: BrowserContext[] = [];
  const launchAtZoom = async (percent: 200 | 400) => {
    const profile = mkdtempSync(join(tmpdir(), `tendo-zoom-${percent}-`));
    profiles.push(profile);
    mkdirSync(join(profile, 'Default'));
    writeFileSync(join(profile, 'Default', 'Preferences'), JSON.stringify({ partition: { default_zoom_level: { x: Math.log(percent / 100) / Math.log(1.2) } } }));
    const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true, viewport: null, locale: 'en-US', baseURL, args: ['--window-size=1280,900'] });
    contexts.push(context);
    const zoomed = context.pages()[0] ?? await context.newPage();
    await trackInFlightApiFetches(zoomed);
    // The full Chromium build also fetches /favicon.ico on its own; Tendo serves it, so no 404 is tolerated.
    const ledger = pageLedger(zoomed, `native-zoom ${percent}%`);
    return { context, zoomed, ledger };
  };
  const measure = async (target: Page, percent: 200 | 400, state: string) => {
    const metrics = await target.evaluate(() => ({ cssWidth: window.innerWidth, dpr: window.devicePixelRatio, outerWidth: window.outerWidth, bodyFont: parseFloat(getComputedStyle(document.body).fontSize), overflow: document.documentElement.scrollWidth - window.innerWidth }));
    measured.push({ zoom: percent, state, ...metrics });
    // The window stays 1280 px wide; only the browser's zoom shrinks the CSS layout width.
    expect(metrics.outerWidth, `${state} window width`).toBe(1280);
    expect(metrics.cssWidth, `${state} layout width at ${percent}%`).toBe(1280 / (percent / 100));
    expect(metrics.dpr, `${state} device pixel ratio at ${percent}%`).toBe(percent / 100);
    expect(metrics.bodyFont, `${state} body text`).toBe(16);
    expect(metrics.overflow, `${state} horizontal overflow at ${percent}%`).toBeLessThanOrEqual(0);
  };
  const inView = async (control: Locator, label: string) => {
    await control.scrollIntoViewIfNeeded();
    // ratio 1: the whole control must lie inside the viewport, not merely touch it.
    await expect(control, label).toBeInViewport({ ratio: 1 });
    const box = await control.boundingBox();
    expect(box, `${label} has a box`).not.toBeNull();
    expect(box!.x, `${label} left edge`).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width, `${label} right edge`).toBeLessThanOrEqual(await control.page().evaluate(() => window.innerWidth));
  };
  let itemId = '';
  let primaryFailure: unknown;
  try {
    // 200 %: sign in, then add, complete, undo, pause, resume, edit, archive and restore one item.
    const { context, zoomed, ledger } = await launchAtZoom(200);
    // The sign-in page's own session probe answers 401 once; that is the zoomed page's only expected failure.
    const revokeBootProbe = ledger.allow('/api/v1/session', 401);
    const main = zoomed.getByRole('main');
    // Reads go through the zoomed browser's request client, so they use that browser's own session cookie.
    const currentItem = async (id: string) => {
      const response = await zoomed.request.get(`/api/v1/households/${householdId}/items/${id}`);
      expect(response.status()).toBe(200);
      return (await response.json()) as ServerItem & { workflowState: string; archived: boolean };
    };
    const completionsOf = (id: string) => serverCompletions(zoomed.request, householdId, id);
    await zoomed.goto('/');
    await expect(zoomed.getByRole('heading', { level: 1, name: en['login.title'] })).toBeVisible();
    revokeBootProbe();
    await measure(zoomed, 200, 'login');
    await inView(zoomed.getByRole('button', { name: en['login.submit'], exact: true }), 'Sign in at 200%');
    // The sign-in waits out the shared sign-in throttle; each refusal it waited out joins the zoomed page's ledger.
    const revokeThrottle = ledger.allow('/api/v1/session', 429);
    const throttleRefusals = await formSignIn(zoomed, zoomLogin, existingAccountPassword);
    revokeThrottle();
    await waitForSettledHome(zoomed, zoomHouseholdName);
    await measure(zoomed, 200, 'home');

    await main.getByRole('button', { name: en['items.add'], exact: true }).click();
    const addForm = main.getByRole('form', { name: en['items.add.formLabel'] });
    await expect(addForm.getByLabel(en['items.title'])).toBeFocused();
    await addForm.getByLabel(en['items.title']).fill(title);
    await addForm.getByLabel(en['items.subject'], { exact: true }).selectOption({ label: zoomLogin });
    await addForm.getByLabel(en['items.attentionDate']).fill(anchor);
    await addForm.getByRole('switch', { name: en['items.repeat'], exact: true }).check();
    await addForm.getByRole('spinbutton').fill('3');
    await addForm.getByRole('combobox', { name: en['items.intervalUnit'] }).selectOption('week');
    await addForm.getByRole('switch', { name: en['items.repeat.afterCompletion'] }).check();
    await measure(zoomed, 200, 'home add form with Repeat and Fluid on');
    await inView(addForm.getByRole('button', { name: en['items.add.submit'], exact: true }), 'Add item submit at 200%');
    await inView(addForm.getByRole('button', { name: en['items.cancel'], exact: true }), 'Cancel at 200%');
    await addForm.getByRole('button', { name: en['items.add.submit'], exact: true }).click();
    await expect(addForm).toHaveCount(0);
    const created = await serverItem(zoomed.request, householdId, title);
    itemId = created.id;
    expect(created).toMatchObject({ attentionOn: anchor, attention: 'needs_attention', recurrence: { intervalValue: 3, intervalUnit: 'week', mode: 'after_completion' } });

    const homeRow = main.getByRole('listitem').filter({ hasText: title });
    await expect(homeRow).toBeVisible();
    await measure(zoomed, 200, 'home with the new row');
    const done = homeRow.getByRole('button', { name: en['items.done.label'].replace('{{title}}', title), exact: true });
    await inView(done, 'Done at 200%');
    await done.click();
    await expect(zoomed.getByRole('status').filter({ hasText: title })).toContainText('Next time:');
    await measure(zoomed, 200, 'home with the completion notice');
    await expect.poll(async () => (await completionsOf(itemId)).length).toBe(1);
    const [receipt] = await completionsOf(itemId);
    expect(receipt).toMatchObject({ cycleAttentionOn: anchor, nextAttentionOn: addDays(receipt.completedOn, 21), undoneAt: null });
    const undo = zoomed.getByRole('button', { name: en['items.undo'], exact: true });
    await inView(undo, 'Undo at 200%');
    await undo.click();
    await expect.poll(async () => (await completionsOf(itemId))[0]?.undoneAt ?? null).not.toBeNull();
    expect(await currentItem(itemId)).toMatchObject({ attentionOn: anchor, lastCompletedOn: null, done: false });
    await expect(homeRow).toBeVisible();

    await zoomed.getByRole('link', { name: en['itemDetail.open'].replace('{{title}}', title) }).click();
    await expect(zoomed.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await waitForSettledHouseholdRequests(zoomed);
    await measure(zoomed, 200, 'item detail');
    for (const [action, state] of [[en['itemDetail.pause'], 'paused'], [en['itemDetail.resume'], 'open']] as const) {
      await inView(main.getByRole('button', { name: en['itemDetail.moreActions'], exact: true }), `More actions before ${action} at 200%`);
      await chooseDetailAction(zoomed, action);
      await expect.poll(async () => (await currentItem(itemId)).workflowState).toBe(state);
      await waitForSettledHouseholdRequests(zoomed);
      await measure(zoomed, 200, `item detail ${state}`);
    }
    const more = main.getByRole('button', { name: en['itemDetail.moreActions'], exact: true });
    await inView(more, 'More actions at 200%');
    await chooseDetailAction(zoomed, en['itemDetail.edit.button']);
    const editForm = main.getByRole('form', { name: en['itemDetail.edit.formLabel'] });
    await expect(editForm.getByLabel(en['items.title'])).toHaveValue(title);
    await editForm.getByLabel(en['items.title']).fill(renamed);
    await measure(zoomed, 200, 'item edit form');
    const save = editForm.getByRole('button', { name: en['itemDetail.save'], exact: true });
    await inView(save, 'Save changes at 200%');
    await save.click();
    await expect(editForm).toHaveCount(0);
    await expect(zoomed.getByRole('heading', { level: 1, name: renamed })).toBeVisible();
    expect(await currentItem(itemId)).toMatchObject({ title: renamed, attentionOn: anchor, recurrence: { intervalValue: 3, intervalUnit: 'week', mode: 'after_completion' } });
    await inView(main.getByRole('button', { name: en['itemDetail.moreActions'], exact: true }), 'More actions before archive at 200%');
    await chooseDetailAction(zoomed, en['subjects.archive']);
    await expect.poll(async () => (await currentItem(itemId)).archived).toBe(true);
    const restore = main.getByRole('button', { name: en['subjects.restore'], exact: true });
    await expect(restore).toBeVisible();
    await waitForSettledHouseholdRequests(zoomed);
    await measure(zoomed, 200, 'item detail archived');
    await inView(restore, 'Restore at 200%');
    await restore.click();
    await expect.poll(async () => (await currentItem(itemId)).archived).toBe(false);
    await measure(zoomed, 200, 'item detail after restore');

    // All items finds the renamed item by search, in English and then Czech.
    await zoomed.getByRole('navigation', { name: en['nav.label'] }).getByRole('link', { name: en['home.allItems'], exact: true }).click();
    await expect(zoomed.getByRole('heading', { level: 1, name: en['allItems.title'] })).toBeVisible();
    await main.getByRole('searchbox').fill('cooker hood filter');
    await main.getByRole('button', { name: en['allItems.searchButton'], exact: true }).click();
    const result = zoomed.getByRole('region', { name: en['allItems.results'] }).getByRole('link', { name: renamed, exact: true });
    await expect(result).toBeVisible();
    await measure(zoomed, 200, 'All items with a search');
    await inView(result, 'search result at 200%');
    // Search state cannot survive a real navigation to Account; AllItemsScreen.test.tsx covers the in-place
    // locale change with the actual i18n setter (search value, result and request count preserved).
    // At 200% the layout is 640 CSS px wide, so the phone bar applies and Account is the first row of the More sheet.
    const zoomedNav = zoomed.getByRole('navigation', { name: en['nav.label'] });
    await zoomedNav.getByRole('button', { name: en['nav.more'], exact: true }).click();
    // The More sheet at 200% (640 x 406 CSS px, a short viewport): it must open on screen and its Account row must be the
    // element under the pointer, so a click reaches it. Before the short-viewport fix it sat above the page, unclickable.
    const sheetAtZoom = await zoomed.evaluate(() => {
      const nav = document.querySelector('nav[aria-label="Household navigation"]') as HTMLElement;
      const more = nav.querySelector('button[data-nav-more]') as HTMLElement;
      const sheet = document.getElementById(more.getAttribute('aria-controls')!) as HTMLElement;
      const link = [...nav.querySelectorAll('a')].find((a) => a.getAttribute('href') === '/account' && a.offsetParent !== null) as HTMLElement | undefined;
      const sheetBox = sheet.getBoundingClientRect();
      const linkBox = link?.getBoundingClientRect();
      const hit = linkBox ? document.elementFromPoint(linkBox.left + linkBox.width / 2, linkBox.top + linkBox.height / 2) : null;
      return { sheetTop: sheetBox.top, hitIsLink: !!link && !!hit && (hit === link || link.contains(hit)) };
    });
    expect(sheetAtZoom.sheetTop, 'More sheet opens on screen at 200%').toBeGreaterThanOrEqual(0);
    expect(sheetAtZoom.hitIsLink, 'Account link is the element under the pointer at 200%').toBe(true);
    await zoomedNav.getByRole('link', { name: en['home.account'], exact: true }).click();
    await expect(zoomed.getByRole('heading', { level: 1, name: en['account.title'] })).toBeVisible();
    const czech = zoomed.getByRole('main').getByRole('button', { name: 'Čeština', exact: true });
    await inView(czech, 'language switch at 200%');
    await czech.click();
    await expect(zoomed.locator('html')).toHaveAttribute('lang', 'cs');
    await zoomed.getByRole('navigation', { name: cs['nav.label'] }).getByRole('link', { name: cs['home.allItems'], exact: true }).click();
    await expect(zoomed.getByRole('heading', { level: 1, name: cs['allItems.title'] })).toBeVisible();
    await main.getByRole('searchbox').fill('cooker hood filter');
    await main.getByRole('button', { name: cs['allItems.searchButton'], exact: true }).click();
    await expect(zoomed.getByRole('region', { name: cs['allItems.results'] }).getByRole('link', { name: renamed, exact: true })).toBeVisible();
    await measure(zoomed, 200, 'All items with a search in Czech');
    const zoomedCsNav = zoomed.getByRole('navigation', { name: cs['nav.label'] });
    await zoomedCsNav.getByRole('button', { name: cs['nav.more'], exact: true }).click();
    await zoomedCsNav.getByRole('link', { name: cs['home.account'], exact: true }).click();
    await expect(zoomed.getByRole('heading', { level: 1, name: cs['account.title'] })).toBeVisible();
    await zoomed.getByRole('main').getByRole('button', { name: 'English', exact: true }).click();
    await expect(zoomed.locator('html')).toHaveAttribute('lang', 'en');
    const cookies = await context.cookies();

    // 400 %: every household route and the item detail in a 320 CSS px layout, with its primary action reachable.
    const { zoomed: deep, ledger: deepLedger } = await launchAtZoom(400);
    await deep.context().addCookies(cookies);
    const deepMain = deep.getByRole('main');
    const routes: Array<{ path: string; name: string; heading: string; ready: Locator; action?: Locator }> = [
      { path: '/', name: 'home', heading: en['home.overview'], ready: deepMain.getByRole('listitem').first(), action: deepMain.getByRole('button', { name: en['items.add'], exact: true }) },
      { path: '/items', name: 'All items', heading: en['allItems.title'], ready: deep.getByRole('region', { name: en['allItems.results'] }).getByRole('listitem').first(), action: deepMain.getByRole('button', { name: en['allItems.searchButton'], exact: true }) },
      { path: `/items/${itemId}`, name: 'item detail', heading: renamed, ready: deepMain.getByRole('heading', { level: 2, name: en['itemDetail.history'] }), action: deepMain.getByRole('button', { name: en['itemDetail.moreActions'], exact: true }) },
      { path: '/people', name: 'People and things', heading: en['subjects.title'], ready: deepMain.getByRole('listitem').first(), action: deepMain.getByRole('button', { name: en['subjects.add'], exact: true }) },
      { path: '/members', name: 'Members', heading: en['members.title'], ready: deepMain.getByRole('list', { name: en['members.list.title'] }).getByRole('listitem').filter({ hasText: zoomLogin }).first(), action: deepMain.getByRole('button', { name: en['members.invite.action'], exact: true }) },
      { path: '/account', name: 'Account', heading: en['account.title'], ready: deepMain.getByRole('heading', { level: 2, name: en['account.group.preferences'] }) },
    ];
    for (const route of routes) {
      await deep.goto(route.path);
      await expect(deep.getByRole('heading', { level: 1, name: route.heading }), `${route.name} heading at 400%`).toBeVisible();
      await expect(route.ready, `${route.name} content at 400%`).toBeVisible();
      await waitForSettledHouseholdRequests(deep);
      await measure(deep, 400, route.name);
      if (route.action) await inView(route.action, `${route.name} primary action at 400%`);
      await inView(deep.getByRole('navigation', { name: en['nav.label'] }).getByRole('link', { name: en['nav.home'], exact: true }), `${route.name} navigation at 400%`);
      await measure(deep, 400, `${route.name} after scrolling to its controls`);
    }
    // The More sheet at 400% (320 x 225 CSS px): it opens above the in-flow bar and every row must be reachable by
    // scrolling the page, with the bar still at the page end. Checked as a clickable Account row, not only as a box.
    await deep.goto('/items');
    await expect(deep.getByRole('heading', { level: 1, name: en['allItems.title'] })).toBeVisible();
    const deepNav = deep.getByRole('navigation', { name: en['nav.label'] });
    await deepNav.getByRole('button', { name: en['nav.more'], exact: true }).scrollIntoViewIfNeeded();
    await deepNav.getByRole('button', { name: en['nav.more'], exact: true }).click();
    const deepAccount = deepNav.getByRole('link', { name: en['home.account'], exact: true });
    await deepAccount.scrollIntoViewIfNeeded();
    await expect(deepAccount, 'Account row reachable in the More sheet at 400%').toBeInViewport();
    await deepAccount.click();
    await expect(deep.getByRole('heading', { level: 1, name: en['account.title'] })).toBeVisible();
    // Exact ledgers: the zoomed page's one boot-probe 401 and any sign-in throttle refusals, nothing from the 400% pages.
    ledger.assertClean(['GET /api/v1/session 401', ...throttleRefusals]);
    deepLedger.assertClean([]);
  } catch (error) {
    primaryFailure = error;
  }
  // Every cleanup step runs even if an earlier one fails; the journey's own failure is reported first.
  let cleanupFailure: unknown;
  console.log(`native-zoom-measurements ${JSON.stringify(measured)}`);
  await test.info().attach('native-zoom-measurements.json', { body: JSON.stringify(measured, null, 2), contentType: 'application/json' }).catch((error) => { cleanupFailure ??= error; });
  for (const context of contexts) await context.close().catch((error) => { cleanupFailure ??= error; });
  for (const profile of profiles) {
    try { rmSync(profile, { recursive: true, force: true }); } catch (error) { cleanupFailure ??= error; }
  }
  if (primaryFailure) throw primaryFailure;
  if (cleanupFailure) throw cleanupFailure;
});

