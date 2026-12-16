import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderHookInProvider, withClient } from '../test/queryWrapper';
import { useShowMoreList, type ShowMorePage } from './useShowMoreList';

type Failed = { kind: 'unavailable' };
type Answer = ShowMorePage<string, Failed>;

/** A reader whose every call waits until the test answers it, in any order. */
function heldReader() {
  const calls: { cursor?: string; answer: (page: Answer) => void }[] = [];
  const read = (cursor?: string) => new Promise<Answer>((resolve) => { calls.push({ cursor, answer: resolve }); });
  return { calls, read };
}
const ok = (items: string[], nextCursor: string | null = null): Answer => ({ kind: 'ok', items, nextCursor });

function renderList(reader: ReturnType<typeof heldReader>) {
  return renderHook(() => useShowMoreList<string, Failed>({
    queryKey: ['test', 'list'], read: reader.read, handOff: () => false,
  }), withClient);
}

describe('useShowMoreList', () => {
  it('never appends an older Show more page under a first page read again meanwhile', async () => {
    const reader = heldReader();
    const { result } = renderList(reader);
    await act(async () => { reader.calls[0].answer(ok(['b1', 'b2'], 'after-b2')); });
    await waitFor(() => expect(result.current.items).toEqual(['b1', 'b2']));

    // A reload starts, and Show more is pressed before its first page arrives: it names the old cursor, so it is not sent.
    act(() => result.current.reload());
    await waitFor(() => expect(reader.calls).toHaveLength(2));
    act(() => { result.current.loadMore(); });
    expect(reader.calls).toHaveLength(2);

    // The new first page has one new row and only the first old one, so the old page 2 would leave a gap.
    await act(async () => { reader.calls[1].answer(ok(['a1', 'b1'], 'after-b1')); });
    await waitFor(() => expect(result.current.items).toEqual(['a1', 'b1']));
    expect(result.current.nextCursor).toBe('after-b1');
  });

  it('appends Show more when nothing was read again meanwhile', async () => {
    const reader = heldReader();
    const { result } = renderList(reader);
    await act(async () => { reader.calls[0].answer(ok(['b1'], 'after-b1')); });
    await waitFor(() => expect(result.current.items).toEqual(['b1']));
    let more!: Promise<void>;
    act(() => { more = result.current.loadMore(); });
    await waitFor(() => expect(reader.calls).toHaveLength(2));
    await act(async () => { reader.calls[1].answer(ok(['b2'])); await more; });
    await waitFor(() => expect(result.current.items).toEqual(['b1', 'b2']));
    expect(result.current.nextCursor).toBeNull();
  });
});

describe('useShowMoreList cancellation', () => {
  /** Every read's signal, in order, next to the answer the test gives it. */
  function signalReader() {
    const calls: { cursor?: string; signal: AbortSignal; answer: (page: Answer) => void }[] = [];
    const read = (cursor: string | undefined, signal: AbortSignal) => new Promise<Answer>((resolve) => {
      calls.push({ cursor, signal, answer: resolve });
    });
    return { calls, read };
  }

  it('aborts a Show more still on its way when the screen unmounts, and drops its late answer', async () => {
    const reader = signalReader();
    const { result, unmount } = renderHookInProvider(() => useShowMoreList<string, Failed>({
      queryKey: ['test', 'list'], read: reader.read, handOff: () => false,
    }));
    await act(async () => { reader.calls[0].answer(ok(['b1'], 'after-b1')); });
    await waitFor(() => expect(result.current.items).toEqual(['b1']));
    let more!: Promise<void>;
    act(() => { more = result.current.loadMore(); });
    await waitFor(() => expect(reader.calls).toHaveLength(2));

    unmount();

    expect(reader.calls[1].signal.aborted).toBe(true);
    await act(async () => { reader.calls[1].answer(ok(['b2'])); await more; });
  });

  it('aborts a Show more still on its way when a reload starts, and reads the first page with a live signal', async () => {
    const reader = signalReader();
    const { result } = renderHook(() => useShowMoreList<string, Failed>({
      queryKey: ['test', 'list'], read: reader.read, handOff: () => false,
    }), withClient);
    await act(async () => { reader.calls[0].answer(ok(['b1'], 'after-b1')); });
    await waitFor(() => expect(result.current.items).toEqual(['b1']));
    act(() => { void result.current.loadMore(); });
    await waitFor(() => expect(reader.calls).toHaveLength(2));

    act(() => result.current.reload());
    await waitFor(() => expect(reader.calls).toHaveLength(3));

    expect(reader.calls[1].signal.aborted).toBe(true);
    expect(reader.calls[2].signal.aborted).toBe(false);
    // The superseded page answers late: it never lands, and the reload's first page is what the list shows.
    await act(async () => { reader.calls[1].answer(ok(['b2'])); });
    await act(async () => { reader.calls[2].answer(ok(['a1'])); });
    await waitFor(() => expect(result.current.items).toEqual(['a1']));
    expect(result.current.nextCursor).toBeNull();
  });

  it('never hands off a read that a reload cancelled, even when its late answer is a hand-off', async () => {
    const reader = signalReader();
    const handOff = vi.fn(() => true);
    const { result } = renderHook(() => useShowMoreList<string, Failed>({
      queryKey: ['test', 'list'], read: reader.read, handOff,
    }), withClient);
    await act(async () => { reader.calls[0].answer(ok(['b1'], 'c1')); });
    await waitFor(() => expect(result.current.items).toEqual(['b1']));

    act(() => result.current.reload());
    await waitFor(() => expect(reader.calls).toHaveLength(2));
    act(() => result.current.reload());
    await waitFor(() => expect(reader.calls).toHaveLength(3));
    expect(reader.calls[1].signal.aborted).toBe(true);

    // The cancelled read answers with a hand-off kind; the list must not offer it to the screen.
    await act(async () => { reader.calls[1].answer({ kind: 'unavailable' }); });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(handOff).not.toHaveBeenCalled();
  });
});

