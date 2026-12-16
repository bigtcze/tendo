import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { I18nProvider } from '../../i18n';
import { HOUSEHOLD_ID, household, installFakeServer, json, session, type RecordedRequest } from '../../test/fakeServer';
import type { Completion, Item, Subject } from './itemsApi';
import { clearPendingCompletions } from './pendingCompletions';
import { itemRoutes } from '../../test/fakeItems';
import { LocaleProbe, type LocaleSetterRef } from '../../test/localeProbe';

const base = `/api/v1/households/${HOUSEHOLD_ID}`;
const itemId = '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b80';
const itemIdB = '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b81';
const path = `${base}/items/${itemId}`;
const pathB = `${base}/items/${itemIdB}`;
const historyPath = `${path}/completions`;
const subject: Subject = { id: 's-1', name: 'Anna', type: 'person', linkedUserId: null, archived: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
const ownerMember = { userId: 'u-1', login: 'anna', role: 'admin' as const };
const secondMember = { userId: 'u-2', login: 'petr', role: 'member' as const };
const members = json(200, { items: [ownerMember, secondMember], nextCursor: null });
const baseRoutes = { 'GET /api/v1/session': json(200, session()), [`GET ${base}`]: json(200, household) };
function item(overrides: Partial<Item> = {}): Item { return { id: itemId, subjectId: subject.id, responsibleUserId: null, title: 'Renew passport', notes: 'Bring old passport', attentionOn: '2026-10-10', recurrence: { intervalUnit: 'year', intervalValue: 2, mode: 'fixed' }, workflowState: 'open', attention: 'upcoming', archived: false, done: false, lastCompletedOn: '2025-10-10', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', ...overrides }; }
function completion(id: string, completedOn: string, overrides: Partial<Completion> = {}): Completion { return { id, itemId, completedOn, completedByUserId: 'secret-user', cycleAttentionOn: '2024-10-10', recurrence: null, nextAttentionOn: '2026-10-10', createdAt: `${completedOn}T00:00:00Z`, undoneAt: null, undoneByUserId: null, ...overrides }; }
function app() { return render(<I18nProvider><App /></I18nProvider>); }
function appWithLocale(setterRef: LocaleSetterRef) {
  return render(<I18nProvider><LocaleProbe setterRef={setterRef} /><App /></I18nProvider>);
}
function requestsOf(requests: RecordedRequest[], method: string, requestPath: string) { return requests.filter((request) => request.method === method && request.path === requestPath); }
/** Opens the live item's More actions menu and chooses the row with this name, as a reader does. */
async function chooseMore(name: string, trigger = 'More actions') {
  await userEvent.click(await screen.findByRole('button', { name: trigger }));
  await userEvent.click(within(screen.getByRole('group', { name: trigger })).getByRole('button', { name }));
}
function common(routes: Record<string, Response | ((request: RecordedRequest) => Response | Promise<Response>)>) { return { ...baseRoutes, ...itemRoutes(base, [item()]), [`GET ${base}/subjects/s-1`]: json(200, subject, { ETag: '"subject"' }), [`GET ${path}`]: json(200, item(), { ETag: '"1"' }), [`GET ${historyPath}`]: json(200, { items: [], nextCursor: null }), ...routes }; }
beforeEach(() => { vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US']); window.history.replaceState(null, '', '/'); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.removeItem('tendo.locale'); window.history.replaceState(null, '', '/'); });

describe('item details', () => {
  it('keeps shared navigation visible and marks All items as current on item detail', async () => {
    window.history.replaceState(null, '', `/items/${itemId}`);
    installFakeServer(common({ [`GET ${base}/members`]: members }));
    app();
    await screen.findByRole('heading', { name: 'Renew passport' });
    await waitFor(() => expect(document.title).toBe('Renew passport — Tendo'));
    const nav = screen.getByRole('navigation', { name: 'Household navigation' });
    expect(within(nav).getByRole('link', { name: 'All items' })).toHaveAttribute('aria-current', 'page');
  });

  it('titles a failed item load as an error screen and the loaded item once retry succeeds', async () => {
    let fail = true;
    window.history.replaceState(null, '', `/items/${itemId}`);
    installFakeServer(common({ [`GET ${path}`]: () => fail ? json(503) : json(200, item(), { ETag: '"1"' }) }));
    app();
    expect(await screen.findByRole('heading', { level: 1, name: 'Tendo can’t be reached right now.' })).toBeVisible();
    await waitFor(() => expect(document.title).toBe('Tendo can’t be reached right now. — Tendo'));
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('heading', { level: 1, name: 'Renew passport' });
    await waitFor(() => expect(document.title).toBe('Renew passport — Tendo'));
  });

  it('names the assigned member as a fact value and drops the row when unassigned', async () => {
    const assigned = item({ responsibleUserId: secondMember.userId });
    installFakeServer(common({ [`GET ${path}`]: json(200, assigned, { ETag: '"1"' }), [`GET ${base}/members`]: members }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await screen.findByText('petr');
    const responsible = document.querySelector<HTMLElement>('[data-item-fact="responsible"]')!;
    expect(responsible.querySelector('dt')).toHaveTextContent('Looked after by');
    expect(responsible.querySelector('dd')).toHaveTextContent('petr');
    cleanup(); window.history.replaceState(null, '', `/items/${itemId}`);
    installFakeServer(common({ [`GET ${base}/members`]: members })); app();
    await screen.findByRole('heading', { name: 'Renew passport' });
    expect(document.querySelector('[data-item-fact="responsible"]')).toBeNull();
  });

  it('names the viewer as "You" on their own item, not by their login', async () => {
    const viewer = { userId: session().userId, login: 'anna_viewer', role: 'admin' as const };
    const mine = item({ responsibleUserId: viewer.userId });
    installFakeServer(common({ [`GET ${path}`]: json(200, mine, { ETag: '"1"' }), [`GET ${base}/members`]: json(200, { items: [viewer, secondMember], nextCursor: null }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await screen.findByRole('heading', { name: 'Renew passport' });
    await waitFor(() => expect(document.querySelector('[data-item-fact="responsible"] dd')).toHaveTextContent(/^You$/));
    expect(document.querySelector('[data-item-facts]')).not.toHaveTextContent('anna_viewer');
  });

  it('loads history while the member list is still pending', async () => {
    let release!: (response: Response) => void;
    const pendingMembers = new Promise<Response>((resolve) => { release = resolve; });
    const fake = installFakeServer(common({ [`GET ${base}/members`]: () => pendingMembers, [`GET ${historyPath}`]: json(200, { items: [completion('history-ready', '2025-04-02')], nextCursor: null }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    expect(await screen.findByText('Done Apr 2, 2025')).toBeVisible();
    expect(requestsOf(fake.requests, 'GET', historyPath)).toHaveLength(1);
    await act(async () => release(members.clone()));
  });

  it('lets the Czech Back to all items link wrap on a narrow screen', async () => {
    localStorage.setItem('tendo.locale', 'cs');
    window.history.replaceState({ usr: { returnTo: '/items' }, key: 'czech', idx: 0 }, '', `/items/${itemId}`);
    installFakeServer(common({ [`GET ${base}/members`]: members }));
    app();
    await screen.findByRole('heading', { level: 1, name: 'Renew passport' });
    const main = screen.getByRole('main');
    const link = await within(main).findByRole('link', { name: 'Zpět na všechny položky' });
    expect(link).toHaveClass('whitespace-normal', 'max-w-full');
  });

  it('opens from a home title, starts with a fresh ETag and shows detail content', async () => {
    let etag = 1;
    const fake = installFakeServer(common({ [`GET ${path}`]: () => json(200, item(), { ETag: `"${etag++}"` }), [`PATCH ${path}`]: (req) => json(200, item({ workflowState: JSON.parse(req.body).workflowState }), { ETag: '"3"' }) }));
    app();
    await userEvent.click(await screen.findByRole('link', { name: 'Open item Renew passport' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Renew passport' })).toBeVisible();
    expect(screen.getByText('Anna')).toBeVisible();
    expect(screen.getByText('Bring old passport')).toBeVisible();
    expect(screen.getByText(/2 years/)).toBeVisible();
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Renew passport' })).toHaveFocus());
    await chooseMore('Start');
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1));
    const patch = requestsOf(fake.requests, 'PATCH', path)[0]!;
    expect(JSON.parse(patch.body)).toEqual({ workflowState: 'in_progress' });
    const itemGets = requestsOf(fake.requests, 'GET', path);
    expect(itemGets.length).toBeGreaterThanOrEqual(2);
    expect(patch.headers.get('If-Match')).toBe('"2"');
    expect(await screen.findByText('Item updated.')).toHaveFocus();
  });

  it.each([
    ['open', { workflowState: 'open' as const }, 'Done: Renew passport', ['Edit', 'Start', 'Waiting', 'Pause', 'Archive']],
    ['in progress', { workflowState: 'in_progress' as const }, 'Done: Renew passport', ['Edit', 'Waiting', 'Pause', 'Archive']],
    ['waiting', { workflowState: 'waiting' as const }, 'Done: Renew passport', ['Edit', 'Start', 'Pause', 'Archive']],
    ['paused', { workflowState: 'paused' as const }, 'Done: Renew passport', ['Edit', 'Resume', 'Archive']],
    ['finished', { done: true }, 'Archive', []],
    ['archived', { archived: true, done: true }, 'Restore', []],
  ])('offers exactly the valid actions for a %s item', async (_state, overrides, primary, menu) => {
    installFakeServer(common({ [`GET ${path}`]: json(200, item(overrides), { ETag: '"1"' }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await screen.findByRole('heading', { level: 1, name: 'Renew passport' });
    const main = within(screen.getByRole('main'));
    expect(main.getByRole('button', { name: primary })).toHaveAttribute('data-variant', 'primary');
    // A finished or archived item has no menu at all, so the trigger is absent rather than merely hidden.
    expect(main.queryAllByRole('button', { name: 'More actions' })).toHaveLength(menu.length ? 1 : 0);
    if (!menu.length) return;
    await userEvent.click(main.getByRole('button', { name: 'More actions' }));
    expect([...screen.getByRole('group', { name: 'More actions' }).querySelectorAll('button')].map((button) => button.textContent!.trim())).toEqual(menu);
  });

  it('closes the menu on Escape and returns focus to its trigger', async () => {
    installFakeServer(common({}));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    const trigger = await screen.findByRole('button', { name: 'More actions' });
    await userEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await userEvent.keyboard('{Escape}');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
    expect(document.getElementById(trigger.getAttribute('aria-controls')!)).toHaveAttribute('hidden');
  });

  it('keeps the menu open when a press on its own padding moves focus to an outside ancestor', async () => {
    installFakeServer(common({}));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    const trigger = await screen.findByRole('button', { name: 'More actions' });
    await userEvent.click(trigger);
    const panel = screen.getByRole('group', { name: 'More actions' });
    // A press on the panel's padding is inside the menu, but the panel has no focusable content, so the browser moves
    // focus to the nearest focusable ancestor (the page's main) instead of nowhere.
    const main = screen.getByRole('main');
    fireEvent.pointerDown(panel);
    act(() => { main.focus(); });
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(panel).not.toHaveAttribute('hidden');
  });

  it('returns focus to the trigger before a chosen row runs, so focus never falls to the document', async () => {
    let focusWhenPaused: Element | null = null;
    const fake = installFakeServer(common({ [`PATCH ${path}`]: () => { focusWhenPaused = document.activeElement; return json(200, item({ workflowState: 'paused' }), { ETag: '"2"' }); } }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Pause');
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1));
    expect(focusWhenPaused).toHaveTextContent('More actions');
  });

  it('reads the item facts as one flat labelled list in the agreed order, not a raised card', async () => {
    const fixture = item({ responsibleUserId: secondMember.userId, attention: 'needs_attention', attentionOn: '2026-10-10', lastCompletedOn: '2025-10-10' });
    const fake = installFakeServer(common({ [`GET ${path}`]: json(200, fixture, { ETag: '"1"' }), [`GET ${base}/members`]: members }));
    window.history.replaceState(null, '', `/items/${itemId}`);
    app();
    await screen.findByRole('heading', { name: fixture.title });
    await screen.findByText('petr');
    expect(requestsOf(fake.requests, 'GET', path)).toHaveLength(1);
    const main = within(screen.getByRole('main'));
    // The state is a header pill written out beside an icon; the facts below are a plain definition list.
    const state = main.getByText('Needs attention', { exact: true });
    expect(state).toHaveAttribute('data-item-state');
    expect(state.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    const facts = document.querySelector('[data-item-facts]')!;
    expect(facts.tagName).toBe('DL');
    expect(facts).not.toHaveClass('rounded-2xl', 'bg-raised');
    expect(facts).toHaveClass('border-t');
    // Every fact is a term and a bare value; the term alone carries the label, so values never repeat it.
    const fact = (name: string) => facts.querySelector<HTMLElement>(`[data-item-fact="${name}"]`)!;
    // The next attention date is the header's one line, so the facts list starts with the last completion.
    expect([...facts.querySelectorAll('dt')].map((term) => term.textContent))
      .toEqual(['Last done', 'Repeats', 'Looked after by', 'Notes']);
    const value = (name: string) => fact(name).querySelector('dd')!.textContent!.replaceAll('\u00a0', ' ');
    expect(document.querySelector('[data-item-fact="attention"]')).toHaveTextContent('Attention date: Oct 10, 2026');
    expect(value('lastDone')).toBe('Oct 10, 2025');
    // The interval line states the repeat exactly; the mode sentence below it explains what that means.
    expect(fact('repeat').querySelector('p')!.textContent).toBe('2 years');
    expect(value('repeat')).toContain('Keeps the planned dates.');
    expect(value('responsible')).toBe('petr');
    expect(value('notes')).toBe('Bring old passport');
    // Reading order follows the DOM order of the rows, not a hand-built string.
    expect([...facts.querySelectorAll('[data-item-fact]')].map((row) => row.getAttribute('data-item-fact')))
      .toEqual(['lastDone', 'repeat', 'responsible', 'notes']);
    expect(facts.textContent).not.toMatch(/attentionOn|workflow|ETag|fluid/i);
  });

  it('reads the archived state on an archived detail item, with the archived tone and icon', async () => {
    const archived = item({ archived: true, done: true, attention: 'needs_attention' });
    installFakeServer(common({ [`GET ${path}`]: json(200, archived, { ETag: '"1"' }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    const pill = await screen.findByText('Archived', { exact: true });
    expect(pill).toHaveAttribute('data-item-state');
    expect(pill).toHaveAttribute('data-item-state-kind', 'archived');
    // Icon, tone and words all come from the same state value: the archived pair, not the done pair.
    expect(pill).toHaveClass('bg-sand', 'text-muted');
    expect(pill.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(pill).not.toHaveTextContent('Done');
    // The sentence explains what stays true; the pill already says the item is archived, so it says it once.
    expect(await screen.findByText('This item stays here, and its history is still available.')).toBeVisible();
    expect(screen.getAllByText(/archived/i)).toHaveLength(1);
  });

  it('renders no facts surface for an item that has no dates, repeat, responsible member or notes', async () => {
    const bare = item({ attentionOn: null, lastCompletedOn: null, recurrence: null, notes: null });
    installFakeServer(common({ [`GET ${path}`]: json(200, bare, { ETag: '"1"' }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await screen.findByRole('heading', { level: 1, name: 'Renew passport' });
    expect(document.querySelector('[data-item-facts]')).toBeNull();
    // The action band is still the one obvious next step.
    expect(within(screen.getByRole('main')).getByRole('button', { name: 'Done: Renew passport' })).toBeVisible();
  });

  it('keeps one Done primary beside one More actions trigger, with the other actions in its menu and Archive last', async () => {
    installFakeServer(common({}));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    const done = await screen.findByRole('button', { name: 'Done: Renew passport' });
    const band = done.closest('[data-item-actions]') as HTMLElement;
    // No card: a hairline band on the page, not a raised panel with its own border.
    expect(band.tagName).not.toBe('SECTION');
    expect(band).not.toHaveClass('rounded-2xl', 'bg-raised');
    expect(band).toHaveClass('border-t');
    // Only Done is filled; the adjacent trigger is the one outlined secondary, and it keeps a 44px target.
    expect(band.querySelectorAll('button[data-variant="primary"]')).toHaveLength(1);
    const trigger = within(band).getByRole('button', { name: 'More actions' });
    expect(trigger).toHaveAttribute('data-variant', 'secondary');
    expect(trigger).toHaveClass('min-h-11');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    // Until the menu opens, only Done and the trigger are in the accessibility tree; the closed panel is hidden.
    expect(within(band).getAllByRole('button').map((button) => button.textContent!.trim())).toEqual(['Done', 'More actions']);
    await userEvent.click(trigger);
    const group = within(screen.getByRole('group', { name: 'More actions' }));
    expect([...screen.getByRole('group', { name: 'More actions' }).querySelectorAll('button')].map((button) => button.textContent!.trim()))
      .toEqual(['Edit', 'Start', 'Waiting', 'Pause', 'Archive']);
    // Archive sits last, after the hairline, and every row keeps a 44px target.
    for (const row of ['Edit', 'Start', 'Waiting', 'Pause', 'Archive']) expect(group.getByRole('button', { name: row })).toHaveClass('min-h-11');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
  });

  it('offers a way back to the overview from the gone item screen', async () => {
    installFakeServer(common({ [`GET ${path}`]: json(404) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    const gone = await screen.findByRole('heading', { level: 1, name: 'That item is gone' });
    expect(gone.closest('.rounded-2xl')).toBeNull();
    const back = screen.getByRole('link', { name: 'Back to overview' });
    expect(back).toHaveAttribute('href', '/');
    await userEvent.click(back);
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
  });

  it('gives the failed and gone states the same page-title type as the ready item', async () => {
    window.history.replaceState(null, '', `/items/${itemId}`);
    installFakeServer(common({}));
    app();
    const ready = await screen.findByRole('heading', { level: 1, name: 'Renew passport' });
    cleanup(); window.history.replaceState(null, '', `/items/${itemId}`);
    installFakeServer(common({ [`GET ${path}`]: json(503) }));
    app();
    const failed = await screen.findByRole('heading', { level: 1, name: 'Tendo can’t be reached right now.' });
    expect(failed.className).toBe(ready.className);
    expect(failed.closest('.rounded-2xl')).toBeNull();
    cleanup(); window.history.replaceState(null, '', `/items/${itemId}`);
    installFakeServer(common({ [`GET ${path}`]: json(404) }));
    app();
    const gone = await screen.findByRole('heading', { level: 1, name: 'That item is gone' });
    expect(gone.className).toBe(ready.className);
  });

  it('completes and undoes from detail through shared outcomes with fresh ETags', async () => {
    let reads = 0;
    let done = false;
    let current: Completion | null = null;
    const fake = installFakeServer(common({
      [`GET ${path}`]: () => json(200, item({ done, workflowState: 'open' }), { ETag: `"${++reads}"` }),
      [`GET ${historyPath}`]: () => json(200, { items: current ? [current] : [], nextCursor: null }),
      [`POST ${historyPath}`]: (request) => {
        expect(request.headers.get('If-Match')).toBe(`"${reads}"`);
        expect(request.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f]{32}$/);
        done = true;
        current = completion('detail-completion', '2026-05-14', { nextAttentionOn: null });
        return json(201, current);
      },
      [`PATCH ${path}/completions/detail-completion`]: (request) => {
        expect(request.headers.get('If-Match')).toBe(`"${reads}"`);
        expect(JSON.parse(request.body)).toEqual({ undone: true });
        done = false;
        current = { ...current!, undoneAt: '2026-05-14T12:00:00Z' };
        return json(200, current);
      },
    }));
    window.history.replaceState(null, '', `/items/${itemId}`);
    app();
    const doneButton = await screen.findByRole('button', { name: 'Done: Renew passport' });
    expect(doneButton).toHaveAttribute('data-variant', 'primary');
    // Done is the only filled primary action; the adjacent More actions trigger is the one outlined secondary.
    const actionBand = doneButton.closest('[data-item-actions]')!;
    expect(actionBand.querySelectorAll('button[data-variant="primary"]')).toHaveLength(1);
    expect(within(actionBand as HTMLElement).getByRole('button', { name: 'More actions' })).toHaveAttribute('data-variant', 'secondary');
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', path).length).toBeGreaterThanOrEqual(1));
    await userEvent.click(doneButton);
    await waitFor(() => expect(requestsOf(fake.requests, 'POST', historyPath)).toHaveLength(1));
    expect(await screen.findByText('This item is complete. Its history is below.')).toBeVisible();
    expect(await screen.findByText('“Renew passport” is done.')).toBeVisible();
    expect(screen.getByText('“Renew passport” is done.').closest('[role="status"]')).toHaveFocus();
    // A completed item has no due date left to show; only the last-done fact stays.
    expect(document.querySelector('[data-item-fact="attention"]')).toBeNull();
    expect(document.querySelector('[data-item-fact="lastDone"]')).not.toBeNull();
    const historySection = screen.getByRole('heading', { name: 'History' }).closest('section')!;
    expect(await within(historySection).findByText('Done May 14, 2026')).toBeVisible();
    const undo = screen.getByRole('button', { name: 'Undo' });
    await userEvent.click(undo);
    expect(await screen.findByText('Completion undone. This item is open again.')).toBeVisible();
    expect(await within(historySection).findByText('Done May 14, 2026 · Undone')).toBeVisible();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Done: Renew passport' })).toBeEnabled());
    expect(screen.getByRole('button', { name: 'Done: Renew passport' })).toHaveFocus();
    expect(requestsOf(fake.requests, 'POST', historyPath)).toHaveLength(1);
    expect(requestsOf(fake.requests, 'PATCH', `${path}/completions/detail-completion`)).toHaveLength(1);
  });

  it('focuses the outcome after a failed completion and after its retry succeeds', async () => {
    let posts = 0;
    const fake = installFakeServer(common({
      [`GET ${path}`]: () => json(200, item(), { ETag: '"1"' }),
      [`POST ${historyPath}`]: () => ++posts === 1 ? json(503) : json(201, completion('retry-focus', '2026-05-14', { nextAttentionOn: null })),
    }));
    window.history.replaceState(null, '', `/items/${itemId}`);
    app();
    await userEvent.click(await screen.findByRole('button', { name: 'Done: Renew passport' }));
    const failure = await screen.findByText('That didn’t work. Try again in a moment.');
    await waitFor(() => expect(failure.closest('[role="status"]')).toHaveFocus());
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    const success = await screen.findByText('“Renew passport” is done.');
    await waitFor(() => expect(success.closest('[role="status"]')).toHaveFocus());
    const posted = requestsOf(fake.requests, 'POST', historyPath);
    expect(posted).toHaveLength(2);
    expect(posted[1]!.headers.get('Idempotency-Key')).toBe(posted[0]!.headers.get('Idempotency-Key'));
  });

  it.each(['fixed', 'after_completion'] as const)('advances a %s monthly item with a new idempotency key after the first completion committed while detail was unmounted (#446 same-date reproducer)', async (mode) => {
    // A completion that commits while detail is unmounted keeps its key in sessionStorage; a later Done
    // that reuses that key makes the server replay the old receipt, so the item keeps its same due date.
    // The fake server models the documented replay: a reused key returns the original receipt unchanged.
    clearPendingCompletions();
    const monthly = { intervalUnit: 'month' as const, intervalValue: 1, mode };
    let currentItem = item({ attentionOn: '2026-12-31', recurrence: monthly });
    let version = 1;
    let posts = 0;
    let firstKey: string | null = null;
    let releaseFirst!: (response: Response) => void;
    const firstPending = new Promise<Response>((resolve) => { releaseFirst = resolve; });
    const first = completion('first', '2026-12-31', { cycleAttentionOn: '2026-12-31', nextAttentionOn: '2027-01-31' });
    const fake = installFakeServer(common({
      ...itemRoutes(base, () => [currentItem]),
      [`GET ${path}`]: () => json(200, currentItem, { ETag: `"${version}"` }),
      [`POST ${historyPath}`]: (request) => {
        posts++;
        const key = request.headers.get('Idempotency-Key');
        if (posts === 1) { firstKey = key; return firstPending; }
        if (key === firstKey) return json(201, first);
        currentItem = item({ attentionOn: '2027-02-28', recurrence: monthly, lastCompletedOn: '2027-01-31' });
        version++;
        return json(201, completion('second', '2027-01-31', { cycleAttentionOn: '2027-01-31', nextAttentionOn: '2027-02-28' }));
      },
    }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await userEvent.click(await screen.findByRole('button', { name: 'Done: Renew passport' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'POST', historyPath)).toHaveLength(1));
    const nav = screen.getByRole('navigation', { name: 'Household navigation' });
    await userEvent.click(within(nav).getByRole('link', { name: 'All items' }));
    await waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: 'Renew passport' })).not.toBeInTheDocument());
    currentItem = item({ attentionOn: '2027-01-31', recurrence: monthly, lastCompletedOn: '2026-12-31' });
    version++;
    await act(async () => releaseFirst(json(201, first)));
    await userEvent.click(await screen.findByRole('link', { name: 'Renew passport' }));
    const dueText = () => (document.querySelector('[data-item-fact="attention"]')?.textContent ?? '').replaceAll('\u00a0', ' ');
    await waitFor(() => expect(dueText()).toContain('Jan 31, 2027'));
    await userEvent.click(await screen.findByRole('button', { name: 'Done: Renew passport' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'POST', historyPath)).toHaveLength(2));
    const posted = requestsOf(fake.requests, 'POST', historyPath);
    expect(posted[1]!.headers.get('Idempotency-Key')).not.toBe(posted[0]!.headers.get('Idempotency-Key'));
    await waitFor(() => expect(dueText()).toContain('Feb 28, 2027'));
  });

  it('keeps the idempotency key of an uncertain completion that settled while detail was unmounted', async () => {
    // The counterpart of the #446 reproducer: only a definite outcome releases the key. An uncertain one
    // (server error) must keep it so the next Done is a safe retry of the same attempt (ADR 0005).
    clearPendingCompletions();
    const monthly = { intervalUnit: 'month' as const, intervalValue: 1, mode: 'fixed' as const };
    const currentItem = item({ attentionOn: '2026-12-31', recurrence: monthly });
    let posts = 0;
    let releaseFirst!: (response: Response) => void;
    const firstPending = new Promise<Response>((resolve) => { releaseFirst = resolve; });
    const fake = installFakeServer(common({
      ...itemRoutes(base, () => [currentItem]),
      [`GET ${path}`]: () => json(200, currentItem, { ETag: '"1"' }),
      [`POST ${historyPath}`]: () => {
        posts++;
        if (posts === 1) return firstPending;
        return json(201, completion('first', '2026-12-31', { cycleAttentionOn: '2026-12-31', nextAttentionOn: '2027-01-31' }));
      },
    }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await userEvent.click(await screen.findByRole('button', { name: 'Done: Renew passport' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'POST', historyPath)).toHaveLength(1));
    const nav = screen.getByRole('navigation', { name: 'Household navigation' });
    await userEvent.click(within(nav).getByRole('link', { name: 'All items' }));
    await waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: 'Renew passport' })).not.toBeInTheDocument());
    await act(async () => releaseFirst(json(500, {})));
    await userEvent.click(await screen.findByRole('link', { name: 'Renew passport' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Done: Renew passport' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'POST', historyPath)).toHaveLength(2));
    const posted = requestsOf(fake.requests, 'POST', historyPath);
    expect(posted[1]!.headers.get('Idempotency-Key')).toBe(posted[0]!.headers.get('Idempotency-Key'));
  });

  it('does not move focus to a retry outcome after the user moved focus elsewhere', async () => {
    let posts = 0;
    let releasePost!: (response: Response) => void;
    installFakeServer(common({
      [`GET ${path}`]: () => json(200, item(), { ETag: '"1"' }),
      [`POST ${historyPath}`]: () => ++posts === 1 ? json(503) : new Promise<Response>((resolve) => { releasePost = resolve; }),
    }));
    window.history.replaceState(null, '', `/items/${itemId}`);
    app();
    await userEvent.click(await screen.findByRole('button', { name: 'Done: Renew passport' }));
    await screen.findByText('That didn’t work. Try again in a moment.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(posts).toBe(2));
    const elsewhere = screen.getAllByRole('link')[0]!;
    act(() => elsewhere.focus());
    await act(async () => releasePost(json(201, completion('retry-moved', '2026-05-14', { nextAttentionOn: null }))));
    expect(await screen.findByText('“Renew passport” is done.')).toBeVisible();
    expect(elsewhere).toHaveFocus();
  });

  it('keeps completion success after a failed refresh and requires reloading before another completion', async () => {
    let detailReads = 0;
    const latest = item({ title: 'Updated passport', done: false });
    const fake = installFakeServer(common({
      [`GET ${path}`]: () => ++detailReads === 3 ? json(503) : json(200, detailReads > 3 ? latest : item(), { ETag: `"${detailReads}"` }),
      [`POST ${historyPath}`]: () => json(201, completion('refresh-failure', '2026-05-14', { nextAttentionOn: null })),
    }));
    window.history.replaceState(null, '', `/items/${itemId}`);
    app();
    await userEvent.click(await screen.findByRole('button', { name: 'Done: Renew passport' }));
    expect(await screen.findByText('“Renew passport” is done.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Done: Renew passport' })).toBeDisabled();
    // The stale item keeps its live actions visible but locked: the menu trigger is aria-disabled, not removed.
    expect(screen.getByRole('button', { name: 'More actions' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled();
    expect(screen.getByText('The item could not be refreshed. Reload before making another change.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(await screen.findByRole('heading', { name: 'Updated passport' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Done: Updated passport' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Reload' })).not.toBeInTheDocument();
    expect(requestsOf(fake.requests, 'POST', historyPath)).toHaveLength(1);
  });

  it('keeps completion busy across the prerequisite read and blocks a second Done attempt', async () => {
    let releaseRead!: (response: Response) => void;
    let reads = 0;
    const fake = installFakeServer(common({
      [`GET ${path}`]: () => ++reads === 1 ? json(200, item(), { ETag: '"initial"' }) : reads === 2 ? new Promise<Response>((resolve) => { releaseRead = resolve; }) : json(200, item({ done: true }), { ETag: '"after"' }),
      [`POST ${historyPath}`]: (request) => {
        expect(request.headers.get('If-Match')).toBe('"fresh"');
        return json(201, completion('busy-completion', '2026-05-14', { nextAttentionOn: null }));
      },
    }));
    window.history.replaceState(null, '', `/items/${itemId}`);
    app();
    const done = await screen.findByRole('button', { name: 'Done: Renew passport' });
    await userEvent.click(done);
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', path)).toHaveLength(2));
    expect(done).toBeDisabled();
    await userEvent.click(done);
    expect(requestsOf(fake.requests, 'POST', historyPath)).toHaveLength(0);
    await act(async () => releaseRead(json(200, item(), { ETag: '"fresh"' })));
    await waitFor(() => expect(requestsOf(fake.requests, 'POST', historyPath)).toHaveLength(1));
    expect(await screen.findByText('“Renew passport” is done.')).toBeVisible();
    expect(requestsOf(fake.requests, 'POST', historyPath)).toHaveLength(1);
  });

  it('pauses, resumes, and waits with only workflow state changes', async () => {
    let state: Item['workflowState'] = 'open';
    const fake = installFakeServer(common({ [`GET ${path}`]: () => json(200, item({ workflowState: state }), { ETag: `"${state === 'open' ? 1 : 2}"` }), [`PATCH ${path}`]: (req) => { const body = JSON.parse(req.body); state = body.workflowState; return json(200, item({ workflowState: state }), { ETag: '"3"' }); } }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Pause');
    expect(await screen.findByText('Paused')).toBeVisible();
    await chooseMore('Resume');
    await chooseMore('Waiting');
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(3));
    expect(requestsOf(fake.requests, 'PATCH', path).map((request) => JSON.parse(request.body))).toEqual([{ workflowState: 'paused' }, { workflowState: 'open' }, { workflowState: 'waiting' }]);
  });

  it('uses the ETag from the immediately preceding GET and blocks double submission', async () => {
    let reads = 0; let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const fake = installFakeServer(common({ [`GET ${path}`]: () => json(200, item(), { ETag: `"${++reads}"` }), [`PATCH ${path}`]: async () => { await hold; return json(200, item({ workflowState: 'in_progress' })); } }));
    app(); await userEvent.click(await screen.findByRole('link', { name: 'Open item Renew passport' }));
    const heading = await screen.findByRole('heading', { level: 1, name: 'Renew passport' });
    await waitFor(() => expect(heading).toHaveFocus());
    await userEvent.click(await screen.findByRole('button', { name: 'More actions' }));
    const start = within(screen.getByRole('group', { name: 'More actions' })).getByRole('button', { name: 'Start' });
    await userEvent.dblClick(start);
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1));
    const patch = requestsOf(fake.requests, 'PATCH', path)[0]!;
    expect(JSON.parse(patch.body)).toEqual({ workflowState: 'in_progress' });
    expect(patch.headers.get('If-Match')).toBe('"2"');
    expect(screen.getByRole('button', { name: 'More actions' })).toHaveAttribute('aria-disabled', 'true');
    release();
  });

  it('reloads after a stale write and shows latest values and notice', async () => {
    let reads = 0; const latest = item({ title: 'New title', workflowState: 'waiting', notes: 'Latest note' });
    installFakeServer(common({ [`GET ${path}`]: () => json(200, ++reads === 1 ? item() : latest, { ETag: `"${reads}"` }), [`PATCH ${path}`]: json(412) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Start');
    expect(await screen.findByRole('heading', { name: 'New title' })).toBeVisible();
    expect(screen.getByText('Latest note')).toBeVisible();
    expect(screen.getByText('That changed just now. Here is the latest.')).toBeVisible();
  });

  it('archives and undoes using exact patch bodies and the latest ETags', async () => {
    let archived = false; let version = 1;
    const fake = installFakeServer(common({ [`GET ${path}`]: () => json(200, item({ archived }), { ETag: `"${version}"` }), [`PATCH ${path}`]: (req) => { archived = JSON.parse(req.body).archived; version++; return json(200, item({ archived }), { ETag: `"${version}"` }); } }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Archive');
    expect(await screen.findByText(/This item stays here, and its history is still available\./)).toBeVisible();
    // The trigger unmounts once the item is archived, so focus lands on the archive notice it announced.
    expect(screen.getByText('This item was archived.')).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(2));
    expect(requestsOf(fake.requests, 'PATCH', path).map((request) => JSON.parse(request.body))).toEqual([{ archived: true }, { archived: false }]);
    expect(requestsOf(fake.requests, 'PATCH', path).map((request) => request.headers.get('If-Match'))).toEqual(['"1"', '"2"']);
  });

  it('preserves the undo notice while reloading after a 412 conflict', async () => {
    let archived = false;
    let reads = 0;
    const fake = installFakeServer(common({
      [`GET ${path}`]: () => json(200, item({ archived }), { ETag: `"${++reads}"` }),
      [`PATCH ${path}`]: (request) => {
        const next = JSON.parse(request.body).archived as boolean;
        if (!next) return json(412);
        archived = true;
        return json(200, item({ archived }), { ETag: '"archive"' });
      },
    }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Archive');
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('That changed just now. Here is the latest.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeVisible();
    expect(requestsOf(fake.requests, 'GET', path).length).toBeGreaterThanOrEqual(2);
    expect(requestsOf(fake.requests, 'PATCH', path).map((request) => JSON.parse(request.body))).toEqual([{ archived: true }, { archived: false }]);
  });

  it('keeps the completion status but offers no Undo or Retry once the item is archived', async () => {
    let done = false;
    let archived = false;
    installFakeServer(common({
      [`GET ${path}`]: () => json(200, item({ done, archived, workflowState: 'open' }), { ETag: '"1"' }),
      [`GET ${historyPath}`]: json(200, { items: [], nextCursor: null }),
      [`POST ${historyPath}`]: () => {
        done = true;
        archived = true;
        return json(201, completion('archived-completion', '2026-05-14', { nextAttentionOn: null }));
      },
    }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await userEvent.click(await screen.findByRole('button', { name: 'Done: Renew passport' }));
    // The outcome text stays; the item is archived, so the completion has nothing to undo or retry.
    expect(await screen.findByText('“Renew passport” is done.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('keeps archived item details/history and hides workflow controls', async () => {
    installFakeServer(common({ [`GET ${path}`]: json(200, item({ archived: true, done: true } ), { ETag: '"1"' }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    expect(await screen.findByText(/This item stays here, and its history is still available\./)).toBeVisible();
    const restore = screen.getByRole('button', { name: 'Restore' });
    expect(restore).toBeVisible();
    // The end-of-band swap keeps the same 44px target as the Archive it replaces.
    expect(restore).toHaveClass('min-h-11');
    expect(screen.queryByRole('button', { name: 'Start' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'History' })).toBeVisible();
  });

  it('pages history with a cursor stack, keeps 20 rows, states the current page, and returns to latest with focus', async () => {
    const page = (prefix: string, year: number) => Array.from({ length: 20 }, (_, index) => completion(`${prefix}-${index}`, `${year}-${String(12 - Math.floor(index / 2.5)).padStart(2, '0')}-${String(28 - index).padStart(2, '0')}`));
    const fake = installFakeServer(common({ [`GET ${historyPath}`]: (request) => {
      const cursor = request.query.get('cursor');
      if (cursor === 'c-older') return json(200, { items: [completion('oldest', '2020-01-01', { undoneAt: '2020-01-02T00:00:00Z' })], nextCursor: null });
      if (cursor === 'c-middle') return json(200, { items: page('middle', 2024), nextCursor: 'c-older' });
      return json(200, { items: page('latest', 2025), nextCursor: 'c-middle' });
    } }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await screen.findByRole('heading', { name: 'Renew passport' });
    const main = within(screen.getByRole('main'));
    const historyList = async () => within(await main.findByRole('list'));
    const historyQuery = () => requestsOf(fake.requests, 'GET', historyPath).map((request) => request.query.get('cursor'));
    const currentPage = () => within(main.getByRole('navigation', { name: 'History pages' })).getByRole('status');
    expect((await historyList()).getAllByRole('listitem')).toHaveLength(20);
    const first = requestsOf(fake.requests, 'GET', historyPath)[0]!;
    expect(first.query.get('limit')).toBe('20'); expect(first.query.get('order')).toBe('newest'); expect(first.query.has('cursor')).toBe(false);
    expect((await historyList()).getAllByRole('listitem')[0]).toHaveTextContent('Done Dec 28, 2025');
    expect(currentPage()).toHaveTextContent('Page 1');
    expect(main.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    expect(main.queryByRole('button', { name: 'First page' })).not.toBeInTheDocument();

    await userEvent.click(main.getByRole('button', { name: 'Next page' }));
    expect(await main.findByText('Done Dec 28, 2024')).toBeVisible();
    expect((await historyList()).getAllByRole('listitem')).toHaveLength(20);
    expect(main.queryByText('Done Dec 28, 2025')).not.toBeInTheDocument();
    expect(currentPage()).toHaveTextContent('Page 2');
    expect(main.getByRole('heading', { name: 'History' })).toHaveFocus();
    expect(main.getByRole('button', { name: 'Previous page' })).toBeEnabled();
    expect(main.queryByRole('button', { name: 'First page' })).not.toBeInTheDocument();

    await userEvent.click(main.getByRole('button', { name: 'Next page' }));
    const oldest = await main.findByText('Done Jan 1, 2020 · Undone');
    expect(oldest).toHaveTextContent('Undone');
    expect(oldest.closest('li')).not.toHaveClass(/opacity-/);
    expect((await historyList()).getAllByRole('listitem')).toHaveLength(1);
    expect(main.getByRole('button', { name: 'Next page' })).toBeDisabled();
    expect(currentPage()).toHaveTextContent('Page 3');
    // Order inside the navigation: First page, Previous page, Next page, then the current page.
    expect([...main.getByRole('navigation', { name: 'History pages' }).querySelectorAll('button, [role="status"]')].map((node) => node.textContent))
      .toEqual(['First page', 'Previous page', 'Next page', 'Page 3']);

    await userEvent.click(main.getByRole('button', { name: 'Previous page' }));
    expect(await main.findByText('Done Dec 28, 2024')).toBeVisible();
    expect(main.getByRole('heading', { name: 'History' })).toHaveFocus();
    expect(currentPage()).toHaveTextContent('Page 2');
    expect(historyQuery()).toEqual([null, 'c-middle', 'c-older', 'c-middle']);

    await userEvent.click(main.getByRole('button', { name: 'Previous page' }));
    expect(await main.findByText('Done Dec 28, 2025')).toBeVisible();
    expect(historyQuery()).toEqual([null, 'c-middle', 'c-older', 'c-middle', null]);
    expect(currentPage()).toHaveTextContent('Page 1');
    expect(main.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    expect(main.queryByRole('button', { name: 'First page' })).not.toBeInTheDocument();
    expect(main.getByRole('heading', { name: 'History' })).toHaveFocus();

    await userEvent.click(main.getByRole('button', { name: 'Next page' }));
    await userEvent.click(await main.findByRole('button', { name: 'Next page' }));
    await main.findByText('Done Jan 1, 2020 · Undone');
    await userEvent.click(main.getByRole('button', { name: 'First page' }));
    expect(await main.findByText('Done Dec 28, 2025')).toBeVisible();
    expect(historyQuery()).toEqual([null, 'c-middle', 'c-older', 'c-middle', null, 'c-middle', 'c-older', null]);
    expect(currentPage()).toHaveTextContent('Page 1');
    expect(main.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    expect(main.queryByRole('button', { name: 'First page' })).not.toBeInTheDocument();
    expect(main.getByRole('button', { name: 'Next page' })).toBeVisible();
    expect(main.queryByText('secret-user')).not.toBeInTheDocument();
    expect(requestsOf(fake.requests, 'GET', historyPath).every((request) => request.query.get('limit') === '20' && request.query.get('order') === 'newest')).toBe(true);
  });

  it('does not steal focus when a slow history page arrives after the user moved on', async () => {
    let release!: (response: Response) => void;
    installFakeServer(common({ [`GET ${historyPath}`]: (request) => request.query.get('cursor') === 'slow' ? new Promise<Response>((resolve) => { release = resolve; }) : json(200, { items: [completion('latest', '2025-04-02')], nextCursor: 'slow' }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await screen.findByRole('heading', { name: 'Renew passport' });
    const main = within(screen.getByRole('main'));
    await main.findByText('Done Apr 2, 2025');
    await userEvent.click(main.getByRole('button', { name: 'Next page' }));
    const elsewhere = screen.getByRole('button', { name: 'More actions' });
    elsewhere.focus();
    await act(async () => release(json(200, { items: [completion('older', '2024-03-01')], nextCursor: null })));
    expect(await main.findByText('Done Mar 1, 2024')).toBeVisible();
    expect(elsewhere).toHaveFocus();
  });

  it('a stale-write reload cancels pending history focus and keeps focus on its notice', async () => {
    let releaseStale!: (response: Response) => void;
    let releaseReload!: (response: Response) => void;
    let reads = 0; let historyCalls = 0;
    installFakeServer(common({ [`GET ${path}`]: () => json(200, item(), { ETag: `"${++reads}"` }), [`PATCH ${path}`]: json(412), [`GET ${historyPath}`]: () => {
      historyCalls++;
      if (historyCalls === 2) return new Promise<Response>((resolve) => { releaseStale = resolve; });
      if (historyCalls === 3) return new Promise<Response>((resolve) => { releaseReload = resolve; });
      return json(200, { items: [completion('latest', '2025-04-02')], nextCursor: 'slow' });
    } }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await screen.findByRole('heading', { name: 'Renew passport' });
    const main = within(screen.getByRole('main'));
    await main.findByText('Done Apr 2, 2025');
    await userEvent.click(main.getByRole('button', { name: 'Next page' }));
    await chooseMore('Start');
    const notice = await screen.findByText('That changed just now. Here is the latest.');
    await waitFor(() => expect(notice).toHaveFocus());
    await waitFor(() => expect(historyCalls).toBe(3));
    await act(async () => releaseReload(json(200, { items: [completion('reloaded', '2025-05-05')], nextCursor: null })));
    expect(await main.findByText('Done May 5, 2025')).toBeVisible();
    await act(async () => releaseStale(json(200, { items: [completion('stale', '2020-01-01')], nextCursor: null })));
    expect(main.queryByText('Done Jan 1, 2020')).not.toBeInTheDocument();
    expect(notice).toHaveFocus();
  });

  it('ignores an earlier page response after a stale-write reload resets history', async () => {
    let release!: (response: Response) => void;
    const fake = installFakeServer(common({ [`GET ${historyPath}`]: (request) => {
      if (request.query.get('cursor') === 'slow') return new Promise<Response>((resolve) => { release = resolve; });
      return json(200, { items: [completion('latest', '2025-04-02')], nextCursor: 'slow' });
    }, [`PATCH ${path}`]: json(412) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await screen.findByRole('heading', { name: 'Renew passport' });
    const main = within(screen.getByRole('main'));
    await main.findByText('Done Apr 2, 2025');
    await userEvent.click(main.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', historyPath)).toHaveLength(2));
    await chooseMore('Start');
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', historyPath)).toHaveLength(3));
    expect(requestsOf(fake.requests, 'GET', historyPath)[2]!.query.has('cursor')).toBe(false);
    expect(await main.findByText('Done Apr 2, 2025')).toBeVisible();
    await act(async () => release(json(200, { items: [completion('stale', '2020-01-01')], nextCursor: null })));
    expect(main.queryByText('Done Jan 1, 2020')).not.toBeInTheDocument();
    expect(main.getByText('Done Apr 2, 2025')).toBeVisible();
    expect(main.getByRole('button', { name: 'Previous page' })).toBeDisabled();
  });

  it('retries the current history page and announces loading; an empty older page stays navigable', async () => {
    let failures = 1;
    let releaseRetry!: () => void;
    const fake = installFakeServer(common({ [`GET ${historyPath}`]: (request) => {
      if (!request.query.get('cursor')) return json(200, { items: [completion('newest', '2025-04-02')], nextCursor: 'older-cursor' });
      if (failures-- > 0) return json(503);
      return new Promise<Response>((resolve) => { releaseRetry = () => resolve(json(200, { items: [], nextCursor: null })); });
    } }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await screen.findByRole('heading', { name: 'Renew passport' });
    const main = within(screen.getByRole('main'));
    await main.findByText('Done Apr 2, 2025');
    await userEvent.click(main.getByRole('button', { name: 'Next page' }));
    expect(await main.findByText('History could not be loaded.')).toBeVisible();
    await userEvent.click(main.getByRole('button', { name: 'Try again' }));
    // Loading is announced as its own status; the paging navigation keeps stating the page being loaded.
    expect(main.getAllByRole('status').map((node) => node.textContent)).toEqual(['Loading history…', 'Page 2']);
    await act(async () => releaseRetry());
    expect(await main.findByText('Nothing completed yet.')).toBeVisible();
    expect(requestsOf(fake.requests, 'GET', historyPath).map((request) => request.query.get('cursor'))).toEqual([null, 'older-cursor', 'older-cursor']);
    expect(within(main.getByRole('navigation', { name: 'History pages' })).getByRole('status')).toHaveTextContent('Page 2');
    expect(main.getByRole('button', { name: 'Previous page' })).toBeEnabled();
    // On page 2 Previous page already is the first page, so no separate First page control repeats it.
    expect(main.queryByRole('button', { name: 'First page' })).not.toBeInTheDocument();
  });

  it('keeps the history paging navigation mounted with the new page announced while a page loads', async () => {
    let release!: (response: Response) => void;
    installFakeServer(common({ [`GET ${historyPath}`]: (request) => request.query.has('cursor')
      ? new Promise<Response>((resolve) => { release = resolve; })
      : json(200, { items: [completion('latest', '2025-04-02')], nextCursor: 'older-cursor' }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await screen.findByRole('heading', { name: 'Renew passport' });
    const main = within(screen.getByRole('main'));
    await main.findByText('Done Apr 2, 2025');
    const pages = () => within(main.getByRole('navigation', { name: 'History pages' }));
    expect(pages().getByRole('status')).toHaveTextContent('Page 1');

    await userEvent.click(main.getByRole('button', { name: 'Next page' }));
    // The cursor stack moves before the request, so the live region announces the new page right away; the
    // navigation itself must still be there, otherwise that status node would be created with its text already in it.
    expect(release).toBeDefined();
    expect(main.getByRole('navigation', { name: 'History pages' })).toBeVisible();
    expect(pages().getByRole('status')).toHaveTextContent('Page 2');
    for (const name of ['Previous page', 'Next page']) expect(main.getByRole('button', { name })).toBeDisabled();

    await act(async () => release(json(200, { items: [completion('older', '2024-03-01')], nextCursor: null })));
    expect(await main.findByText('Done Mar 1, 2024')).toBeVisible();
    expect(main.getByRole('heading', { name: 'History' })).toHaveFocus();
    expect(pages().getByRole('status')).toHaveTextContent('Page 2');
    expect(main.getByRole('button', { name: 'Previous page' })).toBeEnabled();
    expect(main.getByRole('button', { name: 'Next page' })).toBeDisabled();
  });

  it('keeps announcing the page while returning from the last page to the first one', async () => {
    let release: ((response: Response) => void) | undefined;
    let firstPageReads = 0;
    installFakeServer(common({ [`GET ${historyPath}`]: (request) => {
      if (request.query.has('cursor')) return json(200, { items: [completion('older', '2024-03-01')], nextCursor: null });
      firstPageReads += 1;
      return firstPageReads === 1
        ? json(200, { items: [completion('latest', '2025-04-02')], nextCursor: 'older-cursor' })
        : new Promise<Response>((resolve) => { release = resolve; });
    } }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await screen.findByRole('heading', { name: 'Renew passport' });
    const main = within(screen.getByRole('main'));
    await userEvent.click(await main.findByRole('button', { name: 'Next page' }));
    expect(await main.findByText('Done Mar 1, 2024')).toBeVisible();
    const pages = () => within(main.getByRole('navigation', { name: 'History pages' }));
    expect(pages().getByRole('status')).toHaveTextContent('Page 2');

    // The last page has no next cursor and going back empties the stack: the navigation must still stay mounted,
    // so the existing status node changes to "Page 1" and is announced.
    await userEvent.click(main.getByRole('button', { name: 'Previous page' }));
    expect(release).toBeDefined();
    expect(main.getByRole('navigation', { name: 'History pages' })).toBeVisible();
    expect(pages().getByRole('status')).toHaveTextContent('Page 1');
    // Back on page 1 Previous page marks the boundary, and Next page waits for the fresh first-page cursor.
    expect(pages().getAllByRole('button').map((button) => [button.textContent, (button as HTMLButtonElement).disabled]))
      .toEqual([['Previous page', true], ['Next page', true]]);

    await act(async () => release!(json(200, { items: [completion('latest', '2025-04-02')], nextCursor: 'older-cursor' })));
    expect(await main.findByText('Done Apr 2, 2025')).toBeVisible();
    expect(main.getByRole('heading', { name: 'History' })).toHaveFocus();
    expect(pages().getByRole('status')).toHaveTextContent('Page 1');
    expect(main.getByRole('button', { name: 'Next page' })).toBeEnabled();
    expect(main.getByRole('button', { name: 'Previous page' })).toBeDisabled();
  });

  it('keeps announcing the page while First page returns from page 3 to page 1', async () => {
    let release: ((response: Response) => void) | undefined;
    let firstPageReads = 0;
    installFakeServer(common({ [`GET ${historyPath}`]: (request) => {
      const cursor = request.query.get('cursor');
      if (cursor === 'c2') return json(200, { items: [completion('middle', '2024-06-01')], nextCursor: 'c3' });
      if (cursor === 'c3') return json(200, { items: [completion('oldest', '2023-06-01')], nextCursor: null });
      firstPageReads += 1;
      return firstPageReads === 1
        ? json(200, { items: [completion('latest', '2025-04-02')], nextCursor: 'c2' })
        : new Promise<Response>((resolve) => { release = resolve; });
    } }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await screen.findByRole('heading', { name: 'Renew passport' });
    const main = within(screen.getByRole('main'));
    await userEvent.click(await main.findByRole('button', { name: 'Next page' }));
    await main.findByText('Done Jun 1, 2024');
    await userEvent.click(main.getByRole('button', { name: 'Next page' }));
    await main.findByText('Done Jun 1, 2023');
    const pages = () => within(main.getByRole('navigation', { name: 'History pages' }));
    const status = pages().getByRole('status');
    expect(status).toHaveTextContent('Page 3');

    // While the first page loads, the same status node states "Page 1", First page is gone and both bounds wait.
    await userEvent.click(main.getByRole('button', { name: 'First page' }));
    expect(release).toBeDefined();
    expect(pages().getByRole('status')).toBe(status);
    expect(status).toHaveTextContent('Page 1');
    expect(pages().getAllByRole('button').map((button) => [button.textContent, (button as HTMLButtonElement).disabled]))
      .toEqual([['Previous page', true], ['Next page', true]]);

    await act(async () => release!(json(200, { items: [completion('latest', '2025-04-02')], nextCursor: 'c2' })));
    expect(await main.findByText('Done Apr 2, 2025')).toBeVisible();
    expect(main.getByRole('heading', { name: 'History' })).toHaveFocus();
    expect(status).toHaveTextContent('Page 1');
    expect(main.getByRole('button', { name: 'Next page' })).toBeEnabled();
    expect(main.getByRole('button', { name: 'Previous page' })).toBeDisabled();
  });

  it('renders Czech history navigation labels', async () => {
    localStorage.setItem('tendo.locale', 'cs');
    installFakeServer(common({ [`GET ${historyPath}`]: (request) => request.query.has('cursor') ? json(200, { items: [completion('c-old', '2024-03-01')], nextCursor: null }) : json(200, { items: [completion('c-new', '2025-04-02')], nextCursor: 'older' }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await screen.findByRole('heading', { name: 'Renew passport' });
    const main = within(screen.getByRole('main'));
    expect(await main.findByRole('heading', { name: 'Historie' })).toBeVisible();
    await userEvent.click(await main.findByRole('button', { name: 'Další stránka' }));
    expect(await main.findByRole('button', { name: 'Předchozí stránka' })).toBeEnabled();
    expect(main.queryByRole('button', { name: 'První stránka' })).not.toBeInTheDocument();
    expect(main.getByRole('button', { name: 'Další stránka' })).toBeDisabled();
    expect(within(main.getByRole('navigation', { name: 'Stránky historie' })).getByRole('status')).toHaveTextContent('Strana 2');
  });

  it('loads details via deep link, shows gone for 404/malformed ids and Home returns home', async () => {
    const first = installFakeServer(common({ [`GET ${path}`]: json(404), [`GET ${base}/items`]: json(200, { items: [], nextCursor: null }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    expect(await screen.findByRole('heading', { name: 'That item is gone' })).toBeVisible();
    await userEvent.click(screen.getByRole('link', { name: /^Home$/ }));
    expect(await screen.findByRole('heading', { name: 'Overview' })).toBeVisible();
    cleanup(); window.history.replaceState(null, '', '/items/not-an-id');
    const malformed = installFakeServer(baseRoutes); app();
    expect(await screen.findByRole('heading', { name: 'That item is gone' })).toBeVisible();
    expect(requestsOf(first.requests, 'GET', path)).toHaveLength(1);
    expect(malformed.requests.some((request) => request.method === 'GET' && request.path.includes('/items/'))).toBe(false);
  });

  it('ignores a late response from an item after popstate navigates to another detail', async () => {
    let resolveA!: (response: Response) => void;
    const waitingA = new Promise<Response>((resolve) => { resolveA = resolve; });
    const itemB = { ...item(), id: itemIdB, title: 'Different item' };
    installFakeServer(common({ [`GET ${path}`]: () => waitingA, [`GET ${pathB}`]: () => json(200, itemB, { ETag: '"b"' }), [`GET ${base}/subjects/s-1`]: json(200, subject, { ETag: '"subject"' }), [`GET ${pathB}/completions`]: json(200, { items: [], nextCursor: null }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await waitFor(() => expect(window.location.pathname).toBe(`/items/${itemId}`));
    await act(async () => { window.history.pushState(null, '', `/items/${itemIdB}`); window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(await screen.findByRole('heading', { name: 'Different item' })).toBeVisible();
    await act(async () => { resolveA(json(200, item(), { ETag: '"a"' })); });
    expect(screen.queryByRole('heading', { name: 'Renew passport' })).not.toBeInTheDocument();
  });

  it('aborts the item read still on its way when the reader goes Back to Home, and its late answer never lands', async () => {
    let itemSignal: AbortSignal | undefined;
    let resolveItem!: (response: Response) => void;
    installFakeServer(common({ [`GET ${path}`]: (request) => { itemSignal = request.signal; return new Promise<Response>((resolve) => { resolveItem = resolve; }); } }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await waitFor(() => expect(itemSignal).toBeDefined());
    await act(async () => { window.history.pushState(null, '', '/'); window.dispatchEvent(new PopStateEvent('popstate')); });
    await waitFor(() => expect(itemSignal!.aborted, 'leaving the item aborts its read').toBe(true));
    await act(async () => { resolveItem(json(200, { ...item(), title: 'Late title' }, { ETag: '"late"' })); });
    expect(screen.queryByText('Late title')).not.toBeInTheDocument();
  });

  it.each([401, 200])('drops an obsolete edit-open subject list %s after navigating to another detail', async (status) => {
    let resolveSubjects!: (response: Response) => void;
    const itemB = { ...item(), id: itemIdB, title: 'Different item' };
    const fake = installFakeServer(common({ [`GET ${base}/subjects`]: () => new Promise<Response>((resolve) => { resolveSubjects = resolve; }), [`GET ${base}/members`]: members, [`GET ${pathB}`]: json(200, itemB, { ETag: '"b"' }), [`GET ${pathB}/completions`]: json(200, { items: [], nextCursor: null }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(1));
    await act(async () => { window.history.pushState(null, '', `/items/${itemIdB}`); window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(await screen.findByRole('heading', { name: 'Different item' })).toBeVisible();
    const before = fake.requests.length;
    await act(async () => { resolveSubjects(status === 401 ? json(401) : json(200, { items: [subject], nextCursor: null })); });
    expect(screen.getByRole('heading', { name: 'Different item' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Welcome back' })).not.toBeInTheDocument();
    expect(fake.requests).toHaveLength(before);
  });

  it('keeps an edit save on its way when the reader goes Home, and the Home read waits for that write', async () => {
    let release!: (response: Response) => void;
    const hold = new Promise<Response>((resolve) => { release = resolve; });
    const fake = installFakeServer(common({
      [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }),
      [`PATCH ${path}`]: () => hold,
    }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.clear(screen.getByLabelText('What needs doing?')); await userEvent.type(screen.getByLabelText('What needs doing?'), 'Saved');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1));
    const summariesBefore = requestsOf(fake.requests, 'GET', `${base}/items/summary`).length;
    // The reader leaves while the write is still on its way.
    await act(async () => { window.history.pushState(null, '', '/'); window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
    // Home's summary waits behind the write it could otherwise overtake, so it is not requested while the write is pending.
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`)).toHaveLength(summariesBefore);
    await act(async () => { release(json(200, item({ title: 'Saved' }), { ETag: '"2"' })); });
    // The write completes with the ETag from the read it was made on, and the next Home read happens after it.
    const patch = requestsOf(fake.requests, 'PATCH', path)[0]!;
    expect(patch.headers.get('If-Match')).toBe('"1"');
    expect(JSON.parse(patch.body)).toEqual({ title: 'Saved' });
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/items/summary`).length).toBeGreaterThan(summariesBefore));
  });

  it('drops an obsolete post-save subject refresh 401 after navigating to another detail', async () => {
    let reads = 0; let resolveRefresh!: (response: Response) => void;
    const itemB = { ...item(), id: itemIdB, title: 'Different item' };
    installFakeServer(common({ [`GET ${path}`]: json(200, item(), { ETag: '"1"' }), [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`GET ${base}/subjects/s-1`]: () => ++reads === 2 ? new Promise<Response>((resolve) => { resolveRefresh = resolve; }) : json(200, subject, { ETag: '"subject"' }), [`PATCH ${path}`]: json(200, item({ title: 'Saved' })), [`GET ${pathB}`]: json(200, itemB, { ETag: '"b"' }), [`GET ${pathB}/completions`]: json(200, { items: [], nextCursor: null }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.clear(screen.getByLabelText('What needs doing?')); await userEvent.type(screen.getByLabelText('What needs doing?'), 'Saved');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(resolveRefresh).toBeTypeOf('function'));
    await act(async () => { window.history.pushState(null, '', `/items/${itemIdB}`); window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(await screen.findByRole('heading', { name: 'Different item' })).toBeVisible();
    await act(async () => { resolveRefresh(json(401)); });
    expect(screen.getByRole('heading', { name: 'Different item' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Welcome back' })).not.toBeInTheDocument();
  });

  it('handles mutation 404 and 401, plus failed restore and undo with visible notices', async () => {
    const fake = installFakeServer(common({ [`GET ${path}`]: json(200, item({ archived: true }), { ETag: '"1"' }), [`PATCH ${path}`]: json(503) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await userEvent.click(await screen.findByRole('button', { name: 'Restore' }));
    expect(await screen.findByText('That didn’t work. Try again in a moment.')).toBeVisible();
    expect(screen.getByText(/This item stays here, and its history is still available\./)).toBeVisible();
    expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1);

    cleanup(); window.history.replaceState(null, '', `/items/${itemId}`);
    installFakeServer(common({ [`GET ${path}`]: json(200, item(), { ETag: '"1"' }), [`PATCH ${path}`]: (request) => JSON.parse(request.body).archived ? json(200, item({ archived: true })) : json(503) })); app();
    await chooseMore('Archive');
    const undo = await screen.findByRole('button', { name: 'Undo' });
    await userEvent.click(undo);
    expect(await screen.findByText('That didn’t work. Try again in a moment.')).toBeVisible();
    expect(screen.getByText(/This item stays here, and its history is still available\./)).toBeVisible();

    cleanup(); window.history.replaceState(null, '', `/items/${itemId}`);
    installFakeServer(common({ [`GET ${path}`]: json(404) })); app();
    await screen.findByRole('heading', { name: 'That item is gone' });
    cleanup(); window.history.replaceState(null, '', `/items/${itemId}`);
    installFakeServer(common({ [`GET ${path}`]: json(401) })); app();
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeVisible();
  });

  it('does not show the old subject name when the saved subject refresh fails', async () => {
    const other: Subject = { ...subject, id: 's-2', name: 'Car', type: 'vehicle' };
    installFakeServer(common({ [`GET ${base}/subjects`]: json(200, { items: [subject, other], nextCursor: null }), [`GET ${base}/subjects/s-2`]: json(200, other, { ETag: '"cached-s2"' }), [`GET ${base}/subjects/s-2?refresh`]: json(503), [`PATCH ${path}`]: (request) => json(200, item({ subjectId: JSON.parse(request.body).subjectId })) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.selectOptions(screen.getByLabelText('For'), 's-2');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Car')).toBeVisible();
    expect(screen.queryByText('Anna')).not.toBeInTheDocument();
  });

  it('does not show an old subject name when the subject refresh after a conflict fails', async () => {
    let reads = 0;
    const latest = item({ subjectId: 's-2' });
    installFakeServer(common({ [`GET ${path}`]: () => json(200, ++reads <= 2 ? item() : latest, { ETag: `"${reads}"` }), [`GET ${base}/subjects`]: json(200, { items: [subject, { ...subject, id: 's-2', name: 'Car' }], nextCursor: null }), [`GET ${base}/subjects/s-2`]: json(503), [`PATCH ${path}`]: json(412) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.clear(screen.getByLabelText('What needs doing?')); await userEvent.type(screen.getByLabelText('What needs doing?'), 'Mine');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Car', { selector: 'p' })).toBeVisible();
    expect(screen.queryByText('Anna', { selector: 'p' })).not.toBeInTheDocument();
  });

  it('updates the subject name in the detail header after changing subject', async () => {
    const other: Subject = { ...subject, id: 's-2', name: 'Car', type: 'vehicle' };
    const fake = installFakeServer(common({ [`GET ${base}/subjects`]: json(200, { items: [subject, other], nextCursor: null }), [`GET ${base}/subjects/s-2`]: json(200, other, { ETag: '"subject-2"' }), [`PATCH ${path}`]: (request) => json(200, item({ subjectId: JSON.parse(request.body).subjectId })) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.selectOptions(screen.getByLabelText('For'), 's-2');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Car')).toBeVisible();
    expect(requestsOf(fake.requests, 'GET', `${base}/subjects/s-2`).length).toBeGreaterThan(0);
  });

  it('edit-open refresh uses the actual archived subject name in the header and select', async () => {
    const archived: Subject = { ...subject, id: 's-2', name: 'Old household member', archived: true };
    let reads = 0;
    const refreshed = item({ subjectId: 's-2' });
    const fake = installFakeServer(common({ [`GET ${path}`]: () => json(200, ++reads === 1 ? item() : refreshed, { ETag: `"${reads}"` }), [`GET ${base}/subjects`]: json(200, { items: [], nextCursor: null }), [`GET ${base}/subjects/s-2`]: json(200, archived, { ETag: '"subject"' }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await screen.findByRole('heading', { name: 'Renew passport' });
    await chooseMore('Edit');
    expect(await screen.findByRole('option', { name: 'Old household member' })).toBeInTheDocument();
    expect(screen.getByLabelText('For')).toHaveValue('s-2');
    expect(screen.getByText('Old household member', { selector: 'p' })).toBeVisible();
    expect(requestsOf(fake.requests, 'GET', `${base}/subjects/s-2`).length).toBeGreaterThan(0);
  });

  it('changes and clears the responsible member with exact patch bodies', async () => {
    let current = item();
    const fake = installFakeServer(common({ [`GET ${path}`]: () => json(200, current, { ETag: '"open"' }), [`GET ${base}/members`]: members, [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: (request) => { const body = JSON.parse(request.body); current = { ...current, responsibleUserId: body.responsibleUserId }; return json(200, current); } }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.selectOptions(screen.getByLabelText("Who's looking after it"), 'u-2');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1));
    expect(JSON.parse(requestsOf(fake.requests, 'PATCH', path)[0]!.body)).toEqual({ responsibleUserId: 'u-2' });

    await chooseMore('Edit');
    const secondForm = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.selectOptions(screen.getByLabelText("Who's looking after it"), '');
    await userEvent.click(within(secondForm).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(2));
    expect(JSON.parse(requestsOf(fake.requests, 'PATCH', path)[1]!.body)).toEqual({ responsibleUserId: null });
  });

  it('shows an assigned member chooser in a single-member household and clears an unknown member', async () => {
    const unknownId = 'u-unknown';
    const fake = installFakeServer(common({ [`GET ${path}`]: json(200, item({ responsibleUserId: unknownId }), { ETag: '"one"' }), [`GET ${base}/members`]: json(200, { items: [ownerMember], nextCursor: null }), [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: (request) => json(200, item({ responsibleUserId: JSON.parse(request.body).responsibleUserId })) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    const select = screen.getByLabelText("Who's looking after it");
    expect(select).toHaveValue(unknownId);
    expect(within(select).getByRole('option', { name: 'Unknown member' })).toBeInTheDocument();
    await userEvent.selectOptions(select, '');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1));
    expect(JSON.parse(requestsOf(fake.requests, 'PATCH', path)[0]!.body)).toEqual({ responsibleUserId: null });
  });

  it('prefills edit values and patches only changed fields with the ETag from edit-open GET', async () => {
    let reads = 0;
    const fake = installFakeServer(common({
      [`GET ${path}`]: () => json(200, item(), { ETag: `"${++reads}"` }),
      [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }),
      [`PATCH ${path}`]: (request) => json(200, item({ title: JSON.parse(request.body).title }), { ETag: '"saved"' }),
    }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    expect(within(form).queryByRole('button', { name: 'Add a previous completion' })).not.toBeInTheDocument();
    expect(within(form).queryByLabelText('Last completed on')).not.toBeInTheDocument();
    expect(screen.getByLabelText('What needs doing?')).toHaveValue('Renew passport');
    expect(screen.getByLabelText('For')).toHaveValue('s-1');
    expect(screen.getByLabelText('When should this need attention?')).toHaveValue('2026-10-10');
    expect(screen.getByLabelText('Notes')).toHaveValue('Bring old passport');
    await userEvent.clear(screen.getByLabelText('What needs doing?'));
    await userEvent.type(screen.getByLabelText('What needs doing?'), 'Renew passport soon');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1));
    const patch = requestsOf(fake.requests, 'PATCH', path)[0]!;
    expect(JSON.parse(patch.body)).toEqual({ title: 'Renew passport soon' });
    expect(patch.headers.get('If-Match')).toBe('"2"');
    expect(await screen.findByText('Item updated.')).toBeVisible();
    await waitFor(() => expect(document.title).toBe('Renew passport soon — Tendo'));
  });

  it('blocks edited notes over 4000 code points without a PATCH and saves 4000 emoji', async () => {
    const fake = installFakeServer(common({
      [`GET ${path}`]: json(200, item(), { ETag: '"one"' }),
      [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }),
      [`PATCH ${path}`]: (request) => json(200, item({ notes: JSON.parse(request.body).notes }), { ETag: '"saved"' }),
    }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    const notes = within(form).getByLabelText('Notes');
    await userEvent.clear(notes);
    await userEvent.paste('😀'.repeat(4000) + 'x');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('These notes cannot be saved.');
    expect(notes).toHaveFocus();
    expect(notes).toHaveAttribute('aria-invalid', 'true');
    expect(notes.getAttribute('aria-describedby')).toBe(within(form).getByRole('alert').id);
    expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(0);
    await userEvent.clear(notes);
    await userEvent.paste('😀'.repeat(4000));
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1));
    expect(JSON.parse(requestsOf(fake.requests, 'PATCH', path)[0]!.body)).toEqual({ notes: '😀'.repeat(4000) });
  });

  it('keeps unchanged recurrence with server key order and sends only a title edit', async () => {
    const fixture = item({ recurrence: { intervalUnit: 'year', intervalValue: 2, mode: 'fixed' } });
    const fake = installFakeServer(common({ [`GET ${path}`]: json(200, fixture, { ETag: '"open"' }), [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: (request) => json(200, item({ title: JSON.parse(request.body).title, recurrence: fixture.recurrence })) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Edit item' })).not.toBeInTheDocument());
    expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(0);
    await chooseMore('Edit');
    const again = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.clear(screen.getByLabelText('What needs doing?')); await userEvent.type(screen.getByLabelText('What needs doing?'), 'New title');
    await userEvent.click(within(again).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1));
    expect(JSON.parse(requestsOf(fake.requests, 'PATCH', path)[0]!.body)).toEqual({ title: 'New title' });
  });

  it('sends a complete changed recurrence only, and sends null when Repeat is turned off', async () => {
    const fake = installFakeServer(common({ [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: json(200, item()) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.click(screen.getByRole('switch', { name: 'Count the next repeat from when I complete this' }));
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1));
    expect(JSON.parse(requestsOf(fake.requests, 'PATCH', path)[0]!.body)).toEqual({ recurrence: { intervalValue: 2, intervalUnit: 'year', mode: 'after_completion' } });
    cleanup(); window.history.replaceState(null, '', `/items/${itemId}`);
    const second = installFakeServer(common({ [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: json(200, item()) })); app();
    await chooseMore('Edit');
    const secondForm = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.click(screen.getByRole('switch', { name: 'Repeat' }));
    await userEvent.click(within(secondForm).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(second.requests, 'PATCH', path)).toHaveLength(1));
    expect(JSON.parse(requestsOf(second.requests, 'PATCH', path)[0]!.body)).toEqual({ recurrence: null });
  });

  it('sends null when the attention date and notes are cleared', async () => {
    const fake = installFakeServer(common({ [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: json(200, item()) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.clear(screen.getByLabelText('When should this need attention?'));
    await userEvent.clear(screen.getByLabelText('Notes'));
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1));
    expect(JSON.parse(requestsOf(fake.requests, 'PATCH', path)[0]!.body)).toEqual({ attentionOn: null, notes: null });
  });

  it('preserves exact whitespace-only notes edits through a conflict retry', async () => {
    let reads = 0; let writes = 0;
    const latest = item({ notes: 'Other notes' });
    const fake = installFakeServer(common({ [`GET ${path}`]: () => json(200, ++reads <= 2 ? item({ notes: 'Bring old passport' }) : latest, { ETag: `"${reads}"` }), [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: () => { writes++; return writes === 1 ? json(412) : json(200, latest); } }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    const notes = screen.getByLabelText('Notes'); await userEvent.clear(notes); await userEvent.type(notes, '  Bring old passport  ');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.getByLabelText('Notes')).toHaveValue('  Bring old passport  '));
    expect(screen.getByText('Latest saved notes: Other notes')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(2));
    expect(JSON.parse(requestsOf(fake.requests, 'PATCH', path)[1]!.body)).toEqual({ notes: '  Bring old passport  ' });
  });

  it('summarizes overlapping subject, date and notes conflicts in form order with empty-value fallbacks', async () => {
    let reads = 0;
    const other: Subject = { ...subject, id: 's-2', name: 'Petr' };
    const fresh: Subject = { ...subject, id: 's-3', name: 'Car', type: 'vehicle' };
    const latest = item({ title: 'Renamed elsewhere', subjectId: fresh.id, attentionOn: null, notes: null });
    installFakeServer(common({ [`GET ${path}`]: () => json(200, ++reads <= 2 ? item() : latest, { ETag: `"${reads}"` }), [`GET ${base}/subjects`]: json(200, { items: [subject, other], nextCursor: null }), [`GET ${base}/subjects/s-3`]: json(200, fresh, { ETag: '"fresh"' }), [`PATCH ${path}`]: json(412) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.selectOptions(screen.getByLabelText('For'), other.id);
    const date = screen.getByLabelText('When should this need attention?'); await userEvent.clear(date); await userEvent.type(date, '2027-01-01');
    const notes = screen.getByLabelText('Notes'); await userEvent.clear(notes); await userEvent.type(notes, 'Mine');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    const summary = (await screen.findByText('Someone else changed this item.')).parentElement!;
    expect([...summary.querySelectorAll('p')].map((line) => line.textContent)).toEqual([
      'Someone else changed this item.', 'Latest saved person or thing: Car', 'Latest saved attention date: No date', 'Latest saved notes: No notes',
    ]);
    expect(screen.getByLabelText('What needs doing?')).toHaveValue('Renamed elsewhere');
    expect(screen.getByLabelText('For')).toHaveValue(other.id);
  });

  it('shows latest recurrence mode during an overlapping mode-only conflict without auto-retrying', async () => {
    let reads = 0; let writes = 0;
    const original = item({ recurrence: { intervalUnit: 'year', intervalValue: 2, mode: 'fixed' } });
    const latest = item({ recurrence: { intervalUnit: 'year', intervalValue: 2, mode: 'fixed' } });
    const fake = installFakeServer(common({ [`GET ${path}`]: () => json(200, ++reads <= 2 ? original : latest, { ETag: `"${reads}"` }), [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: () => { writes++; return json(412); } }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.click(screen.getByRole('switch', { name: 'Count the next repeat from when I complete this' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Latest saved repeat setting: 2 years · Keeps the planned dates\./)).toBeVisible();
    expect(screen.getByRole('switch', { name: 'Count the next repeat from when I complete this' })).toBeChecked();
    expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1); expect(writes).toBe(1);
  });

  it('rebases an untouched assignee to the latest value and summarizes the change', async () => {
    let reads = 0; let writes = 0;
    const latest = item({ responsibleUserId: secondMember.userId });
    const fake = installFakeServer(common({ [`GET ${path}`]: () => json(200, ++reads <= 2 ? item() : latest, { ETag: `"${reads}"` }), [`GET ${base}/members`]: members, [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: () => ++writes === 1 ? json(412) : json(200, latest) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.clear(screen.getByLabelText('What needs doing?')); await userEvent.type(screen.getByLabelText('What needs doing?'), 'Mine');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(screen.queryByText(/Latest saved person looking after it:/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Who's looking after it")).toHaveValue('u-2');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(2));
    expect(JSON.parse(requestsOf(fake.requests, 'PATCH', path)[1]!.body)).toEqual({ title: 'Mine' });
  });

  it('keeps a changed assignee through conflict and resubmits it with the latest ETag', async () => {
    let reads = 0; let writes = 0;
    const original = item({ responsibleUserId: ownerMember.userId });
    const latest = item({ title: 'Other title', responsibleUserId: ownerMember.userId });
    const fake = installFakeServer(common({ [`GET ${path}`]: () => json(200, ++reads <= 2 ? original : latest, { ETag: `"${reads}"` }), [`GET ${base}/members`]: members, [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: () => ++writes === 1 ? json(412) : json(200, { ...latest, responsibleUserId: secondMember.userId }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.selectOptions(screen.getByLabelText("Who's looking after it"), secondMember.userId);
    await userEvent.clear(screen.getByLabelText('What needs doing?')); await userEvent.type(screen.getByLabelText('What needs doing?'), 'My title');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Latest saved person looking after it: anna')).toBeVisible();
    expect(screen.getByLabelText("Who's looking after it")).toHaveValue(secondMember.userId);
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(2));
    expect(JSON.parse(requestsOf(fake.requests, 'PATCH', path)[1]!.body)).toEqual({ title: 'My title', responsibleUserId: secondMember.userId });
    expect(requestsOf(fake.requests, 'PATCH', path)[1]!.headers.get('If-Match')).toBe('"3"');
  });

  it('rebases untouched fields after conflict and retains only the user title change', async () => {
    let reads = 0; let writes = 0;
    const latest = item({ title: 'Renew passport', notes: 'Changed note', attentionOn: '2027-02-02', recurrence: { intervalUnit: 'month', intervalValue: 3, mode: 'after_completion' } });
    const fake = installFakeServer(common({ [`GET ${path}`]: () => json(200, ++reads <= 2 ? item() : latest, { ETag: `"${reads}"` }), [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: () => { writes++; return writes === 1 ? json(412) : json(200, latest); } }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.clear(screen.getByLabelText('What needs doing?')); await userEvent.type(screen.getByLabelText('What needs doing?'), 'My title');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByLabelText('Notes')).toHaveValue('Changed note');
    expect(screen.getByLabelText('When should this need attention?')).toHaveValue('2027-02-02');
    expect(screen.getByRole('switch', { name: 'Count the next repeat from when I complete this' })).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(2));
    expect(JSON.parse(requestsOf(fake.requests, 'PATCH', path)[1]!.body)).toEqual({ title: 'My title' });
    expect(requestsOf(fake.requests, 'PATCH', path)[1]!.headers.get('If-Match')).toBe('"3"');
  });

  it('keeps edits after a 412 and retries with the newly fetched ETag', async () => {
    let reads = 0; let writes = 0;
    const latest = item({ title: 'Saved elsewhere' });
    const fake = installFakeServer(common({
      [`GET ${path}`]: () => json(200, ++reads <= 2 ? item() : latest, { ETag: `"${reads}"` }),
      [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }),
      [`PATCH ${path}`]: (request) => { writes++; return writes === 1 ? json(412) : json(200, item({ title: JSON.parse(request.body).title })); },
    }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    const titleInput = screen.getByLabelText('What needs doing?');
    await userEvent.clear(titleInput); await userEvent.type(titleInput, 'My unsaved title');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Someone else changed this item/)).toBeVisible();
    expect(screen.getByText('Latest saved title: Saved elsewhere')).toBeVisible();
    expect(screen.getByLabelText('What needs doing?')).toHaveValue('My unsaved title');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(2));
    expect(requestsOf(fake.requests, 'PATCH', path).map((request) => request.headers.get('If-Match'))).toEqual(['"2"', '"3"']);
    expect(await screen.findByText('Item updated.')).toBeVisible();
  });

  it('after conflict can select the original value and sends it against latest', async () => {
    let reads = 0; let writes = 0;
    const latest = item({ title: 'Other title' });
    const fake = installFakeServer(common({ [`GET ${path}`]: () => json(200, ++reads <= 2 ? item() : latest, { ETag: `"${reads}"` }), [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: (request) => { writes++; return writes === 1 ? json(412) : json(200, item({ title: JSON.parse(request.body).title })); } }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.clear(screen.getByLabelText('What needs doing?')); await userEvent.type(screen.getByLabelText('What needs doing?'), 'Mine');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    const title = screen.getByLabelText('What needs doing?'); await userEvent.clear(title); await userEvent.type(title, 'Renew passport');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(2));
    expect(JSON.parse(requestsOf(fake.requests, 'PATCH', path)[1]!.body)).toEqual({ title: 'Renew passport' });
  });

  it('rebased title can be changed back to latest and is omitted from PATCH', async () => {
    let reads = 0;
    const latest = item({ title: 'Other title' });
    const fake = installFakeServer(common({ [`GET ${path}`]: () => json(200, ++reads <= 2 ? item() : latest, { ETag: `"${reads}"` }), [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: () => json(412) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.clear(screen.getByLabelText('What needs doing?')); await userEvent.type(screen.getByLabelText('What needs doing?'), 'My title');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    const title = screen.getByLabelText('What needs doing?');
    await userEvent.clear(title); await userEvent.type(title, 'Other title');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Edit item' })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'More actions' })).toHaveFocus();
    expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1);
    expect(title).toHaveValue('Other title');
  });

  it('rebases overlapping title changes while displaying latest title and lets the user keep theirs', async () => {
    let reads = 0; let writes = 0;
    const latest = item({ title: 'Other title' });
    const fake = installFakeServer(common({ [`GET ${path}`]: () => json(200, ++reads <= 2 ? item() : latest, { ETag: `"${reads}"` }), [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: (request) => { writes++; return writes === 1 ? json(412) : json(200, item({ title: JSON.parse(request.body).title })); } }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.clear(screen.getByLabelText('What needs doing?')); await userEvent.type(screen.getByLabelText('What needs doing?'), 'My title');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Latest saved title: Other title')).toBeVisible();
    expect(screen.getByLabelText('What needs doing?')).toHaveValue('My title');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(2));
    expect(JSON.parse(requestsOf(fake.requests, 'PATCH', path)[1]!.body)).toEqual({ title: 'My title' });
  });

  it('shows edit hint with Repeat off and keeps recurrence fixture key order neutral', async () => {
    const fake = installFakeServer(common({ [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.click(screen.getByRole('switch', { name: 'Repeat' }));
    expect(screen.getByText(/Changes apply from the next time/)).toBeVisible();
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1));
    expect(JSON.parse(requestsOf(fake.requests, 'PATCH', path)[0]!.body)).toEqual({ recurrence: null });
  });

  it('announces politely while edit details are loading', async () => {
    let release!: (response: Response) => void;
    const subjectsPending = new Promise<Response>((resolve) => { release = resolve; });
    installFakeServer(common({ [`GET ${base}/subjects`]: () => subjectsPending }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const main = screen.getByRole('main');
    expect(within(main).getAllByRole('status').some((status) => status.textContent === 'Loading…')).toBe(true);
    expect(within(main).getByRole('button', { name: 'More actions' })).toHaveAttribute('aria-disabled', 'true');
    await act(async () => release(json(200, { items: [subject], nextCursor: null })));
    expect(await screen.findByRole('form', { name: 'Edit item' })).toBeVisible();
  });

  it('locks workflow and archive actions while edit subjects are loading', async () => {
    let release!: (response: Response) => void;
    const subjectsPending = new Promise<Response>((resolve) => { release = resolve; });
    const fake = installFakeServer(common({ [`GET ${base}/subjects`]: () => subjectsPending }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    await waitFor(() => expect(requestsOf(fake.requests, 'GET', `${base}/subjects`)).toHaveLength(1));
    const more = screen.getByRole('button', { name: 'More actions' });
    expect(more).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(more);
    expect(screen.queryByRole('group', { name: 'More actions' })).not.toBeInTheDocument();
    expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(0);
    await act(async () => release(json(200, { items: [subject], nextCursor: null })));
    expect(await screen.findByRole('form', { name: 'Edit item' })).toBeVisible();
  });

  it('hides loaded history during editing and restores it after cancel/save without refetching on cancel', async () => {
    const fake = installFakeServer(common({ [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`GET ${historyPath}`]: json(200, { items: [completion('kept-history', '2025-04-02')], nextCursor: null }), [`PATCH ${path}`]: (request) => json(200, item({ title: JSON.parse(request.body).title })) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    const historyHeading = () => screen.queryByRole('heading', { name: 'History' });
    expect(await screen.findByRole('heading', { name: 'History' })).toBeVisible();
    const historyEntry = await screen.findByText('Done Apr 2, 2025');
    expect(requestsOf(fake.requests, 'GET', historyPath)).toHaveLength(1);
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    expect(historyHeading()).not.toBeInTheDocument();
    expect(screen.queryByText('Done Apr 2, 2025')).not.toBeInTheDocument();
    await userEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('heading', { name: 'History' })).toBeVisible();
    expect(screen.getByText('Done Apr 2, 2025').textContent).toBe(historyEntry.textContent);
    expect(requestsOf(fake.requests, 'GET', historyPath)).toHaveLength(1);
    await chooseMore('Edit');
    const formAgain = await screen.findByRole('form', { name: 'Edit item' });
    expect(historyHeading()).not.toBeInTheDocument();
    await userEvent.clear(within(formAgain).getByLabelText('What needs doing?'));
    await userEvent.type(within(formAgain).getByLabelText('What needs doing?'), 'Edited title');
    await userEvent.click(within(formAgain).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('heading', { name: 'History' })).toBeVisible();
    expect(screen.getByText('Done Apr 2, 2025').textContent).toBe(historyEntry.textContent);
    expect(requestsOf(fake.requests, 'GET', historyPath)).toHaveLength(1);
  });

  it('returns focus to the More actions trigger on cancel and focuses the update notice after saving', async () => {
    installFakeServer(common({ [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: json(200, item({ title: 'Changed title' })) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit'); const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'More actions' })).toHaveFocus();
    await chooseMore('Edit'); const formAgain = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.clear(screen.getByLabelText('What needs doing?')); await userEvent.type(screen.getByLabelText('What needs doing?'), 'Changed title');
    await userEvent.click(within(formAgain).getByRole('button', { name: 'Save changes' }));
    const notice = await screen.findByText('Item updated.'); expect(notice).toHaveFocus();
  });

  it('does not patch responsibleUserId when members fail to load and only the title changes', async () => {
    const assigned = item({ responsibleUserId: secondMember.userId });
    const fake = installFakeServer(common({ [`GET ${path}`]: json(200, assigned, { ETag: '"assigned"' }), [`GET ${base}/members`]: json(503), [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: (request) => json(200, { ...assigned, title: JSON.parse(request.body).title }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    expect(screen.getByLabelText("Who's looking after it")).toHaveValue(secondMember.userId);
    expect(within(form).getByRole('option', { name: 'Unknown member' })).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('What needs doing?')); await userEvent.type(screen.getByLabelText('What needs doing?'), 'Changed title');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1));
    expect(JSON.parse(requestsOf(fake.requests, 'PATCH', path)[0]!.body)).toEqual({ title: 'Changed title' });
  });

  it('maps a responsible member 422 to a focused accessible field', async () => {
    installFakeServer(common({ [`GET ${base}/members`]: members, [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: json(422, { field: 'responsibleUserId', code: 'invalid_reference' }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    const select = screen.getByLabelText("Who's looking after it");
    await userEvent.selectOptions(select, 'u-2');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('That person is no longer in this household.');
    expect(select).toHaveFocus(); expect(select).toHaveAttribute('aria-invalid', 'true');
  });

  it('handles edit 401, 404, 422 and network failures without losing form values', async () => {
    const setup = (patch: Response) => { window.history.replaceState(null, '', `/items/${itemId}`); return installFakeServer(common({ [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: patch })); };
    setup(json(422, { field: 'title', code: 'invalid_length' })); app();
    await chooseMore('Edit'); let form = await screen.findByRole('form', { name: 'Edit item' });
    const title = screen.getByLabelText('What needs doing?'); await userEvent.clear(title); await userEvent.type(title, 'x');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('The title needs to be 1 to 200 characters long.'); expect(title).toHaveFocus(); expect(title).toHaveValue('x');
    cleanup(); setup(json(503)); app(); await chooseMore('Edit'); form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.clear(screen.getByLabelText('What needs doing?')); await userEvent.type(screen.getByLabelText('What needs doing?'), 'Kept'); await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('Couldn’t save that'); expect(screen.getByLabelText('What needs doing?')).toHaveValue('Kept');
    cleanup(); setup(json(404)); app(); await chooseMore('Edit'); form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.clear(screen.getByLabelText('What needs doing?')); await userEvent.type(screen.getByLabelText('What needs doing?'), 'Gone'); await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('heading', { name: 'That item is gone' })).toBeVisible();
    cleanup(); setup(json(401)); app(); await chooseMore('Edit'); form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.clear(screen.getByLabelText('What needs doing?')); await userEvent.type(screen.getByLabelText('What needs doing?'), 'Signed out'); await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeVisible();
  });

  it('disables edit controls for the duration of a pending PATCH', async () => {
    let release!: (response: Response) => void;
    const pendingPatch = new Promise<Response>((resolve) => { release = resolve; });
    installFakeServer(common({ [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: () => pendingPatch }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    const form = await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.clear(screen.getByLabelText('What needs doing?')); await userEvent.type(screen.getByLabelText('What needs doing?'), 'Changed title');
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }));
    expect(screen.getByLabelText('What needs doing?')).toBeDisabled();
    expect(screen.getByLabelText('For')).toBeDisabled();
    expect(screen.getByLabelText('When should this need attention?')).toBeDisabled();
    expect(screen.getByRole('switch', { name: 'Repeat' })).toBeDisabled();
    expect(screen.getByRole('switch', { name: 'Count the next repeat from when I complete this' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Hide notes' })).toBeDisabled();
    expect(screen.getByLabelText('Notes')).toBeDisabled();
    await act(async () => release(json(200, item())));
  });

  it('releases the edit lock after edit-open GET failure', async () => {
    let itemReads = 0;
    const fake = installFakeServer(common({ [`GET ${path}`]: () => json(++itemReads === 2 ? 503 : 200, item(), { ETag: '"item"' }), [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Edit');
    await screen.findByText('That didn’t work. Try again in a moment.');
    await chooseMore('Edit');
    await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.click(screen.getByRole('dialog').querySelector('header button[aria-label="Close"]')!);
    await chooseMore('Start');
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1));
  });

  it('releases the mutation lock after workflow 412 reload', async () => {
    let itemReads = 0; let writes = 0;
    const fake = installFakeServer(common({ [`GET ${path}`]: () => json(200, item(), { ETag: `"${++itemReads}"` }), [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: () => ++writes === 1 ? json(412) : json(200, item({ workflowState: 'in_progress' })) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Start');
    await screen.findByText('That changed just now. Here is the latest.');
    await chooseMore('Start');
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(2));
  });

  it('keeps edit session across an in-place language switch and releases patch lock after the locale change', async () => {
    const setterRef: LocaleSetterRef = { current: null };
    let release!: (response: Response) => void;
    const pendingPatch = new Promise<Response>((resolve) => { release = resolve; });
    let writes = 0;
    const fake = installFakeServer(common({ [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }), [`PATCH ${path}`]: (request) => ++writes === 1 ? pendingPatch : json(200, item({ title: JSON.parse(request.body).title })) }));
    window.history.replaceState(null, '', `/items/${itemId}`); appWithLocale(setterRef);
    await chooseMore('Edit');
    await screen.findByRole('form', { name: 'Edit item' });
    await userEvent.clear(screen.getByLabelText('What needs doing?')); await userEvent.type(screen.getByLabelText('What needs doing?'), 'Draft title');
    await act(async () => { setterRef.current?.('cs'); });
    expect(await screen.findByRole('form', { name: 'Upravit položku' })).toBeVisible();
    expect(screen.getByLabelText('Název položky')).toHaveValue('Draft title');
    await userEvent.click(screen.getByRole('button', { name: 'Uložit změny' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(1));
    await act(async () => release(json(200, item({ title: 'Draft title' }))));
    await screen.findByText('Změny byly uloženy.');
    expect(screen.getByText('Změny byly uloženy.')).toHaveFocus();
    await chooseMore('Upravit', 'Další akce');
    const secondForm = await screen.findByRole('form', { name: 'Upravit položku' });
    await userEvent.clear(screen.getByLabelText('Název položky')); await userEvent.type(screen.getByLabelText('Název položky'), 'Second changed title');
    await userEvent.click(within(secondForm).getByRole('button', { name: 'Uložit změny' }));
    await waitFor(() => expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(2));
    expect(JSON.parse(requestsOf(fake.requests, 'PATCH', path)[1]!.body)).toEqual({ title: 'Second changed title' });
  });

  it('does not patch unchanged values and offers Edit in Czech', async () => {
    localStorage.setItem('tendo.locale', 'cs');
    const fake = installFakeServer(common({ [`GET ${base}/subjects`]: json(200, { items: [subject], nextCursor: null }) }));
    window.history.replaceState(null, '', `/items/${itemId}`); app();
    await chooseMore('Upravit', 'Další akce');
    const form = await screen.findByRole('form', { name: 'Upravit položku' });
    expect(screen.getByRole('button', { name: 'Uložit změny' })).toBeVisible();
    await userEvent.click(within(form).getByRole('button', { name: 'Uložit změny' }));
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Upravit položku' })).not.toBeInTheDocument());
    expect(requestsOf(fake.requests, 'PATCH', path)).toHaveLength(0);
  });

  it('renders Czech copy and browser Back returns home', async () => {
    localStorage.setItem('tendo.locale', 'cs');
    installFakeServer(common({ [`GET ${base}/items`]: json(200, { items: [item()], nextCursor: null }) })); app();
    await userEvent.click(await screen.findByRole('link', { name: 'Otevřít položku Renew passport' }));
    expect(await screen.findByRole('heading', { name: 'Renew passport' })).toBeVisible();
    const lastDone = document.querySelector('[data-item-fact="lastDone"]')!;
    expect(lastDone.querySelector('dt')).toHaveTextContent('Naposledy dokončeno');
    const lastDoneValue = lastDone.querySelector('dd')!;
    expect(lastDoneValue).toHaveTextContent('10. 10. 2025');
    expect(lastDoneValue).toBeVisible();
    window.history.back(); await waitFor(() => expect(window.location.pathname).toBe('/'));
    expect(await screen.findByRole('heading', { name: 'Přehled' })).toBeVisible();
  });
});
