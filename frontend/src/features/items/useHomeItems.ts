import { useCallback, useEffect, useRef, useState } from 'react';
import { isCancelledError } from '@tanstack/react-query';
import { useScopedReads } from '../../app/useScopedReads';
import { listItemGroup, type ItemGroup, type ItemGroupPage, type ItemSummary } from './itemsApi';
import type { GroupData } from './homeGroups';
import { emptyGroups, mergeGroupPage, readHomeOverview, isShowMoreBlocked, type HomeOverview } from './homeItemsHelpers';

type HomeItemGroups = Record<ItemGroup, GroupData>;
type HomeItemsOptions = { userId: string; householdId: string; onSignedOut: () => void };

/**
 * Home's reads for one account and household. The overview (summary, groups and one stale restart) and each Show more
 * are scoped reads: a reload, an invalidation or leaving Home cancels whatever is still on its way, so its late answer
 * never lands. Rows stay on screen through a quiet refresh; only a first load shows the loading state.
 */
export function useHomeItems({ userId, householdId, onSignedOut }: HomeItemsOptions) {
  const [groupData, setGroupData] = useState<HomeItemGroups>(emptyGroups);
  const [summary, setSummary] = useState<ItemSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [itemsRequestComplete, setItemsRequestComplete] = useState(false);
  const [error, setError] = useState(false);
  const dataHousehold = useRef<string | null>(null);
  const sectionHeadingRefs = useRef(new Map<ItemGroup, HTMLHeadingElement>());
  const showMoreButtons = useRef(new Map<ItemGroup, HTMLButtonElement>());
  const showMoreInFlight = useRef(new Set<ItemGroup>());
  const focusedMoreGroupRef = useRef<ItemGroup | null>(null);
  // Add item's member walk is keyed by this generation; a mount starts a new one so a walk from a previous mount is dropped.
  const memberLoadGenerationRef = useRef(0);
  const { read, cancel } = useScopedReads(['account', userId, 'household', householdId, 'items', 'home']);

  /** Cancels the overview and every Show more still on its way; their answers are dropped, never applied. */
  const discardReads = useCallback(() => {
    void cancel('overview');
    void cancel('more');
    showMoreInFlight.current.clear();
  }, [cancel]);

  const loadHome = useCallback(async ({ allowStaleRestart }: { allowStaleRestart: boolean }) => {
    discardReads();
    setLoading(true);
    setGroupData((old) => Object.fromEntries(
      Object.entries(old).map(([key, value]) => [key, { ...value, loadingMore: false }]),
    ) as HomeItemGroups);
    let outcome: HomeOverview;
    try {
      outcome = await read('overview', (signal) => readHomeOverview(householdId, signal, allowStaleRestart));
    } catch (failure) {
      // A read superseded by a newer load, an invalidation or unmount: its answer is not this screen's any more.
      if (isCancelledError(failure)) return;
      outcome = { kind: 'error' };
    }
    if (outcome.kind === 'unauthenticated') onSignedOut();
    else if (outcome.kind === 'error') setError(true);
    else if (outcome.kind === 'ok') {
      dataHousehold.current = householdId;
      setSummary(outcome.summary);
      setGroupData(outcome.groups);
      setError(false);
    }
    setLoading(false);
    setItemsRequestComplete(true);
  }, [householdId, onSignedOut, read, discardReads]);
  const refresh = useCallback(() => loadHome({ allowStaleRestart: true }), [loadHome]);

  // Leaving Home, or a change of account or household, cancels its reads. The cleanup runs before the scope ref moves
  // on, so it cancels the scope the reads were made under; a remount is a cold read.
  useEffect(() => () => discardReads(), [discardReads, userId, householdId]);
  useEffect(() => { memberLoadGenerationRef.current++; }, []);
  useEffect(() => {
    void loadHome({ allowStaleRestart: true });
  }, [loadHome]);

  async function showMore(id: ItemGroup) {
    const state = groupData[id];
    if (isShowMoreBlocked(state, showMoreInFlight.current.has(id), Boolean(summary))) return;
    const currentSummary = summary;
    const cursor = state.cursor;
    if (!currentSummary || !cursor) return;
    const focused = document.activeElement === showMoreButtons.current.get(id);
    showMoreInFlight.current.add(id);
    focusedMoreGroupRef.current = focused ? id : null;
    setGroupData((current) => ({ ...current, [id]: { ...current[id], loadingMore: true } }));
    let result: ItemGroupPage;
    try {
      result = await read('more', (signal) => listItemGroup(householdId, id, currentSummary.evaluatedOn, cursor, signal));
    } catch (failure) {
      if (isCancelledError(failure)) return;
      result = { kind: 'error' };
    }
    showMoreInFlight.current.delete(id);
    if (result.kind === 'unauthenticated') { onSignedOut(); setGroupData((current) => ({ ...current, [id]: { ...current[id], loadingMore: false } })); }
    else if (result.kind === 'stale') { focusedMoreGroupRef.current = null; await loadHome({ allowStaleRestart: false }); }
    else if (result.kind === 'ok') {
      setGroupData((current) => ({ ...current, [id]: mergeGroupPage(current[id], result) }));
    } else { setGroupData((current) => ({ ...current, [id]: { ...current[id], loadingMore: false } })); setError(true); }
    if (focused && result.kind === 'ok') focusedMoreGroupRef.current = id;
  }

  return { groupData, summary, loading, error, itemsRequestComplete, dataHousehold,
    refresh, showMore, invalidate: discardReads,
    sectionHeadingRefs, showMoreButtons, focusedMoreGroupRef, memberLoadGeneration: memberLoadGenerationRef };
}
