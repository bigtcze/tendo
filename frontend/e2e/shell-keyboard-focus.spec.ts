import { expect, type Page } from '@playwright/test';
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { ownedHouseholdTest, required, waitForSettledHome } from './appPage';
import { linkedPersonId } from './itemsApi';

const baseURL = required('E2E_BASE_URL');
const householdId = required('E2E_FOCUS_HOUSEHOLD_ID');
const ownerLogin = required('E2E_FOCUS_OWNER_LOGIN');
const existingAccountPassword = required('E2E_EXISTING_PASSWORD');
const householdName = `${ownerLogin} household`;
const test = ownedHouseholdTest(baseURL, ownerLogin, existingAccountPassword);

// n15b: phone/tablet focus must clear the fixed bottom bar; short viewports keep DOM order;
// desktop keeps its rail beside main. The runner seeds this spec's own household.
test('n15b. app shell: bottom bar never covers keyboard focus, short viewports keep DOM order, desktop rail sits beside main', async ({ page }) => {
  test.setTimeout(120_000);
  // The focus sweep needs Home to run below the fold at 390x640, so file its own rows rather than
  // relying on another test's state. This household is isolated and no later test consumes these items.
  const subjectId = await linkedPersonId(page.request, householdId, ownerLogin);
  for (let index = 0; index < 6; index += 1) {
    const response = await page.request.post(`/api/v1/households/${householdId}/items`, {
      headers: { Origin: baseURL, 'Idempotency-Key': `e2e-n15b-row-${index}` },
      data: { title: `Focus sweep row ${index}`, subjectId, recurrence: null },
    });
    expect(response.status()).toBe(201);
  }
  const householdNav = page.getByRole('navigation', { name: en['nav.label'] });
  const navSelector = `nav[aria-label="${en['nav.label']}"]`;
  for (const [width, height] of [[390, 640], [768, 640]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await waitForSettledHome(page, householdName);
    expect(await householdNav.evaluate((nav) => getComputedStyle(nav).position), `bottom bar fixed at ${width}x${height}`).toBe('fixed');
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0); });
    const covered: string[] = [];
    let mainStops = 0;
    let navReached = false;
    for (let index = 0; index < 200 && !navReached; index += 1) {
      await page.keyboard.press('Tab');
      const stop = await page.evaluate((navSelector) => {
        const element = document.activeElement as HTMLElement | null;
        if (!element || element === document.body || !element.closest('main, nav')) return null;
        const box = element.getBoundingClientRect();
        const bar = document.querySelector(navSelector)!.getBoundingClientRect();
        // The contract is specifically that the fixed bottom bar never covers focused content.
        const covered = box.bottom > bar.top && box.top < bar.bottom && box.right > bar.left && box.left < bar.right;
        return { name: (element.getAttribute('aria-label') ?? element.textContent ?? element.tagName).trim().slice(0, 40), main: !!element.closest('main'), nav: !!element.closest('nav'), covered };
      }, navSelector);
      if (!stop) continue;
      if (stop.main) mainStops += 1;
      if (stop.covered && stop.main) covered.push(stop.name);
      // The Home status filter is a nav inside main; only the household navigation ends the sweep.
      if (stop.nav && !stop.main && mainStops > 0) navReached = true;
    }
    expect(mainStops, `keyboard sweep at ${width}x${height} reached main controls below the fold`).toBeGreaterThan(8);
    expect(covered, `focused controls covered by the bottom bar at ${width}x${height}`).toEqual([]);
  }
  // Language lives on Account for signed-in users; its group must stay above the fixed bar at the end of the page.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/account');
  await expect(page.getByRole('heading', { level: 1, name: en['account.title'] })).toBeVisible();
  const languageGroup = page.getByRole('main').getByRole('group', { name: en['language.label'] });
  await languageGroup.scrollIntoViewIfNeeded();
  const languageClear = await languageGroup.evaluate((element, label) => {
    const bar = document.querySelector(`nav[aria-label="${label}"]`)!.getBoundingClientRect();
    const language = element.getBoundingClientRect();
    return language.bottom <= bar.top;
  }, en['nav.label']);
  expect(languageClear, 'the Account language switch sits fully above the fixed bar').toBe(true);
  await page.setViewportSize({ width: 640, height: 360 });
  await page.goto('/');
  await waitForSettledHome(page, householdName);
  const shortLayout = await page.evaluate((navSelector) => {
    const top = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().top + window.scrollY;
    return { position: getComputedStyle(document.querySelector(navSelector)!).position, header: top('body header'), nav: top(navSelector), main: top('main') };
  }, navSelector);
  // On short viewports the bar is in flow (not fixed), and stays `relative` so its More sheet opens above it, on screen.
  expect(shortLayout.position, 'short viewport bar is in flow and positions its More sheet').toBe('relative');
  expect(shortLayout.header < shortLayout.main && shortLayout.main < shortLayout.nav, `short viewport visual order follows DOM order ${JSON.stringify(shortLayout)}`).toBe(true);
  await page.setViewportSize({ width: 1024, height: 800 });
  const rail = await page.evaluate((navSelector) => {
    const element = document.querySelector(navSelector)!;
    const nav = element.getBoundingClientRect();
    const main = document.querySelector('main')!.getBoundingClientRect();
    return { position: getComputedStyle(element).position, navRight: nav.right, mainLeft: main.left, mainWidth: main.width };
  }, navSelector);
  expect(rail.position, 'desktop rail is not a fixed overlay').not.toBe('fixed');
  expect(rail.navRight <= rail.mainLeft && rail.mainWidth >= 700, `desktop rail sits beside a wide main ${JSON.stringify(rail)}`).toBe(true);
  // Content-first keyboard path (#395): from page start, real Tab presses reach the first Home result before any
  // household-navigation link, at phone and desktop widths. Before #395 the path crossed all five navigation links.
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    await waitForSettledHome(page, householdName);
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0); });
    await page.mouse.click(1, 1);
    const path: string[] = [];
    let reached = false;
    for (let index = 0; index < 40 && !reached; index += 1) {
      await page.keyboard.press('Tab');
      const stop = await page.evaluate((navSelector) => {
        const element = document.activeElement as HTMLElement | null;
        if (!element || element === document.body) return { name: 'body', nav: false, result: false };
        return { name: (element.getAttribute('aria-label') ?? element.textContent ?? element.tagName).trim().slice(0, 30), nav: !!element.closest(navSelector), result: !!element.closest('main li[data-item-id]') && element.tagName === 'A' };
      }, navSelector);
      path.push(stop.nav ? `nav:${stop.name}` : stop.name);
      reached = stop.result;
    }
    expect(reached, `first Home result reachable by Tab at ${width}: ${JSON.stringify(path)}`).toBe(true);
    expect(path.filter((name) => name.startsWith('nav:')), `no household-nav stop before the first result at ${width}`).toEqual([]);
    expect(path.length, `tab stops to first Home result at ${width}: ${JSON.stringify(path)}`).toBeLessThanOrEqual(8);
  }
  for (const [width, compact] of [[390, true], [1024, false]] as const) {
    await page.setViewportSize({ width, height: 800 });
    const allItemsLink = householdNav.getByRole('link', { name: en['home.allItems'], exact: true });
    await expect(allItemsLink.getByText(en['nav.compact.allItems'], { exact: true }), `compact label shown=${compact} at ${width}`).toBeVisible({ visible: compact });
    await expect(allItemsLink.getByText(en['nav.allItems'], { exact: true }), `full label shown=${!compact} at ${width}`).toBeVisible({ visible: !compact });
  }
});

