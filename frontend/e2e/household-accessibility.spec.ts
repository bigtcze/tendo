import { expect } from '@playwright/test';
import { designTokens } from '../src/designTokens';
import { cs } from '../src/i18n/cs';
import { en } from '../src/i18n/en';
import { expectNoAxeViolations } from './a11y';
import { addItem, chooseLocale, group, homeHeadings, ownedHouseholdTest, required, row, trackInFlightApiFetches, waitForSettledHome, waitForSettledHouseholdRequests } from './appPage';
import { auditContrast, contrastShortfalls } from './contrastAudit';
import { addDays, pragueDate, serverCompletions, serverItem } from './itemsApi';
import { measureMotion } from './motion';
import { measureTargets, pressedBelow, TARGET_SELECTOR } from './targetSize';
import { effectiveThemeColor } from './themeColor';

// n14: WCAG scans, target sizes, focus indicators, emulated 200/400 % zoom, 320 px reflow, Dark appearance, Czech
// and reduced motion across the household screens. This spec owns a runner-seeded household and owner
// (scripts/e2e_db_fixtures.py) and creates the one person and the item it checks, plus an overdue item that keeps
// Needs attention filled, so it reads no journey state.
// The screens it opens hold only what it created, and no other test uses this household.
const baseURL = required('E2E_BASE_URL');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const e2eClockNow = required('E2E_CLOCK_NOW');
const householdId = required('E2E_ACCESSIBILITY_HOUSEHOLD_ID');
const ownerLogin = required('E2E_ACCESSIBILITY_OWNER_LOGIN');
const householdName = `${ownerLogin} household`;
// Household today in Europe/Prague, derived from the server's deterministic test business clock.
const today = pragueDate(e2eClockNow);

const test = ownedHouseholdTest(baseURL, ownerLogin, existingAccountPassword);

