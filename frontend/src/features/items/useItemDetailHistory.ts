import { useCallback, useRef, useState, type RefObject } from 'react';
import { listCompletions, type Completion } from './itemsApi';
import { answerUnlessCancelled } from '../../app/useScopedReads';
import type { DetailReads } from './useItemDetail';

const HISTORY_PAGE_SIZE = 20;

type Options = {
  headingRef: RefObject<HTMLHeadingElement | null>; sectionRef: RefObject<HTMLElement | null>;
  householdId: string; itemId: string; onSignedOut: () => void;
  /** The detail screen's scoped reads; a newer page or a reload cancels the page still on its way. */
  reads: DetailReads;
};

/** Item history as replacement pages of 20, newest first, with a cursor stack for Previous / Next / First page. */
export function useItemDetailHistory({ headingRef, sectionRef, householdId, itemId, onSignedOut, reads }: Options) {
  const [history, setHistory] = useState<Completion[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  /** A user page change is loading: the paging navigation stays mounted for it even when the stack is back at page 1. */
  const [paging, setPaging] = useState(false);
  const focusAfterPage = useRef(false);

  const load = useCallback(async (cursor: string | null = null) => {
    // Only one page is current: the one it supersedes is cancelled, so its answer never lands.
    void reads.cancel('history');
    setState('loading');
    const result = await answerUnlessCancelled(reads.read('history', (signal) => listCompletions(householdId, itemId, cursor ?? undefined, { order: 'newest', limit: HISTORY_PAGE_SIZE }, signal)));
    if (!result) return;
    setPaging(false);
    if (result.kind === 'unauthenticated') { onSignedOut(); return; }
    const moveFocus = focusAfterPage.current; focusAfterPage.current = false;
    if (result.kind !== 'ok') { setState('error'); return; }
    setHistory(result.completions); setState('ready'); setNextCursor(result.nextCursor);
    // The pressed control is disabled while its page loads, so focus falls to the body (or stays in History);
    // reclaim it on the heading only then, never from elsewhere in the app.
    const active = document.activeElement;
    if (moveFocus && (!active || active === document.body || sectionRef.current?.contains(active))) headingRef.current?.focus();
  }, [householdId, itemId, reads, onSignedOut, headingRef, sectionRef]);

  /** Cancels any page in flight and returns to an empty first page; called when the item reloads. */
  const reset = useCallback(() => {
    void reads.cancel('history');
    focusAfterPage.current = false;
    setHistory([]); setState('loading'); setCursors([null]); setNextCursor(null); setPaging(false);
  }, [reads]);

  function showPage(cursor: string | null) {
    focusAfterPage.current = true;
    void load(cursor);
  }
  function changePage(cursor: string | null) {
    setPaging(true);
    showPage(cursor);
  }
  /** Next page: the next 20 earlier completions. */
  function next() {
    if (!nextCursor || state === 'loading') return;
    const cursor = nextCursor;
    setCursors((stack) => [...stack, cursor]);
    changePage(cursor);
  }
  function previous() {
    if (cursors.length <= 1 || state === 'loading') return;
    const stack = cursors.slice(0, -1);
    setCursors(stack);
    changePage(stack[stack.length - 1] ?? null);
  }
  function first() {
    if (cursors.length <= 1 || state === 'loading') return;
    setCursors([null]);
    changePage(null);
  }
  function retry() {
    showPage(cursors.at(-1) ?? null);
  }

  return { history, state, cursors, nextCursor, paging, load, reset, next, previous, first, retry };
}

export type ItemDetailHistoryState = ReturnType<typeof useItemDetailHistory>;