// #947: the phone More sheet slides up from behind the bottom bar. Each transition is paused and seeked through the Web
// Animations API, so every sample is taken at a known time and nothing depends on a wall clock.
const moreButtonSelector = `nav[aria-label="${en['nav.label']}"] button[data-nav-more]`;
const householdNavSelector = `nav[aria-label="${en['nav.label']}"]`;

/** Clicks More, then in the same task pauses the sheet's own transitions at time zero. */
async function clickMoreAndPause(page: Page): Promise<number[]> {
  return page.evaluate(async (selector) => {
    document.querySelector<HTMLButtonElement>(selector)!.click();
    // React commits a discrete click in a microtask; one await lets that commit land before the animations are read.
    await Promise.resolve();
    const panel = document.getElementById(document.querySelector(selector)!.getAttribute('aria-controls')!)!;
    const animations = document.getAnimations().filter((animation) => (animation.effect as KeyframeEffect | null)?.target === panel);
    for (const animation of animations) {
      animation.pause();
      animation.currentTime = 0;
    }
    return animations.map((animation) => Number(animation.effect?.getComputedTiming().duration));
  }, moreButtonSelector);
}

/** Seeks the paused sheet transitions to `ms` and reports geometry, the More button's hit test and the closed state. */
async function seekSheet(page: Page, ms: number) {
  return page.evaluate(([selector, time]) => {
    const button = document.querySelector<HTMLButtonElement>(selector)!;
    const panel = document.getElementById(button.getAttribute('aria-controls')!)!;
    for (const animation of document.getAnimations()) {
      if ((animation.effect as KeyframeEffect | null)?.target === panel) animation.currentTime = time;
    }
    const nav = button.closest('nav')!;
    const bar = nav.getBoundingClientRect();
    const centre = button.getBoundingClientRect();
    const top = document.elementFromPoint(centre.left + centre.width / 2, centre.top + centre.height / 2);
    return {
      // Absolutely positioned children of the fixed bar are placed from its padding edge, inside the 1 px top border.
      barTop: bar.top,
      paddingTop: bar.top + nav.clientTop,
      panelTop: panel.getBoundingClientRect().top,
      // True when the More button is the topmost element at its centre: no part of the sheet paints over it.
      moreOnTop: top !== null && button.contains(top),
      scrollHeight: document.documentElement.scrollHeight,
      visibility: getComputedStyle(panel).visibility,
      inert: panel.inert,
    };
  }, [moreButtonSelector, ms] as const);
}

