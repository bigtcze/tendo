import { useEffect, useRef, useState, type RefObject } from 'react';
import type { NoticeSpec } from '../admin/useRoleChange';
import type { DirectoryAccount } from './instanceAdminApi';
import { type AdminAccountRename, renameAdminAccount } from './instanceAdminRename';

/**
 * Why the dialog is still open after the server answered. `invalid` and `unavailable` belong on the login field; every
 * other one is a calm sentence under the field, and the reader decides whether to try again.
 */
export type RenameFailure = {
  kind: 'invalid' | 'unavailable' | 'rejected' | 'error';
};

type Outcomes = {
  /** The signed-in account: renaming it changes the login the shell shows. */
  viewerId: string;
  /** The search the list shows: a renamed row that no longer matches it leaves the list, and focus must go somewhere. */
  needle: string;
  onSignedOut: () => void;
  /** An authoritative refusal of the installation grant: the screen drops its rows and the shell re-reads the session. */
  onForbidden: () => void;
  onNotice: (notice: NoticeSpec) => void;
  /** Read the list again: the server, not this dialog, decides what the login is now. */
  onReload: () => void;
  /** The viewer renamed their own account: the shell's login must be read again from the session. */
  onOwnLoginChanged: () => void;
  /** Where the focus goes when the row it was about is gone or stale; otherwise the dialog returns to its trigger. */
  landingRef: RefObject<HTMLElement | null>;
};

type Settle = {
  account: DirectoryAccount;
  result: AdminAccountRename;
  out: Outcomes;
  setTarget: (next: DirectoryAccount | null) => void;
  setFailure: (next: RenameFailure | null) => void;
  returnFocusRef: { current: HTMLElement | null };
};

/**
 * Applies the server's answer. A landed rename and a stale or gone account close the dialog and read the list again; a
 * refused grant or ended session leaves the screen; every other refusal keeps the dialog and what was typed.
 */
function settle({ account, result, out, setTarget, setFailure, returnFocusRef }: Settle) {
  if (result.kind === 'ok') {
    setTarget(null);
    // The row's own control is gone when the new username no longer matches the search: the list heading takes over.
    if (!matches(result.login, out.needle)) returnFocusRef.current = out.landingRef.current;
    out.onNotice({ key: 'install.notice.renamed', params: { login: result.login }, tone: 'success' });
    if (account.userId === out.viewerId) out.onOwnLoginChanged();
    out.onReload();
    return;
  }
  // The rule was not met on an account that is not renameable here, or the stored username moved on: the reader saw a
  // stale row. Close and read the server's list again; retrying the same request cannot succeed.
  if (result.kind === 'changed' || result.kind === 'notRenameable') {
    returnFocusRef.current = out.landingRef.current;
    setTarget(null);
    out.onNotice({
      key: result.kind === 'changed' ? 'install.notice.renameChanged' : 'install.notice.renameNotRenameable',
      tone: 'neutral',
    });
    out.onReload();
    return;
  }
  if (result.kind === 'unauthenticated') {
    out.onSignedOut();
    return;
  }
  // The grant is gone: the dialog cannot stay over a screen that has nothing left to administer.
  if (result.kind === 'forbidden') {
    setTarget(null);
    out.onForbidden();
    return;
  }
  if (result.kind === 'notFound') {
    returnFocusRef.current = out.landingRef.current;
    setTarget(null);
    out.onNotice({ key: 'install.notice.renameGone', tone: 'neutral' });
    out.onReload();
    return;
  }
  if (result.kind === 'invalid') {
    setFailure({ kind: 'invalid' });
    return;
  }
  if (result.kind === 'unavailable') {
    setFailure({ kind: 'unavailable' });
    return;
  }
  setFailure({ kind: result.kind });
}

/** Whether a username is a hit for the submitted search: the same case-insensitive substring the server matches. */
function matches(login: string, needle: string) {
  return needle === '' || login.toLowerCase().includes(needle.toLowerCase());
}

/**
 * One installation account whose login is being renamed. Only the login changes, so nothing is removed locally and the
 * list is read again after every answer that could have changed the server. A refusal that changed nothing keeps the
 * dialog and what was typed; a stale login closes it, because the list it came from is no longer the server's truth.
 */
export function useAccountRename(outcomes: Outcomes) {
  const [target, setTarget] = useState<DirectoryAccount | null>(null);
  const [login, setLogin] = useState('');
  const [failure, setFailure] = useState<RenameFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const triggerRef = useRef<HTMLElement | null>(null);
  /** Set only when the row it was about is stale or gone; a rename that landed returns to the row's own control. */
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const busyRef = useRef(false);
  const outcomesRef = useRef(outcomes);
  const mountedRef = useRef(false);

  useEffect(() => {
    outcomesRef.current = outcomes;
  });
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** Opens the dialog for one trigger on a clean slate: the current login prefilled, no refusal left over. */
  function request(account: DirectoryAccount, trigger: HTMLElement) {
    if (busyRef.current) return;
    triggerRef.current = trigger;
    returnFocusRef.current = null;
    setTarget(account);
    setLogin(account.login);
    setFailure(null);
  }

  /** Typing corrects an answer about the field; any other refusal stays until the next attempt. */
  function edit(value: string) {
    setLogin(value);
    if (failure?.kind === 'invalid' || failure?.kind === 'unavailable') setFailure(null);
  }

  function cancel() {
    if (busyRef.current) return;
    setTarget(null);
  }

  async function confirm() {
    if (!target || busyRef.current) return;
    const account = target;
    const wanted = login;
    busyRef.current = true;
    setBusy(true);
    setFailure(null);
    const result = await renameAdminAccount(account.userId, wanted, account.login);
    busyRef.current = false;
    if (!mountedRef.current) return;
    // Read after the await: the screen may have handed over new outcomes while the request was running.
    const out = outcomesRef.current;
    setBusy(false);
    settle({ account, result, out, setTarget, setFailure, returnFocusRef });
  }

  return { target, login, failure, busy, triggerRef, returnFocusRef, request, edit, cancel, confirm };
}

export type AccountRename = ReturnType<typeof useAccountRename>;
