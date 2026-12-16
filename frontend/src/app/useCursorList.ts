import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { hashKey, isCancelledError } from '@tanstack/react-query';
import { nextPage, previousPage } from '../features/members/membersModel';
import { usePagedHeadingFocus } from './usePagedHeadingFocus';
import { useScopedReads } from './useScopedReads';

/** One page of any cursor list; only `ok` carries rows. */
export type PageResult<T> =
  | { kind: 'ok'; items: T[]; nextCursor: string | null }
  | { kind: 'unauthenticated' | 'forbidden' | 'notFound' | 'rejected' | 'error' };

export type CursorListState = 'loading' | 'ready' | 'forbidden' | 'notFound' | 'error';
type Failed = Exclude<PageResult<unknown>, { kind: 'ok' }>;
/** A page to read: the target of a pager click, of a quiet reload, or of a reload's step back. */
type PageTarget = { cursor: string | undefined; stack: string[] };
/**
 * The page a pager click or a reload could not load; its rows stay on screen until the retry succeeds. A retry
 * keeps the read's own mode, so a retried reload still steps back from a page that has emptied meanwhile.
 */
type PageFailure = PageTarget & { stepBack: boolean };

/**
 * How a `404` reads. `retryable` is the household Admin center's account list, where a missing household is a
 * generic failure on the first page and a page retry while paging. `authoritative` is the installation lists,
 * where a missing household is a state of its own and ends the screen.
 */
export type NotFoundPolicy = 'retryable' | 'authoritative';

/**
 * Opt-in focus sharing with another pager on the same screen. While `otherOwns` is true, a settled page drops its
 * heading claim instead of taking focus, so the other pager's page still on its way keeps the user's place.
 * `onActivate` reports a pager click, so the screen knows which pager the user used last.
 */
export type FocusShare = { otherOwns: boolean; onActivate: () => void };

export type CursorListOptions<T> = {
  /**
   * The scope every page read belongs to, e.g. `['account', userId, 'household', householdId, 'accounts']`. Page reads
   * are keyed below it, so cancelling the scope cancels every page on its way.
   */
  queryKey: readonly unknown[];
  /**
   * Reads one page for the cursor and passes the signal to the request; must be stable (a `useCallback`), because a
   * new function restarts the list.
   */
  load: (cursor: string | undefined, signal: AbortSignal) => Promise<PageResult<T>>;
  onSignedOut: () => void;
  onForbidden?: () => void;
  notFound?: NotFoundPolicy;
  /**
   * Opt-in: a failed page drops the pending focus target, so the list heading never takes focus after a failure and the
   * focus the reader has stays where it is (the Members list's behavior). Off by default, which keeps the installation
   * lists exactly as they were.
   */
  dropFocusOnPageFailure?: boolean;
  /** The row identity a replacement matches; only rows the list itself already holds are replaced. */
  keyOf: (item: T) => string;
  /** Opt-in (see FocusShare); absent for every list that does not share its page focus. */
  focusShare?: FocusShare;
};

/**
 * The focus target after a failed page. A screen-ending refusal always drops it; a retryable failure drops it only for
 * lists that opt in, so the installation lists keep their focus as they always have.
 */
function focusAfterFailure(current: HTMLElement | null, endsScreen: boolean, dropFocusOnPageFailure: boolean): HTMLElement | null {
  return endsScreen || dropFocusOnPageFailure ? null : current;
}

/**
 * Reads one page through the list's scope. A read cancelled by a newer one, a scope change or unmount is the only
 * rejection that is dropped; any other throw from `load` is a failed page, so `busy` can never stick on a read that
 * threw.
 */
function useCursorReads<T>(queryKey: readonly unknown[], load: CursorListOptions<T>['load']) {
  const { read, cancel } = useScopedReads(queryKey);
  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; });

  const readPage = useCallback(async (target: string | undefined): Promise<PageResult<T> | 'cancelled'> => {
    // Each read is its own request: a page still on its way is superseded here and its promise rejects as cancelled.
    void cancel('page');
    try {
      return await read('page', (signal) => loadRef.current(target, signal));
    } catch (error) {
      if (isCancelledError(error)) return 'cancelled';
      return { kind: 'error' };
    }
  }, [cancel, read]);

  return { readPage, cancelPages: useCallback(() => cancel('page'), [cancel]) };
}

/**
 * The loaded pages themselves: the first page, quiet paging, a page retry that keeps the rows already on screen, and
 * the quiet reload of the current page (or of the nearest earlier page that still has rows). Leaving the screen or
 * changing the scope cancels whatever is on its way (see useCursorReads). An authoritative refusal empties the list;
 * `forbidden` then runs the caller's session re-read so a stale navigation hint corrects itself.
 */