/** Lets every sheet transition run to its end state. */
async function finishSheet(page: Page) {
  await page.evaluate((selector) => {
    const panel = document.getElementById(document.querySelector(selector)!.getAttribute('aria-controls')!)!;
    for (const animation of document.getAnimations()) {
      if ((animation.effect as KeyframeEffect | null)?.target === panel) animation.finish();
    }
  }, moreButtonSelector);
}

test.describe('n947. phone More sheet motion', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('n947. the More sheet slides up from behind the bottom bar, reverses cleanly on rapid toggles, and never covers the bar', async ({ page }) => {
    await page.goto('/');
    await waitForSettledHome(page, householdName);
    const bar = page.locator(householdNavSelector);
    const barBefore = await bar.boundingBox();
    const scrollHeightBefore = await page.evaluate(() => document.documentElement.scrollHeight);

    // Opening: one 200 ms slide. The More button must stay topmost at its centre while the panel passes under it; an
    // unclipped panel fails at 25 ms. Samples run in time order, and the 200 ms end state comes last, because a finished
    // transition leaves getAnimations() and a later seek would read the open position.
    expect(await clickMoreAndPause(page), 'open transition duration (ms)').toEqual([200]);
    const opening: Awaited<ReturnType<typeof seekSheet>>[] = [];
    for (const ms of [0, 25, 50, 100, 150]) {
      const sample = await seekSheet(page, ms);
      expect(sample.moreOnTop, `More button topmost at ${ms} ms of the opening slide`).toBe(true);
      opening.push(sample);
    }
    opening.push(await seekSheet(page, 200));
    expect(opening[0].visibility, 'panel is visible as soon as it opens').toBe('visible');
    // At 0 the panel's top is 56 px (3.5rem) below the bar's padding edge. The shadow reaches about 56 px above the panel
    // in Chromium and WebKit, so the parked panel's shadow is still behind the bar.
    expect(opening[0].panelTop, 'panel starts behind the bar, shadow included').toBeGreaterThanOrEqual(opening[0].paddingTop + 56 - 0.5);
    for (let index = 1; index < opening.length; index += 1) {
      expect(opening[index].panelTop, `panel only moves up (sample ${index})`).toBeLessThanOrEqual(opening[index - 1].panelTop);
    }
    expect(opening[0].panelTop, 'panel moves a full slide').toBeGreaterThan(opening[opening.length - 1].panelTop);
    for (const sample of opening) {
      expect(sample.barTop, 'bar stays put').toBeCloseTo(barBefore!.y, 0);
      expect(sample.scrollHeight, 'page scroll height unchanged').toBe(scrollHeightBefore);
    }
    await finishSheet(page);
    expect(await page.locator(moreButtonSelector).getAttribute('aria-expanded')).toBe('true');
    expect((await seekSheet(page, 200)).inert, 'open sheet is interactive').toBe(false);

    // Closing: the same 200 ms slide back down. It stays visible until the end, then ends hidden and inert.
    expect(await clickMoreAndPause(page), 'close transition duration (ms)').toEqual([200, 200]);
    for (const ms of [25, 50, 100, 150]) {
      const sample = await seekSheet(page, ms);
      expect(sample.moreOnTop, `More button topmost at ${ms} ms of the closing slide`).toBe(true);
      expect(sample.visibility, `closing sheet still visible at ${ms} ms`).toBe('visible');
    }
    await finishSheet(page);
    const closed = await seekSheet(page, 200);
    expect(closed.visibility, 'closed sheet is hidden').toBe('hidden');
    expect(closed.inert, 'closed sheet is inert').toBe(true);

    // Rapid toggles: open, reverse halfway to closed, reverse halfway to open. A closing reversal animates slide and
    // visibility, an opening one only the slide, and the panel starts each reversal where it was, so nothing jumps.
    expect(await clickMoreAndPause(page), 'rapid open duration (ms)').toEqual([200]);
    const midOpen = await seekSheet(page, 100);
    expect(midOpen.moreOnTop, 'More button stays topmost during a reversal to closed').toBe(true);
    expect(await clickMoreAndPause(page), 'reversal to closed runs slide and visibility').toHaveLength(2);
    const reversedClosed = await seekSheet(page, 0);
    expect(reversedClosed.panelTop, 'reversal to closed does not jump').toBeCloseTo(midOpen.panelTop, 0);
    const midClosing = await seekSheet(page, 100);
    expect(midClosing.moreOnTop, 'More button stays topmost during a reversal to open').toBe(true);
    const reopen = await clickMoreAndPause(page);
    expect(reopen, 'reversal to open runs only the slide').toHaveLength(1);
    expect(reopen[0], 'reversal to open has a positive duration').toBeGreaterThan(0);
    const reversedOpen = await seekSheet(page, 0);
    expect(reversedOpen.panelTop, 'reversal to open does not jump').toBeCloseTo(midClosing.panelTop, 0);
    expect(reversedOpen.visibility, 'reversed open sheet is visible').toBe('visible');
    await finishSheet(page);
    expect(await page.locator(moreButtonSelector).getAttribute('aria-expanded')).toBe('true');
    expect((await seekSheet(page, 200)).visibility).toBe('visible');
    expect((await bar.boundingBox())!.y, 'bar still in place after rapid toggles').toBeCloseTo(barBefore!.y, 0);
  });

  test.describe('with reduced motion', () => {
    test.use({ reducedMotion: 'reduce' });

    test('n947. reduced motion skips the More sheet slide and settles open or closed at once', async ({ page }) => {
      await page.goto('/');
      await waitForSettledHome(page, householdName);
      // The global reduced-motion rule shrinks transition durations to 0.01 ms, so the slide is effectively instant.
      const durations = await clickMoreAndPause(page);
      expect(durations, 'reduced-motion open transition duration (ms)').toHaveLength(1);
      for (const duration of durations) expect(duration).toBeLessThanOrEqual(1);
      await finishSheet(page);
      expect((await seekSheet(page, 0)).visibility).toBe('visible');
      expect(await page.locator(moreButtonSelector).getAttribute('aria-expanded')).toBe('true');
      // Three rapid clicks with no motion between them (close, open, close): the settled state follows the last click.
      for (let click = 0; click < 3; click += 1) await clickMoreAndPause(page);
      await finishSheet(page);
      expect(await page.locator(moreButtonSelector).getAttribute('aria-expanded')).toBe('false');
      expect((await seekSheet(page, 0)).visibility).toBe('hidden');
    });
  });
});
