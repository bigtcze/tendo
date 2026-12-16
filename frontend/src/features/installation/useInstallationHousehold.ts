import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { useHouseholdData } from '../../app/HouseholdData';
import { answerUnlessCancelled, useScopedReads } from '../../app/useScopedReads';
import { useHouseholdLifecycle } from '../admin/useHouseholdLifecycle';
import type { NoticeSpec } from '../admin/useRoleChange';
import { deleteAdminHousehold, readAdminHousehold, renameAdminHousehold, type AdminHousehold } from './instanceAdminApi';

/**
 * This household's own record: its current name, the advisory `deletable` and `adminCount`. The list read cannot supply
 * them, so the screen reads them once per visit, takes the server's answer after a rename, and reads again after a role
 * change or removal (`reload`) so the count stays current. A refusal here is left to the list, which already answers the
 * same grant and not-found cases. The read belongs to the viewer's account and this household, so leaving the screen or
 * switching household cancels it.
 */
export function useHouseholdRecord(viewerId: string, householdId: string, { onSignedOut, onForbidden }: { onSignedOut: () => void; onForbidden: () => void }) {
  const [record, setRecord] = useState<AdminHousehold | null>(null);
  const [attempt, setAttempt] = useState(0);
  const outRef = useRef({ onSignedOut, onForbidden });
  const { read, cancel } = useScopedReads(['account', viewerId, 'installation', 'household', householdId]);
  useEffect(() => { outRef.current = { onSignedOut, onForbidden }; });
  useEffect(() => {
    void answerUnlessCancelled(read('record', (signal) => readAdminHousehold(householdId, signal))).then((result) => {
      // Cancelled by a reload, a household change or leaving the screen: that read owns the record now.
      if (result === undefined) return;
      if (result.kind === 'ok') setRecord(result.household);
      else if (result.kind === 'unauthenticated') outRef.current.onSignedOut();
      else if (result.kind === 'forbidden') outRef.current.onForbidden();
    });
    return () => { void cancel('record'); };
  }, [householdId, attempt, read, cancel]);
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { record, set: setRecord, reload };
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
