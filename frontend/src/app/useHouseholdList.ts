import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SignedOutError } from '../lib/queryClient';
import { listHouseholds, type HouseholdSummary } from './householdsApi';

export type HouseholdListState = 'idle' | 'loading' | 'ready' | 'error';

/** The page just appended: its households are the rows the reader was handed when the "more" row disappeared. Its
 * `ids` are empty when that last page added nothing, so the menu hands focus back to the trigger instead. */
export type AddedHouseholds = { ids: string[]; key: number } | null;

/** The first page of the households, keyed by the account and household that read it. */
export const householdsQueryKey = (userId: string, householdId: string | null) =>
  ['account', userId, 'household', householdId, 'households'] as const;

/**
 * The first page as a query. It is read only once `enabled`, and a mount or focus change never adds a request: only an
 * open or a reload reads it again. A refused session throws, so the query keeps its last page while the owner ends
 * the session once.
 */
function useFirstPage(key: readonly unknown[], enabled: boolean) {
  return useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const page = await listHouseholds(undefined, signal);
      if (page.kind === 'unauthenticated') throw new SignedOutError();
      if (page.kind === 'error') throw new Error('households read failed');
      return page;
    },
    enabled,
    gcTime: 0,
    retry: false,
    refetchOnMount: false,
  });
}

/**
 * A known list stays on screen while it is read again, with no loading line. A failed read shows the error, and
 * reading again from that error shows loading, as it always has.
 */
function listStateOf({ hasPage, enabled, failed, fetching }: {
  hasPage: boolean; enabled: boolean; failed: boolean; fetching: boolean;
}): HouseholdListState {
  if (failed) return fetching ? 'loading' : 'error';
  if (hasPage) return 'ready';
  return enabled ? 'loading' : 'idle';
}

/**
 * The households the top-bar panel offers to switch between. The first page is read when the panel first opens — the
 * Home screen's request budget stays untouched — and a later page is followed only when the reader asks for more.
 * Later opens discard the appended pages and read the first page again quietly. A `401` ends the session the way every
 * screen does.
 *
 * Only the first page is a query. Pages the reader asked for are kept here, in appended order, and they belong to the
 * first-page read they were appended to: a reopen or reload discards them together with any Show more still on its
 * way, so the first page and the appended rows never come from different reads.
 *
 * It lives above the screens, in HouseholdSwitchProvider, which is keyed by the session: the query and any Show more
 * belong to one account and household, and unmounting them aborts what is still on its way.
 */
export function useHouseholdList({ onSignedOut, userId, householdId }: {
  onSignedOut: () => void;
  userId: string;
  householdId: string | null;
}) {
  const queryClient = useQueryClient();
  const key = useMemo(() => householdsQueryKey(userId, householdId), [userId, householdId]);
  const [enabled, setEnabled] = useState(false);
  const [appended, setAppended] = useState<HouseholdSummary[]>([]);
  const [moreCursor, setMoreCursor] = useState<string | null | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const [added, setAdded] = useState<AddedHouseholds>(null);
  const addedKey = useRef(0);
  const loadingRef = useRef(false);
  const openedBefore = useRef(false);
  const moreAbort = useRef<AbortController | null>(null);
  const onSignedOutRef = useRef(onSignedOut);

  useEffect(() => { onSignedOutRef.current = onSignedOut; }, [onSignedOut]);
  // A Show more still on its way is aborted when this list leaves the screen (its account or household ended).
  useEffect(() => () => { moreAbort.current?.abort(); }, []);

  const first = useFirstPage(key, enabled);
  const signedOutError = first.error instanceof SignedOutError;
  useEffect(() => { if (signedOutError) onSignedOutRef.current(); }, [signedOutError]);

  /** Starts the list again: drops the appended pages and any Show more on its way, then reads the first page. */
  const restart = useCallback(() => {
    moreAbort.current?.abort();
    moreAbort.current = null;
    loadingRef.current = false;
    setLoadingMore(false);
    setMoreFailed(false);
    setAppended([]);
    setMoreCursor(undefined);
    void queryClient.refetchQueries({ queryKey: key, exact: true });
  }, [queryClient, key]);

  /** The panel opened. The first open starts the query; a later one re-reads the list the panel already shows. */
  const open = useCallback(() => {
    if (openedBefore.current) { restart(); return; }
    openedBefore.current = true;
    setEnabled(true);
  }, [restart]);

  const page = first.data ?? null;
  const items = page ? [...page.items, ...appended] : [];
  const nextCursor = moreCursor !== undefined ? moreCursor : (page?.nextCursor ?? null);
  const state = listStateOf({
    hasPage: page !== null,
    enabled,
    failed: first.isError && !signedOutError,
    fetching: first.isFetching,
  });

  const more = useCallback(async () => {
    // A second press while the page is on its way asks for nothing more.
    if (!nextCursor || loadingRef.current) return;
    const controller = new AbortController();
    moreAbort.current = controller;
    loadingRef.current = true;
    setLoadingMore(true);
    setMoreFailed(false);
    const next = await listHouseholds(nextCursor, controller.signal).catch(() => ({ kind: 'error' as const }));
    // A page abandoned by a reopen, reload or leaving the screen is discarded: it must not land in the list that
    // replaced it. The restart or unmount that aborted it has already cleared the loading state.
    if (controller.signal.aborted) return;
    if (moreAbort.current === controller) moreAbort.current = null;
    loadingRef.current = false;
    setLoadingMore(false);
    if (next.kind === 'unauthenticated') { onSignedOutRef.current(); return; }
    if (next.kind !== 'ok') { setMoreFailed(true); return; }
    setAppended((list) => [...list, ...next.items]);
    setMoreCursor(next.nextCursor);
    // The last page takes the "more" row with it, so the reader's focus is handed to the first household it added —
    // or, when that last page added nothing, back to the trigger, so focus never falls to the top of the document.
    if (!next.nextCursor) setAdded({ ids: next.items.map((item) => item.id), key: ++addedKey.current });
  }, [nextCursor]);

  const retryMore = useCallback(() => { void more(); }, [more]);

  return { state, items, nextCursor, loadingMore, moreFailed, added, open, more, reload: restart, retryMore };
}

export type HouseholdList = ReturnType<typeof useHouseholdList>;
