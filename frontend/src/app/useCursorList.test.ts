import { act, renderHook, waitFor } from '@testing-library/react';
import type { MouseEvent } from 'react';
import { onlineManager } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHookInProvider, withClient } from '../test/queryWrapper';
import { useCursorList, type PageResult } from './useCursorList';

type Row = { id: string };
const rows = (...ids: string[]): Row[] => ids.map((id) => ({ id }));
/** A pager click: the list reads only which control was pressed. */
const click = () => ({ currentTarget: document.body }) as unknown as MouseEvent<HTMLButtonElement>;

/**
 * A server whose pages are read from a mutable table keyed by cursor (`''` is the first page), so a test can delete
 * rows between reads exactly the way another request would.
 */
function pagedServer(pages: Record<string, PageResult<Row>>) {
  const asked: (string | undefined)[] = [];
  const load = vi.fn(async (cursor?: string) => {
    asked.push(cursor);
    return pages[cursor ?? ''] ?? { kind: 'error' as const };
  });
  return { pages, asked, load };
}

/** The list reads its pages through the signed-in query client, as every screen does. */
function renderList(load: (cursor: string | undefined, signal: AbortSignal) => Promise<PageResult<Row>>) {
  return renderHook(() => useCursorList<Row>({ queryKey: ['test', 'list'], load, onSignedOut: vi.fn(), keyOf: (row) => row.id }), {
    ...withClient,
  });
}

/** Opens the list and walks forward to the third page: first → c2 → c3. */
async function onThirdPage(server: ReturnType<typeof pagedServer>) {
  const view = renderList(server.load);
  await waitFor(() => expect(view.result.current.items).toEqual(rows('a')));
  act(() => { view.result.current.next(click()); });
  await waitFor(() => expect(view.result.current.items).toEqual(rows('b')));
  act(() => { view.result.current.next(click()); });
  await waitFor(() => expect(view.result.current.items).toEqual(rows('c')));
  expect(view.result.current.stack).toEqual(['', 'c2']);
  server.asked.length = 0;
  return view;
}