describe('useShowMoreList changes during Show more', () => {
  it('keeps a row removed while Show more is on its way removed when the next page lands', async () => {
    const reader = heldReader();
    const { result } = renderList(reader);
    await act(async () => { reader.calls[0].answer(ok(['b1', 'b2'], 'after-b2')); });
    await waitFor(() => expect(result.current.items).toEqual(['b1', 'b2']));

    act(() => { void result.current.loadMore(); });
    await waitFor(() => expect(reader.calls).toHaveLength(2));
    // The reader revokes b1 meanwhile; the server answered, so the row leaves at once.
    act(() => result.current.remove((item) => item !== 'b1'));
    await waitFor(() => expect(result.current.items).toEqual(['b2']));

    // The Show more on its way was cancelled by the removal: its late page (which still carries b1) never lands,
    // and the cursor stays, so the next Show more asks for the page after the rows the reader kept.
    await act(async () => { reader.calls[1].answer(ok(['b1', 'b3'], null)); });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.items).toEqual(['b2']);
    expect(result.current.nextCursor).toBe('after-b2');
  });

  it('still lands the fresh first page of a reload when a row is removed while that reload is on its way', async () => {
    const reader = heldReader();
    const { result } = renderList(reader);
    await act(async () => { reader.calls[0].answer(ok(['b1', 'b2'], 'after-b2')); });
    await waitFor(() => expect(result.current.items).toEqual(['b1', 'b2']));

    act(() => result.current.reload());
    await waitFor(() => expect(reader.calls).toHaveLength(2));
    // The reader revokes b2 while the reload is still reading the first page.
    act(() => result.current.remove((item) => item !== 'b2'));
    await waitFor(() => expect(result.current.items).toEqual(['b1']));

    // The reload was cancelled by the removal, so it must be read again; that fresh first page is what lands.
    await waitFor(() => expect(reader.calls).toHaveLength(3));
    expect(reader.calls[2].cursor).toBeUndefined();
    await act(async () => { reader.calls[2].answer(ok(['a1', 'b1'], 'after-b1')); });
    await waitFor(() => expect(result.current.items).toEqual(['a1', 'b1']));
    expect(result.current.nextCursor).toBe('after-b1');
  });

  it('keeps the list cleared while Show more is on its way, and reads it again to match the server', async () => {
    const reader = heldReader();
    const { result } = renderList(reader);
    await act(async () => { reader.calls[0].answer(ok(['b1'], 'after-b1')); });
    await waitFor(() => expect(result.current.items).toEqual(['b1']));

    act(() => { void result.current.loadMore(); });
    await waitFor(() => expect(reader.calls).toHaveLength(2));
    act(() => result.current.cleared());
    await waitFor(() => expect(reader.calls).toHaveLength(3));

    await act(async () => { reader.calls[1].answer(ok(['b2'])); });
    expect(result.current.items).toEqual([]);
    await act(async () => { reader.calls[2].answer(ok([])); });
    await waitFor(() => expect(result.current.state).toBe('ready'));
    expect(result.current.items).toEqual([]);
  });

  it('sends one Show more when a second press comes before the screen re-renders', async () => {
    const reader = heldReader();
    const { result } = renderList(reader);
    await act(async () => { reader.calls[0].answer(ok(['b1'], 'after-b1')); });
    await waitFor(() => expect(result.current.items).toEqual(['b1']));

    // Two presses before the screen re-renders: the second must not cancel and re-request the page.
    act(() => { void result.current.loadMore(); void result.current.loadMore(); });
    await waitFor(() => expect(reader.calls).toHaveLength(2));
    expect(reader.calls).toHaveLength(2);
    await act(async () => { reader.calls[1].answer(ok(['b2'])); });
    await waitFor(() => expect(result.current.items).toEqual(['b1', 'b2']));
  });

  it('does not send a Show more while the first page is read again', async () => {
    const reader = heldReader();
    const { result } = renderList(reader);
    await act(async () => { reader.calls[0].answer(ok(['b1'], 'after-b1')); });
    await waitFor(() => expect(result.current.items).toEqual(['b1']));

    act(() => result.current.reload());
    await waitFor(() => expect(reader.calls).toHaveLength(2));
    act(() => { void result.current.loadMore(); });
    expect(reader.calls).toHaveLength(2);
  });
});

