import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { chooseDetailAction, homeHeadings, ownedHouseholdTest, required, trackInFlightApiFetches } from './appPage';
import { linkedPersonId, pragueDate, serverCompletions, serverItem } from './itemsApi';
import { auditContrast, contrastShortfalls, type ContrastAuditRow } from './contrastAudit';
import { colorString, composite, contrastRatio, parseColor, passesContrastThreshold, type Color } from './contrast';
import { measureTargets, pressedBelow, TARGET_SELECTOR } from './targetSize';
import { createTabRepeatGuard } from './tabRepeatGuard';
import { pageLedger } from './pageLedger';

const baseURL = required('E2E_BASE_URL');
const ownerPassword = required('E2E_EXISTING_PASSWORD');
const e2eClockNow = required('E2E_CLOCK_NOW');
const householdId = required('E2E_ROUTE_A11Y_HOUSEHOLD_ID');
const ownerLogin = required('E2E_ROUTE_A11Y_OWNER_LOGIN');
const expectedCompletionDate = pragueDate(e2eClockNow);
const routeTest = ownedHouseholdTest(baseURL, ownerLogin, ownerPassword);

routeTest('n21. exploratory accessibility evidence: route semantics, target sizing, and zoom layouts', async ({ browser, page }) => {
  const watchPage = async (target: Page, label: string) => {
    await trackInFlightApiFetches(target);
    return pageLedger(target, label);
  };
  // Time budget only, not an assertion: the V4 Home shell (rail, status pills, row title links) adds real Tab stops
  // to every keyboard sweep; locally this test takes ~85 s and CI runners are slower, so 90 s timed out on CI.
  routeTest.setTimeout(180_000);
  const routes: Array<{ path: string; name: string; heading: string; content: (target: Page) => Locator }> = [
    { path: '/', name: 'home', heading: en['home.overview'], content: (target) => target.getByRole('main').getByRole('button', { name: en['items.add'], exact: true }) },
    { path: '/items', name: 'all-items', heading: en['allItems.title'], content: (target) => target.getByRole('region', { name: en['allItems.results'] }).getByRole('listitem').filter({ has: target.getByRole('link', { name: 'Accessibility route edit target', exact: true }) }) },
    { path: '/people', name: 'people', heading: en['subjects.title'], content: (target) => target.getByRole('main').getByRole('listitem').filter({ hasText: 'R'.repeat(64) }) },
    { path: '/members', name: 'members', heading: en['members.title'], content: (target) => target.getByRole('main').getByRole('list').getByRole('listitem').filter({ hasText: 'route_a11y_member_fixture' }) },
    { path: '/account', name: 'account', heading: en['account.title'], content: (target) => target.getByRole('main').locator('[data-account-identity]') },
  ];
  // A route is ready when its h1 and route-specific content are shown and no loading status remains.
  const loadingTexts = [...new Set([en['app.loading'], en['home.loading'], en['items.loading'], en['members.loading'], en['subjects.loading']])];
  const openAccessibilityItem = (target: Page) => target.getByRole('region', { name: en['allItems.results'] }).getByRole('link', { name: accessibilityItemTitle, exact: true });
  const expectReady = async (target: Page, route: { name: string; heading: string; content: (target: Page) => Locator }) => {
    await expect(target.getByRole('heading', { level: 1, name: route.heading }), `${route.name} heading`).toBeVisible();
    await expect(route.content(target), `${route.name} content`).toBeVisible();
    for (const text of loadingTexts) await expect(target.getByText(text, { exact: true }), `${route.name} still loading`).toHaveCount(0);
    if (route.name === 'members') {
      const invitationPanel = target.getByRole('heading', { name: en['members.invitations.title'] }).locator('..');
      await expect(invitationPanel).toContainText(en['members.invitation.status.pending']);
      await expect(invitationPanel).toContainText(en['members.invitation.status.accepted']);
      await expect(invitationPanel).toContainText(en['members.invitation.status.revoked']);
      const pending = target.getByRole('listitem').filter({ has: target.getByRole('button', { name: en['members.invitation.revoke'], exact: true }) });
      await expect(pending).toHaveCount(1);
      await expect(pending).toBeVisible();
    }
  };
  const measured: Array<{ route: string; zoom: number; cssWidth: number; dpr: number; bodyFont: number; overflow: number }> = [];
  const contrastEvidence: ContrastAuditRow[] = [];
  const focusEvidence: Array<{ route: string; stop: string; color: string; background: string; ratio: number | null; unobscured: boolean }> = [];
  const accessibilityItemTitle = 'Accessibility route edit target';
  const accessibilityItemCreate = await page.request.post(`/api/v1/households/${householdId}/items`, {
    headers: { Origin: baseURL, 'Idempotency-Key': `e2e-n21-accessibility-${randomUUID()}` },
    data: { title: accessibilityItemTitle, subjectId: await linkedPersonId(page.request, householdId, ownerLogin), recurrence: null },
  });
  expect(accessibilityItemCreate.status()).toBe(201);
  const accessibilityItemId = (await accessibilityItemCreate.json() as { id: string }).id;
  expect(accessibilityItemId).toMatch(/^[0-9a-f-]{36}$/);
  // WCAG 2.5.8 target-size check for every route, dark, empty and signed-out state, through the one predicate the
  // journey targets and the UX audit also use (targetSize.ts). Visually hidden (.sr-only) controls are excluded; no
  // other exemption applies.
  const targetSizeShortfalls = async (target: Page) => (await target.locator(TARGET_SELECTOR).evaluateAll(measureTargets))
    .filter((node) => !node.srOnly && node.box.width > 0 && node.box.height > 0 && pressedBelow(node, 24))
    .map((node) => ({ name: node.ariaLabel || node.text || node.type, outerHTML: node.outerHTML, rect: node.pressed }));
  const measureContrast = async (target: Page, route: string, expectBoundary = false): Promise<ContrastAuditRow[]> => {
    const rows = await auditContrast(target, route);
    const measuredText = rows.filter((row) => (row.kind === 'text' || row.kind === 'placeholder') && !row.exempt && row.ratio !== null);
    expect(measuredText.length, `${route} has a measured non-exempt text candidate`).toBeGreaterThan(0);
    if (expectBoundary) {
      const measuredBoundaries = rows.filter((row) => row.kind === 'boundary' && row.ratio !== null);
      expect(measuredBoundaries.length, `${route} has a measured control boundary candidate`).toBeGreaterThan(0);
    }
    contrastEvidence.push(...rows);
    return rows;
  };
  const context = await browser.newContext({ baseURL, locale: 'en-US', storageState: await page.context().storageState() });
  const auditPage = await context.newPage();
  const auditLedger = await watchPage(auditPage, 'n21 signed-in audit');
  const signedOutContext = await browser.newContext({ baseURL, locale: 'en-US', storageState: { cookies: [], origins: [] } });
  const signedOut = await signedOutContext.newPage();
  const signedOutLedger = await watchPage(signedOut, 'n21 signed-out audit');
  signedOutLedger.allow('/api/v1/session', 401);
  const signedOutFailures: string[] = [];
  const navigateSignedOut = async (path: string) => {
    const session = signedOut.waitForResponse((response) => response.url().endsWith('/api/v1/session') && response.request().method() === 'GET');
    await signedOut.goto(path);
    expect((await session).status(), `${path} signed-out session is refused`).toBe(401);
    signedOutFailures.push('GET /api/v1/session 401');
  };
  const runAxe = async (target: Page, label: string) => {
    await expectNoAxeViolations(target, label);
  };
  const auditZoom = async (route: (typeof routes)[number], percent: 200 | 400) => {
    const width = 1280 / (percent / 100);
    const zoomContext = await browser.newContext({ baseURL, locale: 'en-US', viewport: { width: 1280, height: 800 }, storageState: await context.storageState() });
    const zoomPage = await zoomContext.newPage();
    const zoomLedger = await watchPage(zoomPage, `n21 ${route.name} ${percent}% zoom`);
    const cdp = await zoomContext.newCDPSession(zoomPage);
    try {
      await zoomPage.goto(route.path);
      await expectReady(zoomPage, route);
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 400, deviceScaleFactor: percent / 100, mobile: false });
      const metrics = await zoomPage.evaluate(() => ({ cssWidth: window.innerWidth, dpr: window.devicePixelRatio, bodyFont: parseFloat(getComputedStyle(document.body).fontSize), overflow: document.documentElement.scrollWidth - window.innerWidth }));
      expect(metrics.cssWidth).toBe(width);
      expect(metrics.dpr).toBe(percent / 100);
      expect(metrics.overflow, `${route.name} ${percent}% overflow`).toBeLessThanOrEqual(0);
      measured.push({ route: route.name, zoom: percent, ...metrics });
    } finally {
      await zoomContext.close();
    }
    zoomLedger.assertClean([]);
  };
  // Keyboard sweep: Tab through the page from the top (or the open dialog). Each stop is identified by a stable
  // per-element id. Focus and ring checks compare the focused indicator with an unfocused baseline measured for every
  // focusable element BEFORE the Tab loop, so the loop never blurs or refocuses an element. Calling blur()/focus()
  // between presses resets a native date input to its first segment, so Tab never leaves it (probe: 30+ presses per
  // engine instead of 3-4).
  //
  // Segment rule: only a native date input may retain focus while Tab advances day/month/year segments. The cap is
  // ADDITIONAL presses after first arrival (not total visits): allow at most 3. Probe without blur/refocus: Chromium
  // and Firefox leave after 4 total presses (3 additional), WebKit after 3; this matches the longest observed behavior.
  // Non-date repeats trap immediately; non-consecutive revisits retain the sweep's existing loop semantics.
  //
  // dialogMode covers a modal dialog[open] (add or edit form). A modal is expected to cycle: the sweep starts on the
  // first Tab stop inside the dialog and must return to that same element. The loop and footer checks do not apply:
  // a dialog has no footer, and returning to the first stop is the intended end of the cycle, not a trap.
  const DATE_SEGMENT_ADDITIONAL_PRESS_CAP = 3;
  type Baseline = { id: string; name: string; region: string; inDialog: boolean; unfocused: string };
  type SweepStop = Baseline & { focused: string; unobscured: boolean; ringColor: string; ringBackgrounds: string[]; pageSurface: string };
  const keyboardSweep = async (target: Page, label: string, mainControlsExpected = true, dialogMode = false, footerLanguageStops: 0 | 2 = 0) => {
    // 1. While nothing has focus, assign sweep ids and measure each focusable element's unfocused indicator.
    // A dialog opens with focus on its first field, so blur first: a baseline taken on a focused control would record its focus ring as "unfocused".
    await target.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    const { expectedMain, baselines } = await target.evaluate((dialog) => {
      // Ids are per sweep: clear ids left by an earlier sweep so a baseline can only describe its own element.
      document.querySelectorAll<HTMLElement>('[data-sweep-id]').forEach((element) => { delete element.dataset.sweepId; });
      let next = 0;
      const scope = dialog ? document.querySelector('dialog[open]') : document.querySelector('main');
      const indicator = (element: HTMLElement) => {
        const style = getComputedStyle(element);
        const outline = style.outlineStyle === 'none' || parseFloat(style.outlineWidth) <= 0 || /rgba\([^)]*,\s*0\)|transparent/.test(style.outlineColor) ? 'none' : `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`;
        return `${outline}|${style.boxShadow}`;
      };
      const ids: string[] = [];
      const baselines: Baseline[] = [];
      document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])').forEach((element) => {
        if (element.matches(':disabled')) return;
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0 || element.closest('[inert],[hidden]') || getComputedStyle(element).visibility === 'hidden') return;
        if (element.matches('input[type="radio"]') && !(element as HTMLInputElement).checked && document.querySelector(`input[type="radio"][name="${CSS.escape((element as HTMLInputElement).name)}"]:checked`)) return; // one tab stop per radio group
        const inDialog = !!element.closest('dialog[open]');
        element.dataset.sweepId = `${inDialog ? 'dialog' : 'page'}-${next += 1}`;
        const region = element.closest('main') ? 'main' : element.closest('nav') ? 'nav' : element.closest('footer') ? 'footer' : element.closest('header') ? 'header' : 'other';
        baselines.push({ id: element.dataset.sweepId, name: (element.getAttribute('aria-label') ?? element.textContent ?? element.tagName).trim().slice(0, 40), region, inDialog, unfocused: indicator(element) });
        if (dialog ? inDialog : !!scope?.contains(element)) ids.push(element.dataset.sweepId);
      });
      return { expectedMain: ids, baselines };
    }, dialogMode);
    const baselineById = new Map(baselines.map((baseline) => [baseline.id, baseline] as const));

    // 2. Start with nothing focused (dialog: its heading, so the first Tab enters the dialog's first control).
    if (dialogMode) await target.getByRole('dialog').getByRole('heading', { level: 2 }).first().focus();
    else await target.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0); });

    // 3. Tab loop: measure only; never blur or refocus.
    const stops: SweepStop[] = [];
    const visited = new Set<string>();
    const repeatGuard = createTabRepeatGuard(DATE_SEGMENT_ADDITIONAL_PRESS_CAP);
    let loop = '';
    let trap = '';
    let cycled = false;
    let escaped = '';
    let boundarySeen = false;
    for (let index = 0; index < 150; index += 1) {
      await target.keyboard.press('Tab');
      // Let focus transitions finish (transition-colors animates the outline) before reading the settled ring.
      await target.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== 'running'));
      const measured = await target.evaluate((position) => {
        const element = document.activeElement as HTMLElement | null;
        if (!element || element === document.body) return null;
        element.dataset.sweepId ??= `${element.closest('dialog[open]') ? 'dialog' : 'other'}-unlisted-${position}`;
        const style = getComputedStyle(element);
        const outline = style.outlineStyle === 'none' || parseFloat(style.outlineWidth) <= 0 || /rgba\([^)]*,\s*0\)|transparent/.test(style.outlineColor) ? 'none' : `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`;
        const focused = `${outline}|${style.boxShadow}`;
        let ringColor = style.outlineColor;
        if (style.outlineStyle === 'none' || parseFloat(style.outlineWidth) <= 0) ringColor = style.boxShadow.match(/rgba?\([^)]*\)|#[0-9a-fA-F]{3,8}/)?.[0] ?? 'transparent';
        // Normalize colours (Chromium serializes color-mix() as oklab()) to rgba via canvas; fail closed on unknown values.
        const canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        const context = canvas.getContext('2d', { willReadFrequently: true })!;
        const toRgba = (value: string) => {
          if (!CSS.supports('color', value)) return `unsupported ${value}`;
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = value;
          context.fillRect(0, 0, 1, 1);
          const [r, g, b, alpha] = context.getImageData(0, 0, 1, 1).data;
          return `rgba(${r}, ${g}, ${b}, ${alpha / 255})`;
        };
        const ringBackgrounds: string[] = [];
        for (let ancestor: Element | null = element.parentElement; ancestor; ancestor = ancestor.parentElement) ringBackgrounds.unshift(toRgba(getComputedStyle(ancestor).backgroundColor));
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        const unobscured = !!hit && (hit === element || element.contains(hit) || hit.contains(element));
        const pageSurface = toRgba(getComputedStyle(document.documentElement).backgroundColor !== 'rgba(0, 0, 0, 0)' ? getComputedStyle(document.documentElement).backgroundColor : getComputedStyle(document.body).backgroundColor);
        return { id: element.dataset.sweepId, isNativeDate: element.matches('input[type="date"]'), focused, unobscured, ringColor: toRgba(ringColor), ringBackgrounds, pageSurface };
      }, index);
      if (!measured) {
        // Focus is on the document body. In a modal dialog this is the browser's end-of-cycle step (Chromium and
        // WebKit leave the modal for one press before wrapping; measured with a probe), and it is allowed only
        // directly after the dialog's last control. Anywhere else in a modal, focus escaped the dialog.
        if (dialogMode && stops.length > 0 && !boundarySeen && stops.length === expectedMain.length) { boundarySeen = true; continue; }
        if (!dialogMode) break;
        escaped = `focus left the dialog after ${stops.at(-1)?.name ?? 'the dialog heading'} (${stops.length}/${expectedMain.length} controls)`;
        break;
      }
      // The boundary is valid only when the cycle has already reached every expected control, and the next stop must
      // be the first dialog control again. Anything else means focus left the dialog before the cycle completed.
      if (boundarySeen) {
        // Chromium and WebKit wrap a modal through its scroll container: last control, body, then the <dialog>
        // element itself (it is focusable because it scrolls), then the first control. Only the dialog element may
        // appear once between the boundary and the first control; any other element is an escape.
        const wrapsThroughDialog = await target.evaluate(() => document.activeElement === document.querySelector('dialog[open]'));
        if (!wrapsThroughDialog && measured.id !== stops[0]?.id) { escaped = `after the modal boundary focus went to ${measured.id}, not the first dialog control`; break; }
        if (wrapsThroughDialog) { boundarySeen = true; continue; }
      }
      boundarySeen = false;
      const repeat = repeatGuard.observe(measured.id, measured.isNativeDate);
      if (repeat === 'trap') { trap = `${measured.id} retained focus on a non-date element or exceeded the native date segment allowance`; break; }
      if (repeat === 'segment') continue;
      if (dialogMode && stops.length > 0 && measured.id === stops[0]!.id) { cycled = true; break; }
      if (visited.has(measured.id)) { loop = measured.id; break; }
      visited.add(measured.id);
      const baseline = baselineById.get(measured.id);
      // Fail closed: an element first reached during the loop has no pre-loop baseline.
      stops.push({
        id: measured.id,
        name: baseline?.name ?? `UNMEASURED ${measured.id}`,
        region: baseline?.region ?? 'unmeasured',
        inDialog: baseline?.inDialog ?? measured.id.startsWith('dialog'),
        unfocused: baseline?.unfocused ?? 'UNMEASURED',
        focused: measured.focused,
        unobscured: measured.unobscured,
        ringColor: measured.ringColor,
        ringBackgrounds: measured.ringBackgrounds,
        pageSurface: measured.pageSurface,
      });
      if (!dialogMode && baseline?.region === 'footer' && stops.filter((stop) => stop.region === 'footer').length >= 2) break;
    }

    // 4. Assertions. Ring contrast is computed against the actual surface behind the focused element.
    const focusRatios = stops.map((stop) => {
      const foreground = parseColor(stop.ringColor);
      const layers = stop.ringBackgrounds.map(parseColor);
      const base = parseColor(stop.pageSurface);
      const background = layers.every((layer) => layer !== null) && base ? layers.reduce<Color>((backdrop, layer) => composite(layer!, backdrop), base) : null;
      const ratio = foreground && background ? contrastRatio(composite(foreground, background), background) : null;
      const evidence = { route: label, stop: `${stop.region}:${stop.name}`, color: stop.ringColor, background: background ? colorString(background) : `unparsed ${stop.ringBackgrounds.join(' > ')}`, ratio, unobscured: stop.unobscured };
      focusEvidence.push(evidence);
      return evidence;
    });
    console.log(`focus-contrast ${label} ${JSON.stringify(focusRatios)}`);
    console.log(`keyboard-sweep ${label} ${JSON.stringify(stops.map((stop) => `${stop.region}:${stop.name}`))}`);
    expect(trap, `${label} keyboard trap: focus held on one element`).toBe('');
    expect(escaped, `${label} modal focus escaped the dialog`).toBe('');
    expect(stops.filter((stop) => stop.unfocused === 'UNMEASURED').map((stop) => stop.name), `${label} stops with no pre-loop baseline (fail closed)`).toEqual([]);
    expect(stops.filter((stop) => stop.focused === stop.unfocused || stop.focused === 'none|none').map((stop) => `${stop.name} [${stop.focused}]`), `${label} stops whose focus does not change the outline or shadow`).toEqual([]);
    expect(stops.filter((stop) => !stop.unobscured).map((stop) => stop.name), `${label} obscured focus`).toEqual([]);
    expect(focusRatios.filter((row) => row.ratio === null || row.ratio < 3), `${label} focus ring contrast >= 3:1 against the actual surface`).toEqual([]);
    const reached = stops.map((stop) => stop.id);
    if (dialogMode) {
      expect(loop, `${label} modal sweep repeated a stop other than its first control`).toBe('');
      expect(cycled, `${label} modal Tab cycle returns to its first control`).toBe(true);
      expect(stops.filter((stop) => !stop.inDialog).map((stop) => stop.name), `${label} modal focus stays inside dialog[open]`).toEqual([]);
      expect(expectedMain.length, `${label} modal has visible controls`).toBeGreaterThan(0);
      expect([...reached].sort(), `${label} modal reaches every visible dialog control exactly once`).toEqual([...expectedMain].sort());
    } else {
      expect(loop, `${label} focus revisited a stop before the footer (loop)`).toBe('');
      if (mainControlsExpected) expect(expectedMain.length, `${label} has controls in main`).toBeGreaterThan(0);
      else expect(expectedMain, `${label} has no controls in main`).toEqual([]);
      const reachedMain = stops.filter((stop) => stop.region === 'main').map((stop) => stop.id);
      expect([...reachedMain].sort(), `${label} reaches every visible control in main, each once`).toEqual([...expectedMain].sort());
      // Signed-out pages keep exactly two footer language buttons; signed-in pages carry Account instead.
      const footerStops = stops.filter((stop) => stop.region === 'footer');
      expect(footerStops.length, `${label} footer language stops`).toBe(footerLanguageStops);
      if (footerLanguageStops > 0) {
        const firstFooter = stops.findIndex((stop) => stop.region === 'footer');
        expect(stops.slice(firstFooter).every((stop) => stop.region === 'footer'), `${label} footer is last in order`).toBe(true);
      }
    }
  };
  try {
    const fixturePage = await context.newPage();
    const fixtureLedger = await watchPage(fixturePage, 'n21 contrast auditor self-test');
    try {
      await fixturePage.setContent(`
        <html>
          <body style="margin: 0; background: #faf7f2; color: #25302b">
            <input id="fx-transparent" style="background: transparent; border: 1px solid #d8d0c3">
            <input id="fx-value" value="Low contrast value" style="color: #c8c8c8; background: #fff; border: 1px solid #857c6e">
            <textarea id="fx-notes" style="color: #c8c8c8; background: #fff">Low contrast notes</textarea>
            <select id="fx-subject" style="color: #c8c8c8; background: #fff"><option>Low contrast option</option></select>
            <input id="fx-passing" value="Passing value" style="color: #25302b; background: #fff; border: 1px solid #857c6e">
          </body>
        </html>
      `);
      const fixtureRows = await auditContrast(fixturePage, 'auditor-self-test');
      const transparentBoundary = fixtureRows.find((row) => row.kind === 'boundary' && row.name === 'input#fx-transparent');
      expect(transparentBoundary, 'transparent fixture boundary is collected').toBeDefined();
      expect(transparentBoundary?.exempt, 'transparent fill cannot exempt its low-contrast border').toBe(false);
      expect(transparentBoundary?.ratio, 'transparent fixture border is below 3:1').toBeLessThan(3);

      const expectFailingText = (name: string) => {
        const row = fixtureRows.find((candidate) => candidate.kind === 'text' && candidate.name === name);
        expect(row, `${name} text is collected`).toBeDefined();
        expect(row?.exempt, `${name} is not exempt`).toBe(false);
        expect(row?.ratio, `${name} fails its text threshold`).toBeLessThan(row?.threshold ?? 0);
      };
      expectFailingText('input#fx-value[value]');
      expectFailingText('textarea#fx-notes[value]');
      expectFailingText('select#fx-subject[value]');

      const passingText = fixtureRows.find((row) => row.kind === 'text' && row.name === 'input#fx-passing[value]');
      const passingBoundary = fixtureRows.find((row) => row.kind === 'boundary' && row.name === 'input#fx-passing');
      expect(passingText, 'passing control text is collected').toBeDefined();
      expect(passingText?.exempt, 'passing control text is not exempt').toBe(false);
      expect(passingText?.ratio, 'passing control text meets its threshold').toBeGreaterThanOrEqual(passingText?.threshold ?? Infinity);
      expect(passingBoundary, 'passing control boundary is collected').toBeDefined();
      expect(passingBoundary?.ratio, 'passing control border meets its threshold').toBeGreaterThanOrEqual(passingBoundary?.threshold ?? Infinity);
    } finally {
      fixtureLedger.assertClean([]);
      await fixturePage.close();
    }

    for (const route of routes) {
      await auditPage.setViewportSize({ width: 1280, height: 800 });
      await auditPage.goto(route.path);
      await expectReady(auditPage, route);
      await expect(auditPage).toHaveTitle(`${route.heading} — Tendo`);
      await measureContrast(auditPage, route.name, route.name === 'all-items');
      const aria = await auditPage.locator('body').ariaSnapshot();
      console.log(`aria-snapshot ${route.name}\n${aria}`);
      await test.info().attach(`aria-${route.name}.txt`, { body: aria, contentType: 'text/plain' });
      expect(aria, `${route.name} has main landmark`).toContain('main');
      const tooSmall = await targetSizeShortfalls(auditPage);
      await test.info().attach(`targets-${route.name}.json`, { body: JSON.stringify(tooSmall, null, 2), contentType: 'application/json' });
      expect(tooSmall, `${route.name} WCAG 2.5.8 target-size review`).toEqual([]);
      await runAxe(auditPage, `${route.name}-default`);
      // Account's main now contains the in-page language and Appearance switches, so sweep every visible control.
      await keyboardSweep(auditPage, route.name);
      // Repeat the full route audit with the real persisted preference; never synthesize data-theme.
      await auditPage.evaluate(() => localStorage.setItem('tendo.theme', 'dark'));
      await auditPage.goto(route.path);
      await expectReady(auditPage, route);
      await expect(auditPage.locator('html'), `${route.name} dark preference applied`).toHaveAttribute('data-theme', 'dark');
      await measureContrast(auditPage, `${route.name}-dark`, route.name === 'all-items');
      await runAxe(auditPage, `${route.name}-dark`);
      await keyboardSweep(auditPage, `${route.name}-dark`);
      const darkTargets = await targetSizeShortfalls(auditPage);
      expect(darkTargets, `${route.name} dark WCAG 2.5.8 target-size`).toEqual([]);
      if (route.name !== 'account') {
        await auditPage.evaluate(() => localStorage.removeItem('tendo.theme'));
        await auditPage.goto(route.path);
        await expectReady(auditPage, route);
        await expect(auditPage.locator('html'), `${route.name} restored light/system theme`).not.toHaveAttribute('data-theme', 'dark');
      }
      if (route.name === 'account') {
        const appearance = auditPage.getByRole('main').getByRole('group', { name: en['account.appearance.title'], exact: true });
        await appearance.getByRole('button', { name: en['account.appearance.dark'], exact: true }).click();
        await expect(auditPage.locator('html')).toHaveAttribute('data-theme', 'dark');
        await auditPage.reload();
        await expect(auditPage.getByRole('heading', { level: 1, name: en['account.title'] })).toBeVisible();
        await expect(auditPage.getByRole('main').getByRole('group', { name: en['account.appearance.title'], exact: true })
          .getByRole('button', { name: en['account.appearance.dark'], exact: true })).toHaveAttribute('aria-pressed', 'true');
        await measureContrast(auditPage, 'account-dark');
        await keyboardSweep(auditPage, 'account-dark');
        await appearance.getByRole('button', { name: en['account.appearance.system'], exact: true }).click();
        await expect(auditPage.locator('html')).not.toHaveAttribute('data-theme');
      }
      for (const zoom of [200, 400] as const) await auditZoom(route, zoom);
    }
    // Measure form states separately from route-entry evidence, including populated control values.
    await auditPage.goto(routes[0].path);
    await expectReady(auditPage, routes[0]);
    await auditPage.getByRole('button', { name: en['items.add'], exact: true }).click();
    const addForm = auditPage.getByRole('form', { name: en['items.add.formLabel'] });
    await expect(addForm).toBeVisible();
    await addForm.getByLabel(en['items.title'], { exact: true }).fill('Contrast evidence item');
    await addForm.getByRole('switch', { name: en['items.repeat'], exact: true }).check();
    const addRows = await measureContrast(auditPage, 'home-add-form', true);
    expect(addRows.some((row) => row.kind === 'text' && row.name.endsWith('[value]')), 'home-add-form has a measured [value] text row').toBe(true);
    await auditPage.evaluate(() => localStorage.setItem('tendo.theme', 'dark'));
    await auditPage.goto(routes[0].path);
    await expectReady(auditPage, routes[0]);
    await expect(auditPage.locator('html'), 'home add form dark preference applied').toHaveAttribute('data-theme', 'dark');
    await auditPage.getByRole('button', { name: en['items.add'], exact: true }).click();
    const darkAddForm = auditPage.getByRole('form', { name: en['items.add.formLabel'] });
    await expect(darkAddForm).toBeVisible();
    await darkAddForm.getByLabel(en['items.title'], { exact: true }).fill('Contrast evidence item');
    await darkAddForm.getByRole('switch', { name: en['items.repeat'], exact: true }).check();
    await expect(auditPage.locator('dialog[open]')).toBeVisible();
    const darkAddRows = await measureContrast(auditPage, 'home-add-form-dark', true);
    expect(darkAddRows.some((row) => row.kind === 'text' && row.name.endsWith('[value]')), 'dark home-add-form has a measured [value] text row').toBe(true);
    await runAxe(auditPage, 'home-add-form-dark');
    await keyboardSweep(auditPage, 'home-add-form-dark', true, true);
    await darkAddForm.getByRole('button', { name: en['items.cancel'], exact: true }).click();
    await auditPage.evaluate(() => localStorage.removeItem('tendo.theme'));
    await auditPage.goto(routes[0].path);
    await expectReady(auditPage, routes[0]);
    await auditPage.getByRole('button', { name: en['items.add'], exact: true }).click();
    const lightAddForm = auditPage.getByRole('form', { name: en['items.add.formLabel'] });
    await lightAddForm.getByLabel(en['items.title'], { exact: true }).fill('Contrast evidence item');
    await lightAddForm.getByRole('switch', { name: en['items.repeat'], exact: true }).check();
    await lightAddForm.getByRole('button', { name: en['items.cancel'], exact: true }).click();
    await expect(lightAddForm).toHaveCount(0);

    await auditPage.goto(routes[1].path);
    await expectReady(auditPage, routes[1]);
    await openAccessibilityItem(auditPage).click();
    await expect(auditPage.getByRole('heading', { level: 1 })).toBeVisible();
    await chooseDetailAction(auditPage, en['itemDetail.edit.button']);
    const editForm = auditPage.getByRole('form', { name: en['itemDetail.edit.formLabel'] });
    await expect(editForm).toBeVisible();
    const editRows = await measureContrast(auditPage, 'item-edit-form', true);
    expect(editRows.some((row) => row.kind === 'text' && row.name.endsWith('[value]')), 'item-edit-form has a measured [value] text row').toBe(true);
    await auditPage.evaluate(() => localStorage.setItem('tendo.theme', 'dark'));
    await auditPage.goto(routes[1].path);
    await expectReady(auditPage, routes[1]);
    await openAccessibilityItem(auditPage).click();
    await expect(auditPage.getByRole('heading', { level: 1 })).toBeVisible();
    await chooseDetailAction(auditPage, en['itemDetail.edit.button']);
    const darkEditForm = auditPage.getByRole('form', { name: en['itemDetail.edit.formLabel'] });
    await expect(darkEditForm).toBeVisible();
    await expect(auditPage.locator('html'), 'item edit form dark preference applied').toHaveAttribute('data-theme', 'dark');
    const darkEditRows = await measureContrast(auditPage, 'item-edit-form-dark', true);
    expect(darkEditRows.some((row) => row.kind === 'text' && row.name.endsWith('[value]')), 'dark item-edit-form has measured value text').toBe(true);
    await runAxe(auditPage, 'item-edit-form-dark');
    await keyboardSweep(auditPage, 'item-edit-form-dark', true, true);
    await darkEditForm.getByRole('button', { name: en['items.cancel'], exact: true }).click();
    await auditPage.evaluate(() => localStorage.removeItem('tendo.theme'));
    await auditPage.goto(routes[1].path);
    await expectReady(auditPage, routes[1]);
    await openAccessibilityItem(auditPage).click();
    await expect(auditPage.getByRole('heading', { level: 1 })).toBeVisible();
    await chooseDetailAction(auditPage, en['itemDetail.edit.button']);
    const lightEditForm = auditPage.getByRole('form', { name: en['itemDetail.edit.formLabel'] });
    await lightEditForm.getByRole('button', { name: en['items.cancel'], exact: true }).click();
    await expect(lightEditForm).toHaveCount(0);

    // An undone receipt is readable history, not an inactive control: it must meet 1.4.3 like any text.
    // This step files its own one-off item and leaves it done with one undone and one active receipt through the
    // public item and completion API (complete, undo, complete); n1 (recurrence-cadence.spec.ts) proves the same
    // sequence through Done and Undo on Home.
    const undoneHistoryTitle = 'Book dental check';
    const undoneHistoryItemsPath = `/api/v1/households/${householdId}/items`;
    const undoneHistoryCreate = await page.request.post(undoneHistoryItemsPath, {
      headers: { Origin: baseURL, 'Idempotency-Key': `e2e-n21-undone-history-${randomUUID()}` },
      data: { title: undoneHistoryTitle, subjectId: await linkedPersonId(page.request, householdId, ownerLogin), recurrence: null },
    });
    expect(undoneHistoryCreate.status()).toBe(201);
    const undoneHistoryPath = `${undoneHistoryItemsPath}/${(await undoneHistoryCreate.json() as { id: string }).id}`;
    const completeUndoneHistoryItem = async (key: string) => {
      const current = await page.request.get(undoneHistoryPath);
      expect(current.status()).toBe(200);
      const completion = await page.request.post(`${undoneHistoryPath}/completions`, {
        headers: { Origin: baseURL, 'If-Match': current.headers()['etag']!, 'Idempotency-Key': `e2e-n21-undone-history-${key}-${randomUUID()}` },
        data: { completedOn: expectedCompletionDate },
      });
      expect(completion.status()).toBe(201);
      return (await completion.json() as { id: string }).id;
    };
    const firstUndoneHistoryReceipt = await completeUndoneHistoryItem('first');
    const beforeUndoneHistoryUndo = await page.request.get(undoneHistoryPath);
    expect(beforeUndoneHistoryUndo.status()).toBe(200);
    const undoneHistoryUndo = await page.request.patch(`${undoneHistoryPath}/completions/${firstUndoneHistoryReceipt}`, {
      headers: { Origin: baseURL, 'If-Match': beforeUndoneHistoryUndo.headers()['etag']! }, data: { undone: true },
    });
    expect(undoneHistoryUndo.status()).toBe(200);
    await completeUndoneHistoryItem('second');
    const undoneHistoryItem = await serverItem(page.request, householdId, undoneHistoryTitle, true);
    expect(undoneHistoryItem).toMatchObject({ done: true, lastCompletedOn: expectedCompletionDate });
    const undoneHistoryReceipts = await serverCompletions(page.request, householdId, undoneHistoryItem.id);
    expect(undoneHistoryReceipts, 'item detail fixture has two receipts').toHaveLength(2);
    expect(undoneHistoryReceipts.filter((completion) => completion.undoneAt === null), 'item detail fixture has one active receipt').toHaveLength(1);
    const undoneReceipts = undoneHistoryReceipts.filter((completion) => completion.undoneAt !== null);
    expect(undoneReceipts.map((completion) => completion.id), 'item detail fixture has exactly the undone first receipt').toEqual([firstUndoneHistoryReceipt]);
    expect(undoneReceipts.length, 'item detail fixture has an undone receipt').toBeGreaterThan(0);
    await auditPage.goto(`/items/${undoneHistoryItem.id}`);
    await expect(auditPage).toHaveTitle(`${undoneHistoryTitle} — Tendo`);
    const historySection = auditPage.getByRole('main').getByRole('heading', { level: 2, name: en['itemDetail.history'], exact: true }).locator('xpath=ancestor::section[1]');
    const undoneDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${undoneReceipts[0]!.completedOn}T00:00:00Z`));
    const undoneText = en['itemDetail.historyUndone'].replace('{{date}}', undoneDate);
    await expect(historySection.getByText(undoneText, { exact: true }).first()).toBeVisible();
    const historyRows = await measureContrast(auditPage, 'item-detail-undone-history');
    expect(historyRows.filter((row) => row.kind === 'text' && !row.exempt && row.ratio !== null).length, 'undone history text measured').toBeGreaterThan(0);
    await auditPage.evaluate(() => localStorage.setItem('tendo.theme', 'dark'));
    await auditPage.goto(`/items/${undoneHistoryItem.id}`);
    await expect(auditPage.getByRole('heading', { level: 1, name: undoneHistoryTitle })).toBeVisible();
    await expect(auditPage.locator('html'), 'undone history dark preference applied').toHaveAttribute('data-theme', 'dark');
    const darkHistoryRows = await measureContrast(auditPage, 'item-detail-undone-history-dark');
    expect(darkHistoryRows.filter((row) => row.kind === 'text' && !row.exempt && row.ratio !== null).length, 'dark undone history text measured').toBeGreaterThan(0);
    await runAxe(auditPage, 'item-detail-undone-history-dark');
    await keyboardSweep(auditPage, 'item-detail-undone-history-dark');
    await auditPage.evaluate(() => localStorage.removeItem('tendo.theme'));

    // Readiness includes asynchronously loaded content: login's OIDC provider button.
    const signedOutRoutes: Array<{ path: string; name: string; findTitle: string; content: (target: Page) => Locator }> = [
      { path: '/', name: 'login', findTitle: en['login.title'], content: (target) => target.getByRole('button', { name: /^Sign in with / }) },
      { path: '/invite#' + 'A'.repeat(43), name: 'invitation-acceptance', findTitle: en['invite.title'], content: (target) => target.getByRole('button', { name: en['invite.create'], exact: true }) },
      // This group runs with registration disabled: the direct link is the sign-in screen with the closed notice.
      { path: '/register', name: 'register-closed', findTitle: en['login.title'], content: (target) => target.getByRole('status').filter({ hasText: en['registration.closed.notice'] }) },
    ];
    // Dark empty and recoverable error states are scanned independently of the populated route baseline.
    await auditPage.evaluate(() => localStorage.setItem('tendo.theme', 'dark'));
    await auditPage.goto('/items');
    await expectReady(auditPage, routes[1]);
    await expect(auditPage.locator('html'), 'All items dark state applied').toHaveAttribute('data-theme', 'dark');
    // Reach the no-match state by a fresh navigation to its URL (the app's own ?q= route state), not by a search
    // click: after a click, the browser's sequential focus start sits on the Search button, so the keyboard sweep
    // would begin past the search field and not measure it.
    await auditPage.goto('/items?q=' + encodeURIComponent('zz no item matches dark accessibility empty state'));
    // expectReady() waits for a populated row, which a no-match state never shows; wait for the empty heading instead.
    await expect(auditPage.getByRole('heading', { level: 1, name: en['allItems.title'] })).toBeVisible();
    await expect(auditPage.getByRole('main').getByRole('heading', { level: 2, name: en['allItems.noMatch'], exact: true })).toBeVisible();
    const darkSearch = auditPage.getByRole('searchbox', { name: en['allItems.search'], exact: true });
    await expect(darkSearch, 'All items search field present in dark empty state').toBeVisible();
    await expect(darkSearch).toHaveValue('zz no item matches dark accessibility empty state');
    await expect(auditPage.getByRole('region', { name: en['allItems.results'] }).getByRole('listitem')).toHaveCount(0);
    // The visible empty-state title; the sr-only live region repeats the same copy by design (announcement).
    await expect(auditPage.getByRole('main').getByRole('heading', { level: 2, name: en['allItems.noMatch'], exact: true })).toBeVisible();
    await runAxe(auditPage, 'all-items-empty-dark');
    const emptyRows = await measureContrast(auditPage, 'all-items-empty-dark');
    expect(emptyRows.some((row) => row.kind === 'text' && !row.exempt && row.ratio !== null), 'dark empty state has measured text').toBe(true);
    await keyboardSweep(auditPage, 'all-items-empty-dark');
    const emptyTargets = await targetSizeShortfalls(auditPage);
    await test.info().attach('targets-all-items-empty-dark.json', { body: JSON.stringify(emptyTargets, null, 2), contentType: 'application/json' });
    expect(emptyTargets, 'dark empty state targets >=24').toEqual([]);
    const failureUrl = `**/api/v1/households/${householdId}/items/summary*`;
    const failure = (route: import('@playwright/test').Route) => route.fulfill({ status: 500, contentType: 'application/problem+json', body: JSON.stringify({ type: 'about:blank', title: 'Unavailable', status: 500, code: 'unavailable' }) });
    const allowSummary500 = auditLedger.allow(`/api/v1/households/${householdId}/items/summary`, 500);
    await auditPage.route(failureUrl, failure);
    await auditPage.goto('/');
    await expect(auditPage.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
    await expect(auditPage.getByRole('button', { name: en['app.error.retry'], exact: true })).toBeVisible();
    await expect(auditPage.locator('html'), 'home error dark state applied').toHaveAttribute('data-theme', 'dark');
    await runAxe(auditPage, 'home-error-dark');
    const errorRows = await measureContrast(auditPage, 'home-error-dark');
    expect(errorRows.some((row) => row.kind === 'text' && !row.exempt && row.ratio !== null), 'dark error state has measured text').toBe(true);
    await keyboardSweep(auditPage, 'home-error-dark');
    await auditPage.unroute(failureUrl, failure);
    allowSummary500();

    for (const route of signedOutRoutes) {
      await navigateSignedOut(route.path);
      await expect(signedOut.getByRole('main')).toBeVisible();
      await expect(signedOut.getByRole('heading', { level: 1, name: route.findTitle })).toBeVisible();
      await expect(route.content(signedOut), `${route.name} content`).toBeVisible();
      await measureContrast(signedOut, route.name, route.name === 'login' || route.name === 'invitation-acceptance');
      const aria = await signedOut.locator('body').ariaSnapshot();
      console.log(`aria-snapshot ${route.name}\n${aria}`);
      await test.info().attach(`aria-${route.name}.txt`, { body: aria, contentType: 'text/plain' });
      const targets = await targetSizeShortfalls(signedOut);
      await test.info().attach(`targets-${route.name}.json`, { body: JSON.stringify(targets, null, 2), contentType: 'application/json' });
      expect(targets, `${route.name} target size >=24`).toEqual([]);
      await runAxe(signedOut, `${route.name}-default`);
      await keyboardSweep(signedOut, route.name, true, false, 2);
      for (const percent of [200, 400] as const) {
        const width = 1280 / (percent / 100);
        const zoomContext = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 }, storageState: { cookies: [], origins: [] } });
        const zoomPage = await zoomContext.newPage();
        const signedOutZoomLedger = await watchPage(zoomPage, `n21 ${route.name} ${percent}% signed-out zoom`);
        const zoomCDP = await zoomContext.newCDPSession(zoomPage);
        signedOutZoomLedger.allow('/api/v1/session', 401);
        try {
          const session = zoomPage.waitForResponse((response) => response.url().endsWith('/api/v1/session') && response.request().method() === 'GET');
          await zoomPage.goto(route.path);
          expect((await session).status(), `${route.name} zoom session is refused`).toBe(401);
          await expect(zoomPage.getByRole('heading', { level: 1, name: route.findTitle })).toBeVisible();
          await zoomCDP.send('Emulation.setDeviceMetricsOverride', { width, height: 400, deviceScaleFactor: percent / 100, mobile: false });
          const metrics = await zoomPage.evaluate(() => ({ cssWidth: window.innerWidth, dpr: window.devicePixelRatio, bodyFont: parseFloat(getComputedStyle(document.body).fontSize), overflow: document.documentElement.scrollWidth - window.innerWidth }));
          expect(metrics.cssWidth).toBe(width);
          expect(metrics.dpr).toBe(percent / 100);
          expect(metrics.overflow, `${route.name} ${percent}% overflow`).toBeLessThanOrEqual(0);
          measured.push({ route: route.name, zoom: percent, ...metrics });
        } finally {
          await zoomContext.close();
        }
        signedOutZoomLedger.assertClean(['GET /api/v1/session 401']);
      }
      if (route.name === 'invitation-acceptance') {
        await signedOut.goto(route.path);
        await expect(signedOut).toHaveURL(/\/invite$/);
      } else {
        await navigateSignedOut(route.path);
      }
      if (route.name === 'invitation-acceptance') {
        // useInviteVisit captures and strips #token with replaceState, so after the first document load the URL is
        // /invite. Persist the preference on that page, then perform an actual reload (not another hash-only goto).
        await expect(signedOut).toHaveURL(/\/invite$/);
        const marker = `invite-document-${Date.now()}`;
        await signedOut.evaluate((value) => { (window as unknown as { __inviteReloadMarker?: string }).__inviteReloadMarker = value; }, marker);
        const beforeHash = await signedOut.evaluate(() => performance.getEntriesByType('navigation').length);
        await signedOut.goto('/invite#' + 'B'.repeat(43));
        const hashEvidence = await signedOut.evaluate(() => ({
          marker: (window as unknown as { __inviteReloadMarker?: string }).__inviteReloadMarker ?? null,
          navigationEntries: performance.getEntriesByType('navigation').length,
          path: `${location.pathname}${location.hash}`,
        }));
        expect(hashEvidence.marker, 'hash-only invite goto retains the current window').toBe(marker);
        expect(hashEvidence.navigationEntries).toBe(beforeHash);
        await expect(signedOut).toHaveURL(/\/invite$/); // useInviteVisit strips the new token with replaceState
        await signedOut.evaluate(() => localStorage.setItem('tendo.theme', 'dark'));
        await signedOut.evaluate(() => { (window as unknown as { __inviteReloadMarker?: string }).__inviteReloadMarker = 'before-fresh-load'; });
        // The app strips #token from history, so page.reload() would lose the invitation. A fresh navigation to
        // the original token URL through about:blank proves the stored preference on a new document and preserves token.
        await signedOut.goto('about:blank');
        await navigateSignedOut(route.path);
        const reloadEvidence = await signedOut.evaluate(() => ({
          marker: (window as unknown as { __inviteReloadMarker?: string }).__inviteReloadMarker ?? null,
          navigationEntries: performance.getEntriesByType('navigation').length,
          navigationType: (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type ?? null,
          path: `${location.pathname}${location.hash}`,
        }));
        expect(reloadEvidence.marker, 'fresh invite document does not retain the previous window marker').toBeNull();
        expect(reloadEvidence.navigationEntries).toBeGreaterThan(0);
        expect(reloadEvidence.navigationType).toBe('navigate');
        expect(reloadEvidence.path).toBe('/invite'); // useInviteVisit strips the token after capturing it
        await expect(route.content(signedOut), 'fresh token URL still renders the invitation').toBeVisible();
      } else {
        await signedOut.evaluate(() => localStorage.setItem('tendo.theme', 'dark'));
        await navigateSignedOut(route.path);
      }
      await expect(signedOut.getByRole('heading', { level: 1, name: route.findTitle })).toBeVisible();
      await expect(signedOut.locator('html'), `${route.name} dark preference applied`).toHaveAttribute('data-theme', 'dark');
      await measureContrast(signedOut, `${route.name}-dark`, route.name === 'login' || route.name === 'invitation-acceptance');
      await runAxe(signedOut, `${route.name}-dark`);
      const darkTargets = await targetSizeShortfalls(signedOut);
      expect(darkTargets, `${route.name} dark target size >=24`).toEqual([]);
      await keyboardSweep(signedOut, `${route.name}-dark`, true, false, 2);
      await signedOut.evaluate(() => localStorage.removeItem('tendo.theme'));
      if (route.name === 'invitation-acceptance') await signedOut.goto(route.path);
      else await navigateSignedOut(route.path);
    }

    const contrastPairs = [...new Set(contrastEvidence.map((row) => `${row.foreground} on ${row.background}`))];
    const contrastSummary = contrastPairs.map((pair) => {
      const matchingRows = contrastEvidence.filter((row) => `${row.foreground} on ${row.background}` === pair);
      const measuredRatios = matchingRows.flatMap((row) => row.ratio === null ? [] : [row.ratio]);
      return {
        pair,
        minRatio: measuredRatios.length > 0 ? Math.min(...measuredRatios) : null,
        measured: matchingRows.length,
      };
    });
    console.log(`contrast-summary ${JSON.stringify(contrastSummary)}`);
    const contrastFailures = contrastEvidence.filter((row) => !row.exempt && row.ratio !== null && !passesContrastThreshold(row.ratio, row.threshold));
    console.log(`contrast-failures ${JSON.stringify(contrastFailures.map((row) => ({ route: row.route, element: row.name, foreground: row.foreground, background: row.background, ratio: row.ratio, threshold: row.threshold })))}`);
    expect(contrastShortfalls(contrastEvidence), 'contrast failures').toEqual([]);
    const focusFailures = focusEvidence.filter((row) => row.ratio === null || row.ratio < 3);
    console.log(`focus-contrast-failures ${JSON.stringify(focusFailures)}`);
    expect(focusFailures, 'focus ring contrast').toEqual([]);
    await test.info().attach('contrast-evidence-n21.json',{body:JSON.stringify({summary:contrastSummary,measurements:contrastEvidence},null,2),contentType:'application/json'});
    console.log(`zoom-measurements ${JSON.stringify(measured)}`);
    await test.info().attach('all-route-zoom-measurements.json', { body: JSON.stringify(measured, null, 2), contentType: 'application/json' });
  } finally {
    await signedOutContext.close();
    await context.close();
  }
  auditLedger.assertClean([`GET /api/v1/households/${householdId}/items/summary 500`]);
  signedOutLedger.assertClean(signedOutFailures);
});