describe('useCursorList quiet reload', () => {
  it('steps back to the previous page when the reloaded later page has no rows left', async () => {
    const server = pagedServer({
      '': { kind: 'ok', items: rows('a'), nextCursor: 'c2' },
      c2: { kind: 'ok', items: rows('b'), nextCursor: 'c3' },
      c3: { kind: 'ok', items: rows('c'), nextCursor: null },
    });
    const view = await onThirdPage(server);

    // The only row on the third page went away (deleted, removed, left) — the server now ends the list on page two.
    server.pages.c2 = { kind: 'ok', items: rows('b'), nextCursor: null };
    server.pages.c3 = { kind: 'ok', items: [], nextCursor: null };
    act(() => { view.result.current.reload(); });

    await waitFor(() => expect(view.result.current.items).toEqual(rows('b')));
    expect(view.result.current.stack).toEqual(['']);
    expect(view.result.current.nextCursor).toBeNull();
    expect(view.result.current.busy).toBe(false);
    expect(view.result.current.state).toBe('ready');
    expect(server.asked).toEqual(['c3', 'c2']);
  });

  it('keeps stepping back past every emptied page, down to the first page', async () => {
    const server = pagedServer({
      '': { kind: 'ok', items: rows('a'), nextCursor: 'c2' },
      c2: { kind: 'ok', items: rows('b'), nextCursor: 'c3' },
      c3: { kind: 'ok', items: rows('c'), nextCursor: null },
    });
    const view = await onThirdPage(server);

    server.pages[''] = { kind: 'ok', items: rows('a'), nextCursor: null };
    server.pages.c2 = { kind: 'ok', items: [], nextCursor: null };
    server.pages.c3 = { kind: 'ok', items: [], nextCursor: null };
    act(() => { view.result.current.reload(); });

    await waitFor(() => expect(view.result.current.items).toEqual(rows('a')));
    expect(view.result.current.stack).toEqual([]);
    expect(server.asked).toEqual(['c3', 'c2', undefined]);
  });

  it('shows an empty first page as it is, without reading anything else', async () => {
    const server = pagedServer({ '': { kind: 'ok', items: rows('a'), nextCursor: null } });
    const view = renderList(server.load);
    await waitFor(() => expect(view.result.current.items).toEqual(rows('a')));
    server.asked.length = 0;

    server.pages[''] = { kind: 'ok', items: [], nextCursor: null };
    act(() => { view.result.current.reload(); });

    await waitFor(() => expect(view.result.current.items).toEqual([]));
    expect(view.result.current.stack).toEqual([]);
    expect(view.result.current.state).toBe('ready');
    expect(server.asked).toEqual([undefined]);
  });

  it('keeps an emptied later page that still leads on, rather than skipping rows after it', async () => {
    const server = pagedServer({
      '': { kind: 'ok', items: rows('a'), nextCursor: 'c2' },
      c2: { kind: 'ok', items: rows('b'), nextCursor: 'c3' },
      c3: { kind: 'ok', items: rows('c'), nextCursor: null },
    });
    const view = await onThirdPage(server);

    // A page that is empty but says more rows follow is not the end of the list; the reader pages on from there.
    server.pages.c3 = { kind: 'ok', items: [], nextCursor: 'c4' };
    act(() => { view.result.current.reload(); });

    await waitFor(() => expect(view.result.current.nextCursor).toBe('c4'));
    expect(view.result.current.items).toEqual([]);
    expect(view.result.current.stack).toEqual(['', 'c2']);
    expect(server.asked).toEqual(['c3']);
  });

  it('offers the earlier page again when stepping back to it fails, and keeps the screen ready', async () => {
    const server = pagedServer({
      '': { kind: 'ok', items: rows('a'), nextCursor: 'c2' },
      c2: { kind: 'ok', items: rows('b'), nextCursor: 'c3' },
      c3: { kind: 'ok', items: rows('c'), nextCursor: null },
    });
    const view = await onThirdPage(server);

    server.pages.c3 = { kind: 'ok', items: [], nextCursor: null };
    server.pages.c2 = { kind: 'error' };
    act(() => { view.result.current.reload(); });

    await waitFor(() => expect(view.result.current.pageFailure).toMatchObject({ cursor: 'c2', stack: [''] }));
    expect(view.result.current.state).toBe('ready');
    expect(view.result.current.busy).toBe(false);

    server.pages.c2 = { kind: 'ok', items: rows('b'), nextCursor: null };
    act(() => { view.result.current.retryPage(); });
    await waitFor(() => expect(view.result.current.items).toEqual(rows('b')));
    expect(view.result.current.stack).toEqual(['']);
    expect(view.result.current.pageFailure).toBeNull();
  });

  it('still steps back when the reader retries a reload that failed and the page has emptied meanwhile', async () => {
    const server = pagedServer({
      '': { kind: 'ok', items: rows('a'), nextCursor: 'c2' },
      c2: { kind: 'ok', items: rows('b'), nextCursor: 'c3' },
      c3: { kind: 'ok', items: rows('c'), nextCursor: null },
    });
    const view = await onThirdPage(server);

    server.pages.c3 = { kind: 'error' };
    act(() => { view.result.current.reload(); });
    await waitFor(() => expect(view.result.current.pageFailure).not.toBeNull());

    server.pages.c2 = { kind: 'ok', items: rows('b'), nextCursor: null };
    server.pages.c3 = { kind: 'ok', items: [], nextCursor: null };
    act(() => { view.result.current.retryPage(); });

    await waitFor(() => expect(view.result.current.items).toEqual(rows('b')));
    expect(view.result.current.stack).toEqual(['']);
    expect(view.result.current.pageFailure).toBeNull();
    expect(server.asked).toEqual(['c3', 'c3', 'c2']);
  });

  it('shows the empty page a reader retries after a failed pager click, without stepping back', async () => {
    const server = pagedServer({
      '': { kind: 'ok', items: rows('a'), nextCursor: 'c2' },
      c2: { kind: 'error' },
    });
    const view = renderList(server.load);
    await waitFor(() => expect(view.result.current.items).toEqual(rows('a')));
    act(() => { view.result.current.next(click()); });
    await waitFor(() => expect(view.result.current.pageFailure).not.toBeNull());
    server.asked.length = 0;

    server.pages.c2 = { kind: 'ok', items: [], nextCursor: null };
    act(() => { view.result.current.retryPage(); });

    await waitFor(() => expect(view.result.current.stack).toEqual(['']));
    expect(view.result.current.items).toEqual([]);
    expect(server.asked).toEqual(['c2']);
  });

  it('never steps back on a pager click that lands on an empty page', async () => {
    const server = pagedServer({
      '': { kind: 'ok', items: rows('a'), nextCursor: 'c2' },
      c2: { kind: 'ok', items: [], nextCursor: null },
    });
    const view = renderList(server.load);
    await waitFor(() => expect(view.result.current.items).toEqual(rows('a')));
    server.asked.length = 0;

    // Paging is the reader's own step: it shows the page asked for, even when it is empty.
    act(() => { view.result.current.next(click()); });
    await waitFor(() => expect(view.result.current.stack).toEqual(['']));
    expect(view.result.current.items).toEqual([]);
    expect(server.asked).toEqual(['c2']);
  });
});

