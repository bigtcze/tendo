import { useMemo, useRef } from 'react';
import { CancelledError, useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { FIRST_PAGE_ONLY } from '../lib/queryClient';

/** `loading` only before the first attempt settles; a failed first load stays `error` so the list can offer Retry. */
export type ShowMoreListState = 'loading' | 'ready' | 'error';

type Page<T> = { kind: 'ok'; items: T[]; nextCursor: string | null };
/** One page of an append-only list; any other answer is the reader's `F`. */
export type ShowMorePage<T, F> = Page<T> | F;

const isPage = <T, F>(answer: ShowMorePage<T, F>): answer is Page<T> => (answer as { kind: string }).kind === 'ok';

/** A read the caller's `handOff` took: the screen moved on, so the list records no failure of its own. */
class HandedOff extends Error {}
/** A Show more the server refused, kept apart from a failed first-page read so each keeps its own alert. */
class MoreFailed extends Error {}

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
 * A newest-first list held as one infinite query: the first page loads on mount, and Show more appends the next
 * page to the same query. A reload refetches only the first page (`pages: 1`), so the appended rows are replaced by
 * the fresh first page, and they stay on screen until it lands. A refetch cancels a Show more still on its way, and
 * leaving the screen aborts the query's fetch, so a late page never lands. A failed refresh or Show more keeps the
 * rows and offers Try again.
 */
export function useShowMoreList<T, F extends { kind: string }>(options: ShowMoreListOptions<T, F>) {
  const { queryKey, read, handOff } = options;
  const queryClient = useQueryClient();
  /** Only the very first read of this list is on arrival; every later read follows something the reader did. */
  const started = useRef(false);
  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: Page<T>) => last.nextCursor ?? undefined,
    queryFn: async ({ pageParam, signal }): Promise<Page<T>> => {
      const duringAction = started.current;
      started.current = true;
      const more = pageParam !== undefined;
      let answer: ShowMorePage<T, F>;
      try {
        answer = await read(pageParam, signal);
      } catch (error) {
        // A read cancelled meanwhile is the query's own cancellation; any other throw is a failed read of this kind.
        if (signal.aborted) throw error;
        throw more ? new MoreFailed() : error;
      }
      if (isPage(answer)) return answer;
      // A read cancelled meanwhile (reload, leaving the screen) is not the screen's to hand off or to mark failed.
      if (signal.aborted) throw new CancelledError();
      if (handOff(answer, duringAction)) throw new HandedOff();
      throw more ? new MoreFailed() : new Error('show more list read refused');
    },
    ...FIRST_PAGE_ONLY,
  });
  const { data, error, errorUpdateCount, isFetching, isFetchingNextPage } = query;
  const pages = data?.pages;
  const items = useMemo(() => pages?.flatMap((page) => page.items) ?? [], [pages]);
  const nextCursor = pages?.at(-1)?.nextCursor ?? null;
  const moreFailedNow = error instanceof MoreFailed;
  // A first-page failure that is being retried still counts as the failure: its retry resets `error` until it answers,
  // and the rows are not there to show instead. A Show more has rows, so it never reaches this branch.
  // `errorUpdateCount` also counts a HandedOff read, so a re-read after a first-read hand-off shows `error`, not
  // `loading`. Today no caller re-reads after a hand-off, because each one ends the session or unmounts the list.
  const retryingFirstLoad = !pages && isFetching && errorUpdateCount > 0;
  const failed = (error !== null && !(error instanceof HandedOff) && !moreFailedNow) || retryingFirstLoad;
  const state: ShowMoreListState = pages ? 'ready' : failed ? 'error' : 'loading';

  /**
   * Show more is not sent while any fetch is on its way. The guard reads the live query rather than the render, so a
   * second press before the screen re-renders is refused too.
   */
  const loadMore = async () => {
    if (!nextCursor || queryClient.getQueryState(queryKey)?.fetchStatus !== 'idle') return;
    await query.fetchNextPage();
  };

  /** Reads the first page again; rows stay on screen until the fresh page lands, and a Show more on its way is cancelled. */
  const reload = () => { void query.refetch(); };

  /**
   * A fetch on its way extends the pages as they were when it started, and it cannot land over an edit made
   * meanwhile. Cancelling it first reverts the query to those pages, so the edit applies to the rows the reader sees
   * and the cancelled fetch never lands. A cancelled first-page read is re-issued after the edit, because the revert
   * would otherwise leave the rows without the fresh page it was reading.
   */
  const editPages = (edit: (existing: InfiniteData<Page<T>, string | undefined>) => InfiniteData<Page<T>, string | undefined>): boolean => {
    const onWay = queryClient.getQueryState(queryKey);
    const firstPageRead = onWay?.fetchStatus === 'fetching' && onWay.fetchMeta?.fetchMore === undefined;
    void queryClient.cancelQueries({ queryKey, exact: true }, { revert: true });
    queryClient.setQueryData<InfiniteData<Page<T>, string | undefined>>(queryKey, (existing) => existing && edit(existing));
    if (firstPageRead) reload();
    return firstPageRead;
  };

  /** Drops rows the server no longer has without reading again. */
  const remove = (keep: (item: T) => boolean) => {
    editPages((existing) => ({
      ...existing,
      pages: existing.pages.map((page) => ({ ...page, items: page.items.filter(keep) })),
    }));
  };

  /** Every row is gone on the server: they leave at once and the list is read again to match it. */
  const cleared = () => {
    const reread = editPages((existing) => ({ ...existing, pages: [], pageParams: [] }));
    if (!reread) reload();
  };

  return {
    state,
    items,
    nextCursor,
    refreshFailed: failed && !moreFailedNow,
    loadingMore: isFetchingNextPage,
    moreFailed: moreFailedNow,
    reload,
    loadMore,
    remove,
    cleared,
  };
}

export type ShowMoreList<T> = ReturnType<typeof useShowMoreList<T, { kind: string }>>;
