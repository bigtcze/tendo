import { useEffect, useRef, useState } from 'react';
import { useRegistrationAvailability } from '../auth/useRegistrationAvailability';
import { addAccount, type DirectAdd } from './adminApi';
import type { NoticeSpec } from './useRoleChange';

/** A refusal that keeps the dialog open; `login` is the username that was sent. */
export type DirectAddFailure = { kind: 'accountNotFound' | 'alreadyAdmin' | 'rateLimited' | 'rejected' | 'error'; login: string };

type Outcomes = {
  onSignedOut: () => void;
  onForbidden: () => void;
  onNotice: (notice: NoticeSpec) => void;
  /** The household's people may have changed, or the household is gone: read them again. */
  onChanged: () => void;
};

/** Speaks an answer that ends the dialog, or returns why the dialog has to stay open. */
function settleDirectAdd(result: DirectAdd, login: string, out: Outcomes): DirectAddFailure | null {
  switch (result.kind) {
    case 'added':
    case 'unchanged':
      out.onChanged();
      out.onNotice(
        result.kind === 'added'
          ? { key: 'install.notice.added', params: { login: result.account.login }, tone: 'success' }
          : { key: 'install.notice.alreadyAssigned', params: { login: result.account.login }, tone: 'neutral' },
      );
      return null;
    case 'unavailable':
      out.onNotice({ key: 'members.add.unavailable', tone: 'neutral' });
      return null;
    case 'notFound':
      out.onChanged();
      return null;
    case 'forbidden':
      out.onForbidden();
      return null;
    case 'unauthenticated':
      out.onSignedOut();
      return null;
    default:
      return { kind: result.kind, login };
  }
}

/**
 * The household administrator's direct add of an existing account (ADR 0029): one exact username, always the member
 * role, no search. The server refuses it while anyone can create an account, so it is not offered then, and
 * `registrationOpen` lets the list say why. An unread setting still offers it, and the server's answer decides.
 */
export function useDirectAdd(householdId: string, outcomes: Outcomes) {
  const availability = useRegistrationAvailability();
  const [refusedByServer, setRefusedByServer] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<DirectAddFailure | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const busyRef = useRef(false);
  const mountedRef = useRef(false);
  const outcomesRef = useRef(outcomes);

  useEffect(() => {
    outcomesRef.current = outcomes;
  });
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  function start(trigger: HTMLElement) {
    triggerRef.current = trigger;
    setFailure(null);
    setOpen(true);
  }

  function cancel() {
    if (!busyRef.current) setOpen(false);
  }

  async function submit(login: string) {
    if (!login || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFailure(null);
    const result = await addAccount(householdId, login);
    busyRef.current = false;
    if (!mountedRef.current) return;
    setBusy(false);
    if (result.kind === 'unavailable') setRefusedByServer(true);
    const refused = settleDirectAdd(result, login, outcomesRef.current);
    if (refused) setFailure(refused);
    else setOpen(false);
  }

  const offered = !refusedByServer && (availability === 'disabled' || availability === 'unknown');
  return {
    offered,
    registrationOpen: availability === 'enabled',
    open,
    busy,
    failure,
    triggerRef,
    start,
    cancel,
    submit,
    editLogin: () => setFailure(null),
  };
}

export type DirectAddState = ReturnType<typeof useDirectAdd>;
