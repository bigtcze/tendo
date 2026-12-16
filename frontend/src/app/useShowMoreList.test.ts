import { act, render, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { SignedInQueryProvider } from '../lib/queryClient';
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
/** The list reads through the signed-in query client, as every screen does. */
const withClient = { wrapper: ({ children }: { children: ReactNode }) => createElement(SignedInQueryProvider, null, children) };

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

    // A reload starts, and Show more is pressed before its first page arrives: it still names the old cursor.
    act(() => result.current.reload());
    await waitFor(() => expect(reader.calls).toHaveLength(2));
    let more!: Promise<void>;
    act(() => { more = result.current.loadMore(); });
    await waitFor(() => expect(reader.calls).toHaveLength(3));
    expect(reader.calls[2].cursor).toBe('after-b2');

    // The new first page has one new row and only the first old one, so the old page 2 would leave a gap.
    await act(async () => { reader.calls[1].answer(ok(['a1', 'b1'], 'after-b1')); });
    await act(async () => { reader.calls[2].answer(ok(['b3'])); await more; });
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

/**
 * Mounts a hook under a provider that stays mounted, so unmounting the hook alone is what has to cancel its reads.
 * `renderHook`'s unmount also unmounts the provider, whose cleanup clears the client, which would hide a missing cancel.
 */
function renderHookInProvider<R>(use: () => R) {
  const latest: { value?: R } = {};
  const Probe = () => { latest.value = use(); return null; };
  const host = (mounted: boolean) => createElement(SignedInQueryProvider, null, mounted ? createElement(Probe) : null);
  const view = render(host(true));
  return {
    result: { get current(): R { return latest.value as R; } },
    unmount: () => { view.rerender(host(false)); },
  };
}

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
    let more!: Promise<void>;
    act(() => { more = result.current.loadMore(); });
    await waitFor(() => expect(reader.calls).toHaveLength(2));

    act(() => result.current.reload());
    await waitFor(() => expect(reader.calls).toHaveLength(3));

    expect(reader.calls[1].signal.aborted).toBe(true);
    expect(reader.calls[2].signal.aborted).toBe(false);
    await act(async () => { reader.calls[1].answer(ok(['b2'])); await more; });
    await act(async () => { reader.calls[2].answer(ok(['a1'])); });
    await waitFor(() => expect(result.current.items).toEqual(['a1']));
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
    expect(result.current.loadingMore).toBe(false);
    expect(result.current.moreFailed).toBe(true);
  });
});