describe('useCursorList cancellation', () => {
  it('aborts a page still on its way when the screen unmounts, and drops its late answer', async () => {
    const signals: AbortSignal[] = [];
    let answer!: (page: PageResult<Row>) => void;
    const load = vi.fn((cursor: string | undefined, signal: AbortSignal) => {
      signals.push(signal);
      if (cursor === undefined) return Promise.resolve<PageResult<Row>>({ kind: 'ok', items: rows('a'), nextCursor: 'c2' });
      return new Promise<PageResult<Row>>((resolve) => { answer = resolve; });
    });
    const view = renderHookInProvider(() => useCursorList<Row>({ queryKey: ['test', 'list'], load, onSignedOut: vi.fn(), keyOf: (row) => row.id }));
    await waitFor(() => expect(view.result.current.items).toEqual(rows('a')));
    act(() => { view.result.current.next(click()); });
    await waitFor(() => expect(signals).toHaveLength(2));

    view.unmount();

    expect(signals[1].aborted).toBe(true);
    // The late answer arrives after the screen is gone; nothing may write to the unmounted list.
    await act(async () => { answer({ kind: 'ok', items: rows('b'), nextCursor: null }); });
    expect(view.result.current.items).toEqual(rows('a'));
  });

  it('aborts a page still on its way when a quiet reload starts, so the old read cannot land after the new one', async () => {
    const signals: AbortSignal[] = [];
    const pending: ((page: PageResult<Row>) => void)[] = [];
    const load = vi.fn((cursor: string | undefined, signal: AbortSignal) => {
      signals.push(signal);
      if (cursor === undefined && signals.length === 1) return Promise.resolve<PageResult<Row>>({ kind: 'ok', items: rows('a'), nextCursor: 'c2' });
      return new Promise<PageResult<Row>>((resolve) => { pending.push(resolve); });
    });
    const view = renderList(load);
    await waitFor(() => expect(view.result.current.items).toEqual(rows('a')));
    act(() => { view.result.current.next(click()); });
    await waitFor(() => expect(signals).toHaveLength(2));

    act(() => { view.result.current.reload(); });
    await waitFor(() => expect(signals).toHaveLength(3));

    expect(signals[1].aborted).toBe(true);
    expect(signals[2].aborted).toBe(false);
    // The superseded page answers late: it must not overwrite the reload that replaced it.
    await act(async () => { pending[0]({ kind: 'ok', items: rows('stale'), nextCursor: null }); });
    await act(async () => { pending[1]({ kind: 'ok', items: rows('a'), nextCursor: 'c2' }); });
    await waitFor(() => expect(view.result.current.items).toEqual(rows('a')));
    expect(view.result.current.busy).toBe(false);
  });

  it('turns a non-cancel throw from load into the retryable error, with busy cleared', async () => {
    const load = vi.fn(async (cursor?: string) => {
      if (cursor === undefined) return { kind: 'ok' as const, items: rows('a'), nextCursor: 'c2' };
      throw new TypeError('network down');
    });
    const view = renderList(load);
    await waitFor(() => expect(view.result.current.items).toEqual(rows('a')));

    act(() => { view.result.current.next(click()); });

    await waitFor(() => expect(view.result.current.pageFailure).not.toBeNull());
    expect(view.result.current.busy).toBe(false);
    expect(view.result.current.state).toBe('ready');
    expect(view.result.current.items).toEqual(rows('a'));
  });

  it('turns a first-page throw from load into the error state, not a permanent loading state', async () => {
    const load = vi.fn(async () => { throw new TypeError('network down'); });
    const view = renderList(load);

    await waitFor(() => expect(view.result.current.state).toBe('error'));
    expect(view.result.current.busy).toBe(false);
  });
});

describe('useCursorList offline reads', () => {
  afterEach(() => { onlineManager.setOnline(true); });

  it('surfaces an error and offers Try again when the first read is attempted offline, instead of waiting forever', async () => {
    // The browser reports offline and the request cannot be sent: the list must not wait for a connection that is
    // not coming, the way a paused query would. The reader sees the error and can try again.
    onlineManager.setOnline(false);
    const load = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    const view = renderList(load);

    await waitFor(() => expect(view.result.current.state).toBe('error'));
    expect(view.result.current.busy).toBe(false);
  });
});

describe('useCursorList scope isolation', () => {
  it('aborts the first read of a scope that ends, never shows its late answer, and shows the rows of the new scope', async () => {
    const signals: { scope: string; signal: AbortSignal }[] = [];
    const pending: Record<string, (page: PageResult<Row>) => void> = {};
    const load = vi.fn((_cursor: string | undefined, signal: AbortSignal) => {
      const scope = signals.length === 0 ? 'house-a' : 'house-b';
      signals.push({ scope, signal });
      return new Promise<PageResult<Row>>((resolve) => { pending[scope] = resolve; });
    });
    const view = renderHook(({ queryKey }) => useCursorList<Row>({ queryKey, load, onSignedOut: vi.fn(), keyOf: (row) => row.id }), {
      initialProps: { queryKey: ['account', 'me', 'household', 'house-a', 'accounts'] as readonly unknown[] },
      ...withClient,
    });
    await waitFor(() => expect(signals).toHaveLength(1));

    // The reader switches household while house-a's first page is still on its way.
    view.rerender({ queryKey: ['account', 'me', 'household', 'house-b', 'accounts'] });
    await waitFor(() => expect(signals).toHaveLength(2));
    expect(signals[0].signal.aborted, 'the superseded scope read is aborted').toBe(true);
    expect(signals[1].signal.aborted).toBe(false);

    // house-a's answer arrives late: it must not show under house-b.
    await act(async () => { pending['house-a']({ kind: 'ok', items: rows('stale-a'), nextCursor: null }); });
    expect(view.result.current.items).toEqual([]);

    await act(async () => { pending['house-b']({ kind: 'ok', items: rows('b1'), nextCursor: null }); });
    await waitFor(() => expect(view.result.current.items).toEqual(rows('b1')));
    expect(view.result.current.state).toBe('ready');
  });
});
