import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '../../../api/generated/api';
import { api } from '../lib/api';
import { SignedOutError } from '../lib/queryClient';

export type Household = components['schemas']['Household'];

export type HouseholdData =
  | { kind: 'loading' }
  | { kind: 'ready'; household: Household }
  | { kind: 'none' }
  | { kind: 'error' };

type HouseholdDataValue = {
  data: HouseholdData;
  /** Load again from the start, showing the loading state. */
  retry: () => void;
  /**
   * Re-read quietly, e.g. after the viewer's own role changed; keeps the screen in place.
   * `viewerRole` is only a hint for the navigation and the Account admin card: it stays stale until the next
   * refresh, so an authoritative refusal (e.g. a `403 admin_required` because another admin demoted the viewer)
   * must call this to correct the rail and the Account card. Screens also call it when they open over a household
   * the shell has already read (see `useHouseholdOnOpen`), so an admin count changed elsewhere reaches their controls.
   */
  refresh: () => void;
};

const HouseholdDataContext = createContext<HouseholdDataValue | null>(null);

/** Household name and the viewer's role, loaded once per signed-in household for the whole shell. */
export function useHouseholdData(): HouseholdDataValue | null {
  return useContext(HouseholdDataContext);
}

/**
 * The shell's household, re-read once when a screen opens over a household the shell has already read, so an admin
 * count changed since then (by another administrator) reaches that screen's controls. A cold open is skipped on
 * purpose: the shell's own first read is still in flight, and a duplicate request would supersede it.
 */
export function useHouseholdOnOpen(): HouseholdDataValue | null {
  const value = useHouseholdData();
  const [knownOnOpen] = useState(() => value?.data.kind === 'ready');
  const refresh = value?.refresh;
  useEffect(() => { if (knownOnOpen) refresh?.(); }, [knownOnOpen, refresh]);
  return value;
}

/**
 * `none` is a household that is no longer readable. A `401` throws `SignedOutError` and any other failure throws too,
 * so TanStack Query keeps the last good household and reports the error instead of emptying the shell.
 */
type HouseholdRead = { kind: 'ready'; household: Household } | { kind: 'none' };

async function readHousehold(householdId: string, signal: AbortSignal): Promise<HouseholdRead> {
  const { data, response } = await api.GET('/api/v1/households/{householdId}', {
    params: { path: { householdId } },
    signal,
  });
  if (data && response.status === 200) return { kind: 'ready', household: data };
  if (response.status === 401) throw new SignedOutError();
  if (response.status === 404) return { kind: 'none' };
  throw new Error(`household read failed with ${response.status}`);
}

/** The account and household both scope the key: a read made for one scope is never shown in another. */
export const householdReadKey = (userId: string, householdId: string | null) => ['account', userId, 'household', householdId] as const;

/**
 * One household request serves the navigation role, the Home heading and the Account admin link.
 * The account and household are part of the key, so a read made for one scope cannot be shown in another.
 * `gcTime: 0` drops the household when its last screen unmounts, so a remount is a cold read as it always was.
 */
export function HouseholdDataProvider({ userId, householdId, onSignedOut, children }: {
  userId: string;
  householdId: string | null;
  onSignedOut: () => void;
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const onSignedOutRef = useRef(onSignedOut);

  useEffect(() => {
    onSignedOutRef.current = onSignedOut;
  }, [onSignedOut]);

  const query = useQuery({
    queryKey: householdReadKey(userId, householdId),
    queryFn: householdId === null ? skipToken : ({ signal }) => readHousehold(householdId, signal),
    gcTime: 0,
    retry: false,
  });

  const signedOut = query.error instanceof SignedOutError;
  useEffect(() => { if (signedOut) onSignedOutRef.current(); }, [signedOut]);

  const retry = useCallback(() => {
    // Reset drops the held household (showing loading) and cancels any read on its way, then reads again.
    void queryClient.resetQueries({ queryKey: householdReadKey(userId, householdId), exact: true });
  }, [queryClient, userId, householdId]);

  const refresh = useCallback(() => {
    if (householdId === null) return;
    // Invalidation cancels a read still on its way, so the newest read is the one that lands. A failed read keeps the
    // last known household on screen, because TanStack Query keeps the data of a query whose refetch errored.
    void queryClient.invalidateQueries({ queryKey: householdReadKey(userId, householdId), exact: true });
  }, [queryClient, userId, householdId]);

  // A refused session keeps the last household on screen (or loading, if nothing was read) until the shell ends it.
  const data = toData(householdId, query.data, query.isError && !signedOut);
  return <HouseholdDataContext value={{ data, retry, refresh }}>{children}</HouseholdDataContext>;
}

/**
 * The last successful read is kept through a failed quiet refresh (`isError` with `data` still present), so only a
 * failure with nothing to show becomes the retryable error state.
 */
function toData(householdId: string | null, read: HouseholdRead | undefined, failed: boolean): HouseholdData {
  if (householdId === null) return { kind: 'none' };
  if (read) return read;
  if (failed) return { kind: 'error' };
  return { kind: 'loading' };
}