describe('useShowMoreList failed reads', () => {
  it('keeps the rows and offers Show more again when the next page throws, rather than leaving Show more stuck loading', async () => {
    let calls = 0;
    const read = vi.fn(async (cursor?: string) => {
      calls += 1;
      if (cursor === undefined) return ok(['b1'], 'after-b1');
      throw new TypeError('network down');
    });
    const { result } = renderHook(() => useShowMoreList<string, Failed>({
      queryKey: ['test', 'list'], read, handOff: () => false,
    }), withClient);
    await waitFor(() => expect(result.current.items).toEqual(['b1']));

    await act(async () => { await result.current.loadMore(); });

    expect(calls).toBe(2);
    expect(result.current.items).toEqual(['b1']);
    await waitFor(() => expect(result.current.moreFailed).toBe(true));
    expect(result.current.loadingMore).toBe(false);
  });

  it('keeps a failed Show more as a Show more failure while a reload that follows it is on its way', async () => {
    const reader = heldReader();
    const { result } = renderList(reader);
    await act(async () => { reader.calls[0].answer(ok(['b1'], 'after-b1')); });
    await waitFor(() => expect(result.current.items).toEqual(['b1']));

    act(() => { void result.current.loadMore(); });
    await waitFor(() => expect(reader.calls).toHaveLength(2));
    await act(async () => { reader.calls[1].answer({ kind: 'unavailable' }); });
    await waitFor(() => expect(result.current.moreFailed).toBe(true));

    act(() => result.current.reload());
    await waitFor(() => expect(reader.calls).toHaveLength(3));
    expect(result.current.refreshFailed).toBe(false);
    expect(result.current.moreFailed).toBe(true);
    expect(result.current.items).toEqual(['b1']);
  });

  // Characterization: a reload refetches only the first page because of `FIRST_PAGE_ONLY` (query-core's `pages`).
  // A dependency bump that stops honouring it would request page 2 again here.
  it('reloads only the first page after a successful Show more, and shows just that fresh page', async () => {
    const reader = heldReader();
    const { result } = renderList(reader);
    await act(async () => { reader.calls[0].answer(ok(['b1'], 'after-b1')); });
    await waitFor(() => expect(result.current.items).toEqual(['b1']));

    act(() => { void result.current.loadMore(); });
    await waitFor(() => expect(reader.calls).toHaveLength(2));
    await act(async () => { reader.calls[1].answer(ok(['b2'], 'after-b2')); });
    await waitFor(() => expect(result.current.items).toEqual(['b1', 'b2']));

    act(() => result.current.reload());
    await waitFor(() => expect(reader.calls).toHaveLength(3));
    expect(reader.calls).toHaveLength(3);
    expect(reader.calls[2].cursor).toBeUndefined();
    // The fresh first page has a next cursor, so an unbounded reload would read page 2 with it: a fourth request.
    await act(async () => { reader.calls[2].answer(ok(['a1'], 'after-a1')); });
    await waitFor(() => expect(result.current.items).toEqual(['a1']));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reader.calls).toHaveLength(3);
    expect(result.current.items).toEqual(['a1']);
    expect(result.current.nextCursor).toBe('after-a1');
  });
});