test('n14. accessibility: WCAG scans, 200% zoom reflow and reduced motion across household screens', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const title = 'Accessibility check: water the balcony plants';
  // The People screens are checked on a person with no account, so its edit form offers Archive as journey i's
  // Anička did. The seed's own linked person is a member profile and never shows that control.
  const created = await page.request.post(`/api/v1/households/${householdId}/subjects`, {
    headers: { Origin: baseURL, 'Idempotency-Key': 'e2e-n14-anicka' },
    data: { name: 'Anička', type: 'person' },
  });
  expect(created.status()).toBe(201);
  const anicka = await created.json() as { id: string; name: string; type: string; linkedUserId: string | null };
  expect(anicka).toMatchObject({ name: 'Anička', type: 'person', linkedUserId: null });
  // Done moves the checked item to Coming up, so a second overdue item keeps Needs attention populated for the
  // Czech Home scan, as the journey's earlier items did. Its title never matches the All items search below.
  const overdue = await page.request.post(`/api/v1/households/${householdId}/items`, {
    headers: { Origin: baseURL, 'Idempotency-Key': 'e2e-n14-overdue' },
    data: { title: 'Accessibility check: oil the door hinges', subjectId: anicka.id, attentionOn: addDays(today, -5), recurrence: null },
  });
  expect(overdue.status()).toBe(201);
  expect(await overdue.json()).toMatchObject({ attention: 'needs_attention', done: false });
  const noMatch = 'zz no item matches this accessibility search';
  const expectNoOverflow = async (label: string) => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${label} horizontal overflow`).toBeLessThanOrEqual(0);
  };
  const setWidth = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => window.innerWidth)).toBe(width);
  };
  const zoomMeasurements: Array<{ route: string; percent: number; cssWidth: number; dpr: number; bodyFontPx: number; bodyFontDevicePx: number; overflow: number }> = [];
  // Emulate Chrome page zoom on the live page, so the measured state is the one the test opened
  // (form, edit, filters). 1280 device px at 200% gives a 640 CSS px layout viewport and DPR 2;
  // at 400% 320 CSS px and DPR 4. A 16px body font therefore occupies 32/64 device px.
  // `check` runs while zoomed and must assert the state's own controls.
  const atPageZoom = async (route: string, check: (percent: 200 | 400) => Promise<void>) => {
    const zoomCDP = await page.context().newCDPSession(page);
    try {
      for (const percent of [200, 400] as const) {
        const width = 1280 / (percent / 100);
        await zoomCDP.send('Emulation.setDeviceMetricsOverride', { width, height: 400, deviceScaleFactor: percent / 100, mobile: false });
        const measured = await page.evaluate(() => ({ width: window.innerWidth, dpr: window.devicePixelRatio, fontSize: parseFloat(getComputedStyle(document.body).fontSize), overflow: document.documentElement.scrollWidth - window.innerWidth }));
        expect(measured.width, `${route} ${percent}% layout width`).toBe(width);
        expect(measured.dpr, `${route} ${percent}% DPR`).toBe(percent / 100);
        expect(measured.fontSize * measured.dpr).toBeGreaterThanOrEqual(32);
        expect(measured.overflow, `${route} ${percent}% overflow`).toBeLessThanOrEqual(0);
        zoomMeasurements.push({ route, percent, cssWidth: measured.width, dpr: measured.dpr, bodyFontPx: measured.fontSize, bodyFontDevicePx: measured.fontSize * measured.dpr, overflow: measured.overflow });
        await check(percent);
        await expectNoOverflow(`${route} ${percent}% after checking its controls`);
      }
    } finally {
      // Drop this session's override, then make Playwright re-send its own viewport emulation
      // (setViewportSize to an unchanged size is a no-op, so change it first).
      await zoomCDP.send('Emulation.clearDeviceMetricsOverride');
      await zoomCDP.detach();
      await page.setViewportSize({ width: 1281, height: 800 });
      await page.setViewportSize({ width: 1280, height: 800 });
      expect(await page.evaluate(() => [window.innerWidth, window.devicePixelRatio]), `${route} zoom restored`).toEqual([1280, 1]);
    }
  };
  // A real 320 CSS px viewport (not emulated zoom): overflow and axe on the current state.
  const at320 = async (label: string, check: () => Promise<void>) => {
    await setWidth(320, 640);
    try {
      await expectNoOverflow(`320px ${label}`);
      await check();
      await expectNoAxeViolations(page, `${label}-320`);
    } finally {
      await setWidth(1280, 800);
    }
  };
  const snapshot = async (label: string) => {
    const value = await page.locator('body').ariaSnapshot();
    await test.info().attach(`aria-${label}.txt`, { body: value, contentType: 'text/plain' });
    return value;
  };
  // Targets are compared with a 1/64 px tolerance: Chrome lays out in 1/64 px units, so a 24 px
  // min-height can measure 23.99998 px at some vertical offsets.
  const checkTargets = async (label: string) => {
    // The shared WCAG 2.5.8 predicate (targetSize.ts): a control is pressed in its label, its stretched row or itself.
    // Controls revealed only while focused (.sr-only skip links) are excluded until they take focus.
    const small = (await page.locator(TARGET_SELECTOR).evaluateAll(measureTargets))
      .filter((target) => (!target.srOnly || target.focused) && target.box.width > 0 && target.box.height > 0 && pressedBelow(target, 24))
      .map((target) => ({ tag: target.tag, name: target.ariaLabel || target.text || target.type, width: Math.round(target.pressed.width), height: Math.round(target.pressed.height) }));
    await test.info().attach(`targets-${label}.json`, { body: JSON.stringify(small, null, 2), contentType: 'application/json' });
    expect(small, `${label} interactive targets >=24 CSS px`).toEqual([]);
  };
  let itemId = '';
  try {
    await setWidth(1280, 800);
    await page.goto('/');
    await waitForSettledHome(page, householdName);
    await addItem(page, { title, subject: 'Anička', attentionOn: addDays(today, -2), repeat: { value: '2', unit: 'week', fluid: true } });
    itemId = (await serverItem(page.request, householdId, title)).id;
    await expect(group(page, en['items.group.needs']).getByRole('listitem').filter({ hasText: title })).toBeVisible();
    const homeSnapshot = await snapshot('home-populated-en');
    expect(homeSnapshot).toContain('navigation');
    expect(homeSnapshot).toContain('main');
    await checkTargets('home-populated-en');
    await expectNoAxeViolations(page, 'home-populated-en');
    await atPageZoom('home populated', async (percent) => {
      await expect(page.getByRole('button', { name: en['items.add'], exact: true }), `Add item at ${percent}%`).toBeVisible();
      const homeRow = group(page, en['items.group.needs']).getByRole('listitem').filter({ hasText: title });
      await homeRow.getByRole('button', { name: en['items.done'] }).scrollIntoViewIfNeeded();
      await expect(homeRow.getByRole('button', { name: en['items.done'] }), `Done at ${percent}%`).toBeInViewport();
    });
    await at320('home-populated', async () => {
      await expect(page.getByRole('button', { name: en['items.add'], exact: true })).toBeVisible();
    });
    // Keyboard: the skip link moves focus into main content before the household navigation, and sampled stops show visible focus indicators.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await expect(group(page, en['items.group.needs']).getByRole('listitem').filter({ hasText: title })).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: en['app.skipToContent'] })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main')).toBeFocused();
    const stops: string[] = [];
    for (let index = 0; index < 12; index += 1) {
      await page.keyboard.press('Tab');
      // A focus indicator is real only if focusing changes the outline or shadow; a permanent shadow does not count.
      const stop = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement | null;
        if (!element || element === document.body) return null;
        // Zero-width or fully transparent outlines are not visible indicators.
        const ring = (style: CSSStyleDeclaration) => `${style.outlineStyle === 'none' || parseFloat(style.outlineWidth) <= 0 || /rgba\([^)]*,\s*0\)|transparent/.test(style.outlineColor) ? '' : `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`}|${style.boxShadow}`;
        const focused = ring(getComputedStyle(element));
        return { name: element.getAttribute('aria-label') ?? element.textContent?.trim().slice(0, 40) ?? element.tagName, focused, inMain: !!element.closest('main') };
      });
      if (!stop) break;
      const unfocused = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement;
        element.blur();
        const style = getComputedStyle(element);
        const value = `${style.outlineStyle === 'none' || parseFloat(style.outlineWidth) <= 0 || /rgba\([^)]*,\s*0\)|transparent/.test(style.outlineColor) ? '' : `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`}|${style.boxShadow}`;
        element.focus({ preventScroll: true });
        return value;
      });
      const visible = stop.focused !== unfocused && stop.focused !== '|none';
      expect(visible, `focus indicator on ${stop.name}`).toBe(true);
      stops.push(stop.inMain ? `main:${stop.name}` : stop.name);
    }
    expect(stops.length, 'sampled tab stops').toBeGreaterThanOrEqual(6);
    expect(stops[0], 'first tab stop after skipping lands in main content').toMatch(/^main:/);

    await page.getByRole('button', { name: en['items.add'], exact: true }).click();
    const addForm = page.getByRole('form', { name: en['items.add.formLabel'] });
    await addForm.getByRole('switch', { name: en['items.repeat'], exact: true }).check();
    await addForm.getByRole('button', { name: en['items.historical.show'] }).click();
    await expect(addForm.getByLabel(en['items.historical.label'])).toBeVisible();
    const addSnapshot = await snapshot('add-item-repeat-and-previous-completion');
    expect(addSnapshot).toContain(en['items.repeat']);
    expect(addSnapshot).toContain(en['items.repeat.afterCompletion']);
    await checkTargets('add-item-repeat-and-previous-completion');
    await expectNoAxeViolations(page, 'add-item-repeat-and-previous-completion');
    const addFormControls = async (where: string) => {
      await expect(addForm, `add form open ${where}`).toBeVisible();
      await expect(addForm.getByLabel(en['items.historical.label']), `previous completion ${where}`).toBeVisible();
      for (const name of [en['items.add.submit'], en['items.cancel']]) {
        const control = addForm.getByRole('button', { name, exact: true });
        await control.scrollIntoViewIfNeeded();
        await expect(control, `${name} in add form ${where}`).toBeInViewport();
      }
    };
    await atPageZoom('add form', (percent) => addFormControls(`at ${percent}%`));
    await at320('add-item-form', () => addFormControls('at 320px'));
    await addForm.getByRole('button', { name: en['items.cancel'], exact: true }).click();
    await expect(addForm).toHaveCount(0);

    await row(page, title).getByRole('button', { name: en['items.done'] }).click();
    await expect.poll(async () => (await serverCompletions(page.request, householdId, itemId)).length).toBe(1);
    await page.getByRole('link', { name: en['itemDetail.open'].replace('{title}', title) }).click();
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expect(page.locator('ol').getByRole('listitem')).toHaveCount(1);
    const detailSnapshot = await snapshot('item-detail-with-history');
    expect(detailSnapshot).toContain('heading');
    await checkTargets('item-detail-with-history');
    await expectNoAxeViolations(page, 'item-detail-with-history');
    const detailControls = async (where: string) => {
      await expect(page.getByRole('heading', { level: 1, name: title }), `detail heading ${where}`).toBeVisible();
      const edit = page.getByRole('button', { name: en['itemDetail.edit.button'], exact: true });
      await edit.scrollIntoViewIfNeeded();
      await expect(edit, `Edit ${where}`).toBeInViewport();
    };
    await atPageZoom('item detail', (percent) => detailControls(`at ${percent}%`));
    await at320('item-detail', () => detailControls('at 320px'));
    await page.getByRole('button', { name: en['itemDetail.edit.button'], exact: true }).click();
    const editForm = page.getByRole('form', { name: en['itemDetail.edit.formLabel'] });
    await expect(editForm.getByLabel(en['items.title'])).toHaveValue(title);
    const editSnapshot = await snapshot('item-edit-form');
    expect(editSnapshot).toContain(en['items.title']);
    await checkTargets('item-edit-form');
    await expectNoAxeViolations(page, 'item-edit-form');
    const editControls = async (where: string) => {
      await expect(editForm.getByLabel(en['items.title']), `edit title ${where}`).toHaveValue(title);
      for (const name of [en['itemDetail.save'], en['items.cancel']]) {
        const control = editForm.getByRole('button', { name, exact: true });
        await control.scrollIntoViewIfNeeded();
        await expect(control, `${name} in edit form ${where}`).toBeInViewport();
      }
    };
    await atPageZoom('item edit', (percent) => editControls(`at ${percent}%`));
    await at320('item-edit-form', () => editControls('at 320px'));
    await editForm.getByRole('button', { name: en['items.cancel'], exact: true }).scrollIntoViewIfNeeded();
    await editForm.getByRole('button', { name: en['items.cancel'], exact: true }).click();
    await expect(editForm).toHaveCount(0);

    await page.getByRole('link', { name: en['home.allItems'], exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: en['allItems.title'] })).toBeVisible();
    await page.getByRole('searchbox').fill('balcony plants');
    await page.getByRole('button', { name: en['allItems.searchButton'], exact: true }).click();
    const filterDisclosure = page.locator('[data-all-items-filter-disclosure]');
    if (await filterDisclosure.isVisible() && await filterDisclosure.getAttribute('aria-expanded') !== 'true') await filterDisclosure.click();
    await page.getByRole('combobox', { name: new RegExp(`^${en['allItems.repeat']}\\b`) }).selectOption('true');
    await expect(page.getByRole('main').getByRole('listitem').filter({ hasText: title })).toBeVisible();
    const allItemsSnapshot = await snapshot('all-items-search-and-filters');
    expect(allItemsSnapshot).toContain('searchbox');
    expect(allItemsSnapshot).toContain(en['allItems.repeat']);
    await checkTargets('all-items-search-and-filters');
    await expectNoAxeViolations(page, 'all-items-search-and-filters');
    const allItemsControls = async (where: string) => {
      if (await filterDisclosure.isVisible() && await filterDisclosure.getAttribute('aria-expanded') !== 'true') await filterDisclosure.click();
      await expect(page.getByRole('searchbox'), `search kept ${where}`).toHaveValue('balcony plants');
      await expect(page.getByRole('combobox', { name: new RegExp(`^${en['allItems.repeat']}\\b`) }), `repeat filter kept ${where}`).toHaveValue('true');
      for (const control of [page.getByRole('button', { name: en['allItems.searchButton'], exact: true }), page.getByRole('main').getByRole('link', { name: title, exact: true })]) {
        await control.scrollIntoViewIfNeeded();
        await expect(control, `All items control ${where}`).toBeInViewport();
      }
    };
    await atPageZoom('All items', (percent) => allItemsControls(`at ${percent}%`));
    await at320('all-items-search-and-filters', () => allItemsControls('at 320px'));
    await page.getByRole('searchbox').fill(noMatch);
    await page.getByRole('button', { name: en['allItems.searchButton'], exact: true }).click();
    await expect(page.getByRole('main').getByRole('heading', { name: en['allItems.noMatch'] })).toBeVisible();
    await expect(page.getByRole('main').getByRole('status').filter({ hasText: en['allItems.noMatch'] })).toHaveAttribute('aria-atomic', 'true');
    await expectNoAxeViolations(page, 'all-items-no-match');

    await page.getByRole('link', { name: en['home.people'], exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: en['subjects.title'] })).toBeVisible();
    await page.getByRole('button', { name: en['subjects.edit.label'].replace('{name}', 'Anička') }).click();
    await expect(page.getByRole('form', { name: en['subjects.edit.label'].replace('{name}', 'Anička') })).toBeVisible();
    const peopleSnapshot = await snapshot('people-edit-form');
    expect(peopleSnapshot).toContain(en['subjects.name']);
    await checkTargets('people-edit-form');
    await expectNoAxeViolations(page, 'people-edit-form');
    const peopleForm = page.getByRole('form', { name: en['subjects.edit.label'].replace('{name}', 'Anička') });
    const peopleControls = async (where: string) => {
      await expect(peopleForm.getByLabel(en['subjects.name']), `name field ${where}`).toBeVisible();
      for (const name of [en['subjects.save'], en['subjects.cancel'], en['subjects.archive']]) {
        const control = peopleForm.getByRole('button', { name, exact: true });
        await control.scrollIntoViewIfNeeded();
        await expect(control, `${name} in People edit ${where}`).toBeInViewport();
      }
    };
    await atPageZoom('People and things edit', (percent) => peopleControls(`at ${percent}%`));
    await at320('people-edit-form', () => peopleControls('at 320px'));
    await page.getByRole('form', { name: en['subjects.edit.label'].replace('{name}', 'Anička') }).getByRole('button', { name: en['subjects.cancel'], exact: true }).click();

    await page.getByRole('link', { name: en['home.account'], exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: en['account.title'] })).toBeVisible();
    await waitForSettledHouseholdRequests(page);
    const accountSnapshot = await snapshot('account');
    expect(accountSnapshot).toContain(en['account.title']);
    await checkTargets('account');
    await expectNoAxeViolations(page, 'account');
    const accountControls = async (where: string) => {
      await expect(page.getByRole('heading', { level: 1, name: en['account.title'] }), `Account heading ${where}`).toBeVisible();
      const czech = page.getByRole('main').getByRole('button', { name: 'Čeština', exact: true });
      await czech.scrollIntoViewIfNeeded();
      await expect(czech, `language switch ${where}`).toBeInViewport();
    };
    await atPageZoom('Account', (percent) => accountControls(`at ${percent}%`));
    await at320('account', () => accountControls('at 320px'));
    // Appearance through the real control: Dark persists across reload, passes axe, and its text meets AA in dark.
    const appearanceGroup = page.getByRole('group', { name: en['account.appearance.title'], exact: true });
    await appearanceGroup.getByRole('button', { name: en['account.appearance.dark'], exact: true }).click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('tendo.theme'))).toBe('dark');
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: en['account.title'] })).toBeVisible();
    await expect(appearanceGroup.getByRole('button', { name: en['account.appearance.dark'], exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    // The browser chrome tint follows the saved choice, not only the device (the context emulates light).
    await expect.poll(() => effectiveThemeColor(page), 'saved Dark tints the browser chrome dark').toBe(designTokens.dark.paper);
    await expectNoAxeViolations(page, 'account-dark');
    const darkAccountRows = await auditContrast(page, 'account-dark');
    expect(contrastShortfalls(darkAccountRows), 'account dark contrast failures').toEqual([]);
    await appearanceGroup.getByRole('button', { name: en['account.appearance.light'], exact: true }).click();
    await expect.poll(() => effectiveThemeColor(page), 'choosing Light retints the chrome without a reload').toBe(designTokens.light.paper);
    await appearanceGroup.getByRole('button', { name: en['account.appearance.system'], exact: true }).click();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme');
    // System hands the tint back to the device: it follows a live device flip both ways, with no reload.
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(() => effectiveThemeColor(page), 'restored System follows a dark device').toBe(designTokens.dark.paper);
    await page.emulateMedia({ colorScheme: 'light' });
    await expect.poll(() => effectiveThemeColor(page), 'restored System follows the device back to light').toBe(designTokens.light.paper);
    await page.getByRole('main').getByRole('button', { name: 'Čeština', exact: true }).click();
    try {
      await page.getByRole('link', { name: cs['nav.home'], exact: true }).click();
      await expect(group(page, cs['items.group.needs'])).toBeVisible();
      await expectNoAxeViolations(page, 'home-populated-cs');
      await page.getByRole('link', { name: cs['home.allItems'], exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: cs['allItems.title'] })).toBeVisible();
      await expect(page.getByRole('main').getByRole('listitem').first()).toBeVisible();
      await expectNoAxeViolations(page, 'all-items-cs');
      await at320('all-items-cs', async () => {
        await expect(page.getByRole('button', { name: cs['allItems.searchButton'], exact: true })).toBeVisible();
      });
    } finally {
      await setWidth(1280, 800);
      await chooseLocale(page, 'en');
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    }

    // Confirm the helper detects the known 400ms Home settle animation without reduced motion.
    const normal = await browser.newContext({ baseURL, locale: 'en-US', reducedMotion: 'no-preference', storageState: await page.context().storageState() });
    try {
      const normalPage = await normal.newPage();
      await normalPage.goto('/');
      await expect(normalPage.getByRole('heading', { level: 1, name: homeHeadings })).toBeVisible();
      const normalMeasurement = await measureMotion(normalPage);
      expect(normalMeasurement.elements).toBeGreaterThan(0);
      expect(normalMeasurement.longestMs, 'normal-motion Home detects .settle animation').toBeGreaterThanOrEqual(300);
    } finally {
      await normal.close();
    }

    const reduced = await browser.newContext({ baseURL, locale: 'en-US', reducedMotion: 'reduce', storageState: await page.context().storageState() });
    const reducedMeasurements: Array<{ route: string; measurement: Awaited<ReturnType<typeof measureMotion>> }> = [];
    try {
      const reducedPage = await reduced.newPage();
      await trackInFlightApiFetches(reducedPage);
      const measureState = async (route: string) => {
        const measurement = await measureMotion(reducedPage);
        expect(measurement.elements, `${route} has measured document elements`).toBeGreaterThan(0);
        expect(measurement.longestMs, `${route} longest motion (ms): ${JSON.stringify(measurement.offender)}`).toBeLessThanOrEqual(1);
        expect(measurement.rootScrollBehavior, `${route} root scroll behavior`).not.toBe('smooth');
        for (const [index, animation] of measurement.animationTimings.entries()) {
          expect(Number.isFinite(animation.iterations), `${route} animation ${index} has finite iterations`).toBe(true);
          expect(animation.durationMs + animation.delayMs + animation.endDelayMs, `${route} animation ${index} duration+delay`).toBeLessThanOrEqual(1);
        }
        reducedMeasurements.push({ route, measurement });
      };
      const openHome = async () => {
        await reducedPage.goto('/');
        await waitForSettledHome(reducedPage, householdName);
      };
      await openHome();
      await measureState('Home');
      await reducedPage.getByRole('button', { name: en['items.add'], exact: true }).click();
      const reducedAddForm = reducedPage.getByRole('form', { name: en['items.add.formLabel'] });
      await reducedAddForm.getByRole('switch', { name: en['items.repeat'], exact: true }).check();
      await expect(reducedAddForm).toBeVisible();
      await measureState('Home with Add item form and Repeat on');
      await reducedAddForm.getByRole('button', { name: en['items.cancel'], exact: true }).click();

      await openHome();
      await reducedPage.getByRole('link', { name: en['itemDetail.open'].replace('{title}', title) }).click();
      await expect(reducedPage.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await waitForSettledHouseholdRequests(reducedPage);
      await measureState('Item detail');
      await reducedPage.getByRole('button', { name: en['itemDetail.edit.button'], exact: true }).click();
      const reducedEditForm = reducedPage.getByRole('form', { name: en['itemDetail.edit.formLabel'] });
      await expect(reducedEditForm.getByLabel(en['items.title'])).toHaveValue(title);
      await measureState('Item edit form');
      await reducedEditForm.getByRole('button', { name: en['items.cancel'], exact: true }).click();

      await openHome();
      await reducedPage.getByRole('link', { name: en['home.allItems'], exact: true }).click();
      await expect(reducedPage.getByRole('heading', { level: 1, name: en['allItems.title'] })).toBeVisible();
      await waitForSettledHouseholdRequests(reducedPage);
      await measureState('All items');
      await reducedPage.getByRole('link', { name: en['home.people'], exact: true }).click();
      await expect(reducedPage.getByRole('heading', { level: 1, name: en['subjects.title'] })).toBeVisible();
      await waitForSettledHouseholdRequests(reducedPage);
      await measureState('People and things');
      await reducedPage.getByRole('button', { name: en['subjects.edit.label'].replace('{name}', 'Anička') }).click();
      const reducedPeopleForm = reducedPage.getByRole('form', { name: en['subjects.edit.label'].replace('{name}', 'Anička') });
      await expect(reducedPeopleForm).toBeVisible();
      await measureState('People and things edit form');
      await reducedPeopleForm.getByRole('button', { name: en['subjects.cancel'], exact: true }).click();

      await openHome();
      await reducedPage.getByRole('link', { name: en['home.members'], exact: true }).click();
      await expect(reducedPage.getByRole('heading', { level: 1, name: en['members.title'] })).toBeVisible();
      await waitForSettledHouseholdRequests(reducedPage);
      await measureState('Members');
      await openHome();
      await reducedPage.getByRole('link', { name: en['home.account'], exact: true }).click();
      await expect(reducedPage.getByRole('heading', { level: 1, name: en['account.title'] })).toBeVisible();
      await waitForSettledHouseholdRequests(reducedPage);
      await measureState('Account');
    } finally {
      console.log(`reduced-motion-n14 ${JSON.stringify(reducedMeasurements)}`);
      await test.info().attach('reduced-motion-n14.json', { body: JSON.stringify(reducedMeasurements, null, 2), contentType: 'application/json' });
      await reduced.close();
    }
  } finally {
    console.log(`zoom-measurements-n14 ${JSON.stringify(zoomMeasurements)}`);
    await test.info().attach('zoom-measurements-n14.json', { body: JSON.stringify(zoomMeasurements, null, 2), contentType: 'application/json' });
  }
});