function useCursorPages<T>({ load, queryKey, onSignedOut, onForbidden, notFound = 'retryable', dropFocusOnPageFailure = false, keyOf, focusShare }: CursorListOptions<T>) {
  const { readPage, cancelPages } = useCursorReads(queryKey, load);
  const scopeHash = useMemo(() => hashKey(queryKey), [queryKey]);
  const [items, setItems] = useState<T[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [stack, setStack] = useState<string[]>([]);
  const [cursor, setCursor] = useState<string | undefined>();
  const [state, setState] = useState<CursorListState>('loading');
  const [pageFailure, setPageFailure] = useState<PageFailure | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pageFocusRef = useRef<HTMLElement | null>(null);
  const handlersRef = useRef({ onSignedOut, onForbidden });
  useEffect(() => { handlersRef.current = { onSignedOut, onForbidden }; });

  const fail = useCallback((page: Failed) => {
    if (page.kind === 'unauthenticated') { handlersRef.current.onSignedOut(); return; }
    const endsScreen = page.kind === 'forbidden' || (page.kind === 'notFound' && notFound === 'authoritative');
    if (!endsScreen) { setState('error'); return; }
    cancelPages();
    setBusy(false);
    setItems([]); setNextCursor(null); setPageFailure(null);
    setState(page.kind === 'forbidden' ? 'forbidden' : 'notFound');
    if (page.kind === 'forbidden') handlersRef.current.onForbidden?.();
  }, [notFound, cancelPages]);

  // The first page. Its cleanup cancels the scope's page reads: a retry, a changed scope or unmount. The scope hash
  // restarts the list when the scope changes, even when the caller passes an equal-looking key with a new identity.
  useEffect(() => {
    (async () => {
      setState('loading'); setPageFailure(null);
      setItems([]); setNextCursor(null); setStack([]); setCursor(undefined); setBusy(false);
      const page = await readPage(undefined);
      if (page === 'cancelled') return; // A newer read, a scope change or unmount owns the screen now.
      if (page.kind === 'ok') {
        setItems(page.items);
        setNextCursor(page.nextCursor);
        setState('ready');
        return;
      }
      fail(page);
    })();
    return () => { void cancelPages(); };
  }, [load, scopeHash, attempt, fail, readPage, cancelPages]);

  usePagedHeadingFocus(pageFocusRef, headingRef, items, busy, focusShare?.otherOwns ?? false);

  /**
   * Reads one page. With `stepBack`, a later page that comes back empty and ends the list is not shown: its rows
   * went away since it was read (deleted, removed, left), so the list steps back page by page to the nearest one
   * that still has rows, or to the first page. A pager click never steps back — it shows the page the reader asked for.
   */
  async function loadPage(target: PageTarget, activated?: HTMLElement, stepBack = false): Promise<void> {
    if (activated) { pageFocusRef.current = activated; focusShare?.onActivate(); }
    setPageFailure(null);
    setBusy(true);
    // A read still on its way is superseded by this one (cancelled inside readPage).
    const page = await readPage(target.cursor);
    if (page === 'cancelled') return;
    setBusy(false);
    if (page.kind !== 'ok') {
      // An authoritative refusal still ends the screen; anything else keeps the current page and offers a retry.
      const endsScreen = page.kind === 'forbidden' || page.kind === 'unauthenticated' || (page.kind === 'notFound' && notFound === 'authoritative');
      pageFocusRef.current = focusAfterFailure(pageFocusRef.current, endsScreen, dropFocusOnPageFailure);
      if (endsScreen) fail(page); else setPageFailure({ ...target, stepBack });
      return;
    }
    if (stepBack && page.items.length === 0 && page.nextCursor === null && target.stack.length > 0) {
      return loadPage(previousPage(target.stack), undefined, true);
    }
    setItems(page.items);
    setNextCursor(page.nextCursor);
    setCursor(target.cursor);
    setStack(target.stack);
    setState('ready');
  }

  const replaceItem = (item: T) => setItems((list) => list.map((row) => (keyOf(row) === keyOf(item) ? item : row)));
  const markForbidden = () => { cancelPages(); setBusy(false); setItems([]); setNextCursor(null); setPageFailure(null); setState('forbidden'); };

  return {
    items, nextCursor, stack, cursor, state, busy, pageFailure, headingRef, pageFocusRef,
    loadPage, retry: () => setAttempt((n) => n + 1), replaceItem, markForbidden,
  };
}

/**
 * The pager the screens render: page steps, the inline page retry, and a quiet reload of the current page that
 * steps back to the nearest earlier page with rows when the current one has emptied.
 */
export function useCursorList<T>(options: CursorListOptions<T>) {
  const pages = useCursorPages(options);
  const { cursor, stack, nextCursor, busy, pageFailure, loadPage, ...rest } = pages;
  const next = (event: MouseEvent<HTMLButtonElement>) => {
    if (nextCursor && !busy) void loadPage(nextPage(stack, cursor, nextCursor), event.currentTarget);
  };
  const previous = (event: MouseEvent<HTMLButtonElement>) => { void loadPage(previousPage(stack), event.currentTarget); };
  const retryPage = () => { if (pageFailure) void loadPage(pageFailure, undefined, pageFailure.stepBack); };
  /** Reads the current page again after a change; an emptied later page steps back to one that still has rows. */
  const reload = () => { void loadPage({ cursor, stack }, undefined, true); };
  return { ...rest, stack, nextCursor, busy, pageFailure, next, previous, retryPage, reload };
}

export type CursorList<T> = ReturnType<typeof useCursorList<T>>;
