import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { isCancelledError } from '@tanstack/react-query';
import { useScopedReads } from '../../app/useScopedReads';
import type { Dispatch, FormEvent, MutableRefObject, RefObject } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router';
import { codePointLength } from '../../lib/textLength';
import { fetchAllItemsPage, type LoadOutcome } from './allItemsLoad';
import { draftFrom, initialPage, pageReducer, type Draft, type PageAction, type PageState } from './allItemsPageState';
import { buildQuery, clearedFilters, cursorStackOf, readContext, type Context } from './allItemsUrl';

type Generation = MutableRefObject<number>;
type Move = (next: Context, cursors: string[]) => void;

/** The context an address names, keyed on its canonical query so that correcting the address never changes the context. */
function useContextFor(search: string): Context {
  const canonical = buildQuery(readContext(search));
  return useMemo(() => readContext(canonical), [canonical]);
}

/** A non-canonical address is corrected by replacing the entry with the canonical one; its cursor stack is reset. */
function useCanonicalAddress(context: Context, search: string, moveTo: Move) {
  useEffect(() => {
    const query = buildQuery(context);
    if (search !== (query ? `?${query}` : '')) moveTo(context, []);
  }, [context, search, moveTo]);
}

/**
 * Loads the page for each visit (after a zero-delay timer, so rapid changes coalesce). A visit is a move that asks for a
 * load: a filter, search or page change, a retry, or a Back or Forward move. Every visit bumps `generationRef`, and a
 * load applies results only while its token is current. A stale cursor restarts once from the first page: the restart
 * loads it directly, and the replace it makes changes the context, which the effect skips.
 */
function useContextLoader(userId: string, householdId: string, onSignedOut: () => void, context: Context, visit: number, moveTo: Move,
  dispatch: Dispatch<PageAction>, generationRef: Generation) {
  const mountedRef = useRef(false);
  const skipNextContextLoadRef = useRef(false);
  const { read, cancel } = useScopedReads(['account', userId, 'household', householdId, 'items', 'all']);
  useEffect(() => {
    mountedRef.current = true;
    const generation = generationRef;
    return () => { mountedRef.current = false; generation.current++; void cancel('page'); };
  }, [generationRef, cancel]);

  const loadPage = useCallback(async (nextContext: Context) => {
    const token = ++generationRef.current;
    dispatch({ type: 'start' });
    async function run(pageContext: Context, allowRestart: boolean, requestToken: number): Promise<void> {
      const query = buildQuery(pageContext);
      const current = () => mountedRef.current && requestToken === generationRef.current;
      // Each visit is its own read; the one it supersedes is cancelled, so its answer is dropped rather than applied.
      void cancel('page');
      let outcome: LoadOutcome;
      try {
        outcome = await read('page', (signal) => fetchAllItemsPage(householdId, pageContext, current, signal));
      } catch (failure) {
        if (isCancelledError(failure)) return;
        throw failure;
      }
      // Navigation can land between the loader's last check and this continuation; recheck before applying anything.
      if (outcome.kind === 'superseded' || !current()) return;
      if (outcome.kind === 'unauthenticated') { onSignedOut(); return; }
      if (outcome.kind === 'stale' && allowRestart) {
        generationRef.current++;
        dispatch({ type: 'notice', shown: true });
        const firstPage = { ...pageContext, cursor: undefined };
        // Only a cursor changes the context; without one the replace leaves it, so there is nothing for the effect to skip.
        skipNextContextLoadRef.current = pageContext.cursor !== undefined;
        moveTo(firstPage, []);
        await run(firstPage, false, generationRef.current);
        return;
      }
      if (outcome.kind === 'ok') dispatch({ type: 'loaded', query, summary: outcome.summary, items: outcome.items, nextCursor: outcome.nextCursor });
      else dispatch({ type: outcome.kind === 'invalidQuery' ? 'invalidQuery' : 'failed', query });
    }
    await run(nextContext, true, token);
  }, [householdId, onSignedOut, dispatch, generationRef, moveTo, read, cancel]);

  useEffect(() => {
    if (skipNextContextLoadRef.current) {
      skipNextContextLoadRef.current = false;
      return;
    }
    // Whatever the previous visit still has in flight must not apply over this one.
    generationRef.current++;
    const timer = window.setTimeout(() => { void loadPage(context); }, 0);
    return () => window.clearTimeout(timer);
  }, [loadPage, context, visit, generationRef]);
}

