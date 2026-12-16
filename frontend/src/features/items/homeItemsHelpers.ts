import type { ItemGroup, ItemGroupPage, ItemSummary } from './itemsApi';
import { getItemsSummary, listItemGroup } from './itemsApi';
import { groups, HOME_GROUP_ROW_CAP, type GroupData } from './homeGroups';

export const emptyGroups = (): Record<ItemGroup, GroupData> => ({
  needs: { items: [], cursor: null, loadingMore: false, overflow: false },
  inProgress: { items: [], cursor: null, loadingMore: false, overflow: false },
  waiting: { items: [], cursor: null, loadingMore: false, overflow: false },
  upcoming: { items: [], cursor: null, loadingMore: false, overflow: false },
  paused: { items: [], cursor: null, loadingMore: false, overflow: false },
});

export function mergeGroupPage(old: GroupData, result: Extract<ItemGroupPage, { kind: 'ok' }>): GroupData {
  const seen = new Set(old.items.map((item) => item.id));
  const merged = [...old.items, ...result.items.filter((item) => !seen.has(item.id))];
  return {
    items: merged.slice(0, HOME_GROUP_ROW_CAP),
    cursor: result.nextCursor,
    loadingMore: false,
    overflow: old.overflow || merged.length > HOME_GROUP_ROW_CAP,
  };
}

export async function fetchHomeGroups(householdId: string, summary: ItemSummary, signal: AbortSignal) {
  return Promise.all(
    groups
      .filter((group) => summary[group.count] > 0)
      .map(async (group) => [
        group.id,
        await listItemGroup(householdId, group.id, summary.evaluatedOn, undefined, signal),
      ] as const),
  );
}

export type HomeOverview =
  | { kind: 'ok'; summary: ItemSummary; groups: Record<ItemGroup, GroupData> }
  | { kind: 'unauthenticated' | 'error' };

/**
 * The summary, then every populated group, as one read. A stale answer restarts the whole read once, with the fresh
 * evaluation date; a second stale answer is an error. An aborted read stops before it asks for anything else.
 */
export async function readHomeOverview(householdId: string, signal: AbortSignal, allowStaleRestart: boolean): Promise<HomeOverview> {
  const summaryResult = await getItemsSummary(householdId, signal);
  if (signal.aborted) return { kind: 'error' };
  if (summaryResult.kind === 'unauthenticated') return { kind: 'unauthenticated' };
  if (summaryResult.kind !== 'ok') return { kind: 'error' };
  const entries = await fetchHomeGroups(householdId, summaryResult.summary, signal);
  if (signal.aborted) return { kind: 'error' };
  if (entries.some(([, result]) => result.kind === 'unauthenticated')) return { kind: 'unauthenticated' };
  if (entries.some(([, result]) => result.kind === 'stale')) {
    return allowStaleRestart ? readHomeOverview(householdId, signal, false) : { kind: 'error' };
  }
  if (entries.some(([, result]) => result.kind !== 'ok')) return { kind: 'error' };
  const nextData = emptyGroups();
  for (const [id, result] of entries) if (result.kind === 'ok') nextData[id] = {
    items: result.items.slice(0, HOME_GROUP_ROW_CAP), cursor: result.nextCursor, loadingMore: false,
    overflow: result.items.length > HOME_GROUP_ROW_CAP,
  };
  return { kind: 'ok', summary: summaryResult.summary, groups: nextData };
}

/** Show more is refused when there is nothing more to read, a read is already on its way, or no summary is held. */
export function isShowMoreBlocked(state: GroupData, inFlight: boolean, hasSummary: boolean): boolean {
  return !state.cursor || state.items.length >= HOME_GROUP_ROW_CAP || inFlight || !hasSummary;
}
