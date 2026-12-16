import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { FIRST_PAGE_ONLY, SignedOutError } from '../lib/queryClient';
import { listHouseholds, type HouseholdPage } from './householdsApi';

export type HouseholdListState = 'idle' | 'loading' | 'ready' | 'error';

type OkPage = Extract<HouseholdPage, { kind: 'ok' }>;

/** A Show more the server refused, as opposed to a first page that failed: the list keeps its rows for it. */
class MoreFailed extends Error {}

/** The page just appended: its households are the rows the reader was handed when the "more" row disappeared. Its
 * `ids` are empty when that last page added nothing, so the menu hands focus back to the trigger instead. */
export type AddedHouseholds = { ids: string[]; key: number } | null;

/** The first page of the households, keyed by the account and household that read it. */
export const householdsQueryKey = (userId: string, householdId: string | null) =>
  ['account', userId, 'household', householdId, 'households'] as const;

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
 * The households the top-bar panel offers to switch between, held as one infinite query. The first page is read when
 * the panel first opens — the Home screen's request budget stays untouched — and a later page is followed only when
 * the reader asks for more. Later opens re-read the first page quietly: `pageParams` is capped at one (`pages: 1`),
 * so a refetch replaces the appended pages together with the first page, the rows stay until the fresh page lands,
 * and a Show more still on its way is cancelled by that refetch. A `401` ends the session the way every screen does.
 *
 * It lives above the screens, in HouseholdSwitchProvider, which is keyed by the session: the query and any Show more
 * belong to one account and household, and unmounting them aborts what is still on its way.
 */
export function useHouseholdList({ onSignedOut, userId, householdId }: {
  onSignedOut: () => void;
  userId: string;
  householdId: string | null;
}) {
  const key = useMemo(() => householdsQueryKey(userId, householdId), [userId, householdId]);
  const queryClient = useQueryClient();
  const [enabled, setEnabled] = useState(false);
  const [added, setAdded] = useState<AddedHouseholds>(null);
  const addedKey = useRef(0);
  const onSignedOutRef = useRef(onSignedOut);
  useEffect(() => { onSignedOutRef.current = onSignedOut; }, [onSignedOut]);

  // A refused session throws, so the query keeps its last data while the owner ends the session once.
  const query = useInfiniteQuery({
    queryKey: key,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: OkPage) => last.nextCursor ?? undefined,
    queryFn: async ({ pageParam, signal }): Promise<OkPage> => {
      const page = await listHouseholds(pageParam, signal);
      if (page.kind === 'unauthenticated') throw new SignedOutError();
      if (page.kind === 'error') throw pageParam === undefined ? new Error('households read failed') : new MoreFailed();
      return page;
    },
    ...FIRST_PAGE_ONLY,
    enabled,
    refetchOnMount: false,
    // Every read yields a new page object, even an identical one, so a re-read is never mistaken for the old rows.
    structuralSharing: false,
  });
  const { data, error, isError, isFetching, isFetchingNextPage, refetch } = query;
  const pages = data?.pages;
  const signedOut = error instanceof SignedOutError;
  useEffect(() => { if (signedOut) onSignedOutRef.current(); }, [signedOut]);

  const items = useMemo(() => pages?.flatMap((page) => page.items) ?? [], [pages]);
  const nextCursor = pages?.at(-1)?.nextCursor ?? null;
  const state = listStateOf({
    hasPage: pages !== undefined,
    enabled,
    failed: isError && !signedOut && !(error instanceof MoreFailed),
    fetching: isFetching,
  });
  const moreFailed = isError && error instanceof MoreFailed && !isFetching;

  /** The panel opened. The first open starts the query; a later one reads the first page again, quietly. */
  const open = useCallback(() => {
    if (enabled) void refetch();
    else setEnabled(true);
  }, [enabled, refetch]);

  // Used on a gone household (HouseholdSwitchProvider's `onGone`) and on retry: a quiet re-read of page 1, rows kept until it lands.
  const reload = useCallback(() => { void refetch(); }, [refetch]);

  const more = async () => {
    // A second press while a page is on its way asks for nothing more. The guard reads the live query, so a press
    // before the screen re-renders sees the first one; `cancelRefetch: false` makes that press join the page on its way.
    if (!nextCursor || queryClient.getQueryState(key)?.fetchStatus !== 'idle') return;
    const before = pages?.length ?? 0;
    const result = await query.fetchNextPage({ cancelRefetch: false });
    // The last page takes the "more" row with it, so the reader's focus is handed to the first household it added —
    // or, when that last page added nothing, back to the trigger, so focus never falls to the top of the document.
    const last = result.data?.pages.at(-1);
    if (result.isSuccess && result.data.pages.length > before && last && !last.nextCursor) {
      setAdded({ ids: last.items.map((item) => item.id), key: ++addedKey.current });
    }
  };

  const retryMore = () => { void more(); };

  return { state, items, nextCursor, loadingMore: isFetchingNextPage, moreFailed, added, open, more, reload, retryMore };
}

export type HouseholdList = ReturnType<typeof useHouseholdList>;
