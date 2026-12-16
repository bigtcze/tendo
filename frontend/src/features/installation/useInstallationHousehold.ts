import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useHouseholdData } from '../../app/HouseholdData';
import { SignedOutError } from '../../lib/queryClient';
import { useHouseholdLifecycle } from '../admin/useHouseholdLifecycle';
import type { NoticeSpec } from '../admin/useRoleChange';
import { deleteAdminHousehold, readAdminHousehold, renameAdminHousehold, type AdminHousehold } from './instanceAdminApi';

/** A read the installation grant refused: the owning screen re-reads the session once. */
class RecordForbidden extends Error {}

/**
 * This household's own record: its current name, the advisory `deletable` and `adminCount`. The list read cannot supply
 * them, so the screen reads them once per visit, takes the server's answer after a rename, and reads again after a role
 * change or removal (`reload`) so the count stays current. A refusal here is left to the list, which already answers the
 * same grant and not-found cases. The query belongs to the viewer's account and this household, so leaving the screen
 * or switching household aborts a read still on its way.
 */
export function useHouseholdRecord(viewerId: string, householdId: string, { onSignedOut, onForbidden }: { onSignedOut: () => void; onForbidden: () => void }) {
  const queryClient = useQueryClient();
  const key = useMemo(() => ['account', viewerId, 'installation', 'household', householdId, 'record'] as const, [viewerId, householdId]);
  const outRef = useRef({ onSignedOut, onForbidden });
  useEffect(() => { outRef.current = { onSignedOut, onForbidden }; });
  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const result = await readAdminHousehold(householdId, signal);
      if (result.kind === 'ok') return result.household;
      if (result.kind === 'unauthenticated') throw new SignedOutError();
      if (result.kind === 'forbidden') throw new RecordForbidden();
      throw new Error(`household record ${result.kind}`);
    },
  });
  // Keyed on the error, not a flag: each refusal is a new error, so each one ends the session or re-reads it, once.
  const { error, refetch } = query;
  useEffect(() => {
    if (error instanceof SignedOutError) outRef.current.onSignedOut();
    else if (error instanceof RecordForbidden) outRef.current.onForbidden();
  }, [error]);
  const reload = useCallback(() => { void refetch(); }, [refetch]);
  // The server's answer to a rename is the record now; no read is needed for it.
  const set = useCallback((household: AdminHousehold) => { queryClient.setQueryData(key, household); }, [queryClient, key]);
  return { record: query.data ?? null, set, reload };
}

/**
 * The screen's live notice. An action that opened this screen — a self change whose session read moved the default
 * household, or a household just created — remounts or mounts it, so the shell hands the notice back with
 * `handoffNotice`: it is this screen's first notice, and the heading takes the focus the change left on the document.
 * Every other outcome is announced here directly.
 */
export function useLiveNotice(handoffNotice: NoticeSpec | null, headingRef: RefObject<HTMLHeadingElement | null>, onDone: () => void) {
  const [notice, setNotice] = useState<NoticeSpec | null>(handoffNotice);
  useEffect(() => {
    if (!handoffNotice) return;
    // The change took the focus with the element it lived on; the heading says where the reader still is.
    const active = document.activeElement;
    if (active === null || active === document.body) headingRef.current?.focus();
    onDone();
  }, [handoffNotice, onDone, headingRef]);
  return { notice, announce: setNotice };
}

/**
 * Rename and permanent deletion for the household this screen shows, through the installation's routes. A rename of
 * the viewer's current household also refreshes the shell, so the rail, switcher and Home heading follow the name.
 */
export function useInstallationHouseholdLifecycle({ householdId, defaultHouseholdId, list, record, announce, onSignedOut, onForbidden, onDeleted }: {
  householdId: string;
  defaultHouseholdId: string | null;
  list: { reload: () => void; markForbidden: () => void };
  record: ReturnType<typeof useHouseholdRecord>;
  announce: (notice: NoticeSpec) => void;
  onSignedOut: () => void;
  onForbidden: () => void;
  onDeleted: () => void;
}) {
  const shell = useHouseholdData();
  return useHouseholdLifecycle<AdminHousehold>({
    householdId,
    onSignedOut,
    onNotice: announce,
    onReload: () => { list.reload(); record.reload(); },
    onForbidden: () => { list.markForbidden(); onForbidden(); },
    onRenamed: (renamed) => {
      record.set(renamed);
      if (defaultHouseholdId === householdId) shell?.refresh();
    },
    onDeleted,
    read: readAdminHousehold,
    rename: renameAdminHousehold,
    remove: deleteAdminHousehold,
  });
}
