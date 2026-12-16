import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SignedOutError } from '../lib/queryClient';
import { listHouseholds, type HouseholdPage, type HouseholdSummary } from './householdsApi';

export type HouseholdListState = 'idle' | 'loading' | 'ready' | 'error';

type OkPage = Extract<HouseholdPage, { kind: 'ok' }>;

/** The page just appended: its households are the rows the reader was handed when the "more" row disappeared. Its
 * `ids` are empty when that last page added nothing, so the menu hands focus back to the trigger instead. */
export type AddedHouseholds = { ids: string[]; key: number } | null;

/** The first page of the households, keyed by the account and household that read it. */
export const householdsQueryKey = (userId: string, householdId: string | null) =>
  ['account', userId, 'household', householdId, 'households'] as const;

/**
 * The first page as a query. It is read once the panel opens for the first time (`enabled`), and a mount or focus
 * change never adds a request: only an open or a reload reads it again. A refused session throws, so the query keeps
 * its last page while the owner ends the session once.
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
    refetchOnMount: false,
    // Every read yields a new page object, even an identical one, so a page appended to an older read is recognised.
    structuralSharing: false,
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
 * Later opens read the first page again quietly: the rows already on screen stay until the fresh page lands, and a
 * Show more still on its way is abandoned at once. A `401` ends the session the way every screen does.
 *
 * Pages the reader asked for belong to the first-page read they were appended to. They are kept with that read's page
 * object, and they are shown and paged from only while it is the current first page, so a re-read replaces them
 * together with the first page and they never mix two reads.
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
  const [appended, setAppended] = useState<{
    of: OkPage | null; page: HouseholdSummary[]; nextCursor: string | null;
  }>({ of: null, page: [], nextCursor: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const [added, setAdded] = useState<AddedHouseholds>(null);
  const addedKey = useRef(0);
  const loadingRef = useRef(false);
  const moreAbort = useRef<AbortController | null>(null);
  const onSignedOutRef = useRef(onSignedOut);

  useEffect(() => { onSignedOutRef.current = onSignedOut; }, [onSignedOut]);
  // A Show more still on its way is aborted when this list leaves the screen (its account or household ended).
  useEffect(() => () => { moreAbort.current?.abort(); }, []);

  const first = useFirstPage(key, enabled);
  const signedOutError = first.error instanceof SignedOutError;
  useEffect(() => { if (signedOutError) onSignedOutRef.current(); }, [signedOutError]);

  const page = first.data ?? null;
  // Pages appended to an older first-page read are not part of the current list.
  const current = page && appended.of === page ? appended : null;
  const items = page ? [...page.items, ...(current?.page ?? [])] : [];
  const nextCursor = current ? current.nextCursor : (page?.nextCursor ?? null);
  const state = listStateOf({
    hasPage: page !== null,
    enabled,
    failed: first.isError && !signedOutError,
    fetching: first.isFetching,
  });

  /** Abandons a Show more on its way, so a page of the old read cannot land after the list starts being read again. */
  const abortMore = useCallback(() => {
    moreAbort.current?.abort();
    moreAbort.current = null;
    loadingRef.current = false;
    setLoadingMore(false);
    setMoreFailed(false);
  }, []);

  /** Reads the first page again quietly: rows stay until the fresh page lands, and then it replaces them. */
  const refreshFirstPage = useCallback(() => {
    abortMore();
    void queryClient.refetchQueries({ queryKey: key, exact: true });
  }, [abortMore, queryClient, key]);

  /** The panel opened. The first open starts the query; a later one reads the first page again, quietly. */
  const open = useCallback(() => {
    if (enabled) refreshFirstPage();
    else setEnabled(true);
  }, [enabled, refreshFirstPage]);

  const more = useCallback(async () => {
    // A second press while the page is on its way asks for nothing more.
    if (!nextCursor || loadingRef.current) return;
    // The cursor and the tag come from the same read: whatever first page this press was taken from.
    const readOf = page;
    const controller = new AbortController();
    moreAbort.current = controller;
    loadingRef.current = true;
    setLoadingMore(true);
    setMoreFailed(false);
    const next = await listHouseholds(nextCursor, controller.signal).catch(() => ({ kind: 'error' as const }));
    // A page abandoned by a reopen or by leaving the screen is discarded: it must not land in the list that replaced it.
    if (controller.signal.aborted) return;
    if (moreAbort.current === controller) moreAbort.current = null;
    loadingRef.current = false;
    setLoadingMore(false);
    if (next.kind === 'unauthenticated') { onSignedOutRef.current(); return; }
    if (next.kind !== 'ok') { setMoreFailed(true); return; }
    setAppended((list) => ({
      of: readOf,
      page: [...(list.of === readOf ? list.page : []), ...next.items],
      nextCursor: next.nextCursor,
    }));
    // The last page takes the "more" row with it, so the reader's focus is handed to the first household it added —
    // or, when that last page added nothing, back to the trigger, so focus never falls to the top of the document.
    if (!next.nextCursor) setAdded({ ids: next.items.map((item) => item.id), key: ++addedKey.current });
  }, [nextCursor, page]);

  const retryMore = useCallback(() => { void more(); }, [more]);

  // A household the server refuses as gone is read again quietly, like a reopen: rows stay until the fresh page lands.
  return { state, items, nextCursor, loadingMore, moreFailed, added, open, more, reload: refreshFirstPage, retryMore };
}

export type HouseholdList = ReturnType<typeof useHouseholdList>;
