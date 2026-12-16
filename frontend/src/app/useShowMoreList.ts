import { useCallback, useEffect, useRef, useState } from 'react';
import { isCancelledError } from '@tanstack/react-query';
import { useScopedReads } from './useScopedReads';

/** `loading` only before the first attempt settles; a failed first load stays `error` so the list can offer Retry. */
export type ShowMoreListState = 'loading' | 'ready' | 'error';

type Page<T> = { kind: 'ok'; items: T[]; nextCursor: string | null };
/** One page of an append-only list; any other answer is the reader's `F`. */
export type ShowMorePage<T, F> = Page<T> | F;

const isPage = <T, F>(answer: ShowMorePage<T, F>): answer is Page<T> => (answer as { kind: string }).kind === 'ok';

export type ShowMoreListOptions<T, F> = {
  /** The scope the reads belong to, e.g. `['account', userId, 'household', householdId, 'mcp-grants']`. */
  queryKey: readonly unknown[];
  /** Reads one page; the signal is aborted when the list is reloaded, leaves the screen, or its scope ends. */
  read: (cursor: string | undefined, signal: AbortSignal) => Promise<ShowMorePage<T, F>>;
  /**
   * Takes the answers that end the list's own work (a session that ended, a grant that is gone) and says whether it
   * took this one. `duringAction` is false only for the first read on arrival; any later answer follows something
   * the reader did, so the screen moves focus for it.
   */
  handOff: (failure: F, duringAction: boolean) => boolean;
};

/**
 * A newest-first list read by cursor: the first page loads on mount and after every `reload`, and Show more appends
 * the next page below the rows already shown. A failed refresh or Show more keeps those rows and offers Try again.
 * Each read is cancellable under the list's scope (see `useScopedReads`), so an answer overtaken by a newer read or by
 * unmount never writes stale rows back. The options are read when used, so callers need not keep them stable.
 */
export function useShowMoreList<T, F extends { kind: string }>(options: ShowMoreListOptions<T, F>) {
  const { read, cancel } = useScopedReads(options.queryKey);
  const [state, setState] = useState<ShowMoreListState>('loading');
  const [items, setItems] = useState<T[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  /** A refresh failed: shown rows stay, and the list offers Try again. */
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const optionsRef = useRef(options);
  const scopeRef = useRef(options.queryKey);

  useEffect(() => {
    optionsRef.current = options;
    scopeRef.current = options.queryKey;
  });

  /**
   * Reads one page under the scope. Resolves to `'cancelled'` when a newer read, a reload or unmount cancelled it, so
   * the caller drops it; any other throw counts as a failed read, the same as a page the server refused.
   */
  const readPage = useCallback(async (part: 'first' | 'more', cursor?: string): Promise<ShowMorePage<T, F> | 'cancelled' | 'failed'> => {
    try {
      return await read(part, (signal) => optionsRef.current.read(cursor, signal));
    } catch (error) {
      return isCancelledError(error) ? 'cancelled' : 'failed';
    }
  }, [read]);

  // The first page is read in the effect, not synchronously in a callback: `reload` only bumps `attempt`.
  // The effect's cleanup cancels the list's reads, so a read still on its way when the list reloads or unmounts never lands.
  useEffect(() => {
    (async () => {
      const page = await readPage('first');
      if (page === 'cancelled') return;
      if (page === 'failed') {
        setState((previous) => (previous === 'loading' ? 'error' : previous));
        setRefreshFailed(true);
        return;
      }
      if (!isPage(page)) {
        // Only the first read (attempt 0) is on arrival; a retry or a re-read after an action follows one.
        if (optionsRef.current.handOff(page, attempt > 0)) return;
        setState((previous) => (previous === 'loading' ? 'error' : previous));
        setRefreshFailed(true);
        return;
      }
      setItems(page.items);
      setNextCursor(page.nextCursor);
      setMoreFailed(false);
      setRefreshFailed(false);
      setState('ready');
      // A Show more sent before this page arrived names a cursor from the rows it replaced; its page would leave a gap.
      void cancel('more');
    })();
    return () => { void cancel('first'); void cancel('more'); };
  }, [attempt, readPage, cancel]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    const cursor = nextCursor;
    setLoadingMore(true);
    const page = await readPage('more', cursor);
    // Cleared even when a newer read overtook this page, so Show more can never stay stuck while loading.
    setLoadingMore(false);
    if (page === 'cancelled') return;
    if (page === 'failed') { setMoreFailed(true); return; }
    if (!isPage(page)) {
      if (!optionsRef.current.handOff(page, true)) setMoreFailed(true);
      return;
    }
    setItems((existing) => [...existing, ...page.items]);
    setNextCursor(page.nextCursor);
    setMoreFailed(false);
  }

  /** Drops rows the server no longer has without reading again. */
  const remove = useCallback((keep: (item: T) => boolean) => setItems((existing) => existing.filter(keep)), []);

  /** Every row is gone on the server: they leave at once and the list is read again to match it. */
  const cleared = useCallback(() => {
    setItems([]);
    setNextCursor(null);
    setMoreFailed(false);
    reload();
  }, [reload]);

  return { state, items, nextCursor, refreshFailed, loadingMore, moreFailed, reload, loadMore, remove, cleared };
}

export type ShowMoreList<T> = ReturnType<typeof useShowMoreList<T, { kind: string }>>;