/** Moves focus to the results after paging, unless the user already moved focus elsewhere while the page loaded. */
function useFocusResultsAfterPaging(page: PageState, focusResultsRef: MutableRefObject<boolean>, resultRef: RefObject<HTMLElement | null>) {
  const { loading, error, items } = page;
  useEffect(() => {
    if (loading || error || !focusResultsRef.current) return;
    const active = document.activeElement;
    const pagingControl = active instanceof HTMLElement && active.matches('[data-all-items-page]');
    if (pagingControl || active === document.body || active === null) resultRef.current?.focus();
    focusResultsRef.current = false;
  }, [loading, error, items, focusResultsRef, resultRef]);
}

/** All items state: the router's address is the context; this owns the loaded page, the form draft and the moves between them. */
export function useAllItems(userId: string, householdId: string, onSignedOut: () => void) {
  const location = useLocation();
  const { search, state } = location;
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const context = useContextFor(search);
  const cursors = cursorStackOf(state);
  const [draft, setDraft] = useState(() => draftFrom(context));
  // Compared by location object, not router key: an entry without a key (a browser fragment entry) is still a move.
  const [seenLocation, setSeenLocation] = useState(location);
  const [visit, setVisit] = useState(0);
  const [page, dispatch] = useReducer(pageReducer, initialPage);
  const generationRef = useRef(0);
  const focusResultsRef = useRef(false);
  const resultRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // Every move replaces the current entry: filters, search, clearing and paging never add a history entry.
  const moveTo: Move = useCallback((next, nextCursors) => {
    const query = buildQuery(next);
    navigate(`/items${query ? `?${query}` : ''}`, { replace: true, state: { allItemsCursors: nextCursors } });
  }, [navigate]);
  // Back or Forward between entries of a screen that stays mounted: the entry's context loads, and the draft and notice
  // follow it, as a new visit to that entry would show them.
  if (seenLocation !== location) {
    setSeenLocation(location);
    if (navigationType === 'POP') {
      setVisit((value) => value + 1);
      setDraft(draftFrom(context));
      dispatch({ type: 'notice', shown: false });
    }
  }
  const retry = useCallback(() => setVisit((value) => value + 1), []);
  useContextLoader(userId, householdId, onSignedOut, context, visit, moveTo, dispatch, generationRef);
  useFocusResultsAfterPaging(page, focusResultsRef, resultRef);
  useCanonicalAddress(context, search, moveTo);
  const onNoHousehold = useCallback(() => dispatch({ type: 'facetHouseholdMissing' }), []);

  // The generation bump is synchronous, so a load already in flight cannot apply its result over the newer address.
  function navigateTo(next: Context, nextCursors: string[]) {
    generationRef.current++;
    dispatch({ type: 'notice', shown: false });
    setVisit((value) => value + 1);
    moveTo(next, nextCursors);
  }
  const update = (changes: Partial<Context>) => navigateTo({ ...context, ...changes, cursor: undefined }, []);
  const actions = {
    retry,
    update,
    setDraft: (changes: Partial<Draft>) => setDraft((current) => ({ ...current, ...changes })),
    editSearch(text: string) {
      setDraft((current) => ({ ...current, search: text }));
      dispatch({ type: 'searchError', shown: false });
    },
    submit(event: FormEvent) {
      event.preventDefault();
      const q = draft.search.trim();
      if (codePointLength(q) > 200) {
        dispatch({ type: 'searchError', shown: true, announce: true });
        searchRef.current?.focus();
        return;
      }
      dispatch({ type: 'searchError', shown: false });
      update({ q: q || undefined });
    },
    clearFilters() {
      setDraft(draftFrom({ status: 'active' }));
      dispatch({ type: 'searchError', shown: false });
      update(clearedFilters);
    },
    goToCursor(cursor: string | undefined, nextCursors: string[]) {
      focusResultsRef.current = true;
      navigateTo({ ...context, cursor }, nextCursors);
    },
  };
  return { context, cursors, draft, page, actions, resultRef, searchRef, onNoHousehold };
}

export type AllItemsActions = ReturnType<typeof useAllItems>['actions'];
