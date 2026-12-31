import { expect } from '@playwright/test';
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
