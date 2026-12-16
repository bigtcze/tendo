import { useCallback, useEffect, useRef, useState } from 'react';
import { answerUnlessCancelled, useScopedReads } from '../../app/useScopedReads';
import { listSubjects, type Subject } from './subjectsApi';
import { replaceById, type ListState } from './subjectsModel';
import { useSubjectPaging } from './useSubjectPaging';

/**
 * The People list. Its page reads are scoped under the account, household and archived filter: a reload, a page
 * change, a view switch or leaving the screen cancels the read still on its way, so its late answer never lands.
 * `generation` no longer discards reads; it stays only as the write continuations' gate (a reload or view switch
 * that happened while a write was pending).
 */
export function useSubjectList(userId: string, householdId: string, onSignedOut: () => void) {
  const [showArchived, setShowArchived] = useState(false);
  const [list, setList] = useState<ListState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [mutationPending, setMutationPending] = useState(false);
  const [cursorStack, setCursorStack] = useState<string[]>([]);
  const [currentCursor, setCurrentCursor] = useState<string | undefined>();
  const [actionFailed, setActionFailed] = useState(false);
  const pageLoad = useRef(0);
  const pagingFocus = useRef<HTMLElement | null>(null);
  const generation = useRef(0);
  const focusKey = useRef<string | null>(null);
  const { read, cancel } = useScopedReads(['account', userId, 'household', householdId, 'subjects', showArchived ? 'archived' : 'active']);

  useEffect(() => {
    // A write continuation that started under the previous filter or reload is still discarded (write gate only).
    generation.current += 1;
    void (async () => {
      const result = await answerUnlessCancelled(read('page', (signal) => listSubjects(householdId, { archived: showArchived }, signal)));
      if (!result) return;
      if (result.kind === 'unauthenticated') onSignedOut();
      else if (result.kind === 'ok') {
        pageLoad.current += 1;
        setList({ kind: 'ready', items: result.items, nextCursor: result.nextCursor });
      }
      else if (result.kind === 'noHousehold') setList({ kind: 'noHousehold' });
      else setList({ kind: 'error' });
    })();
    return () => { void cancel('page'); };
  }, [householdId, showArchived, attempt, onSignedOut, read, cancel]);

  const reload = useCallback(() => {
    generation.current += 1;
    void cancel('page');
    setLoadingMore(false);
    setMutationPending(false);
    pagingFocus.current = null;
    setCursorStack([]);
    setCurrentCursor(undefined);
    focusKey.current = null;
    setAttempt((n) => n + 1);
  }, [cancel]);

  function retryLoad() {
    setLoadingMore(false);
    setCursorStack([]);
    setCurrentCursor(undefined);
    setList({ kind: 'loading' });
    reload();
  }

  function updateRow(subject: Subject) {
    setList((current) => (current.kind === 'ready' ? { ...current, items: replaceById(current.items, subject) } : current));
  }

  async function reloadPage(cursor: string | undefined, stack: string[], focusId: string) {
    generation.current += 1;
    void cancel('page');
    const result = await answerUnlessCancelled(read('page', (signal) => listSubjects(householdId, { archived: showArchived, cursor }, signal)));
    if (!result) return;
    if (result.kind === 'unauthenticated') { onSignedOut(); return; }
    if (result.kind === 'ok') {
      pageLoad.current += 1;
      const target = result.items.find((s) => s.id === focusId) ?? result.items[0];
      focusKey.current = target ? `row:${target.id}` : null;
      setCursorStack(stack);
      setCurrentCursor(cursor);
      setList({ kind: 'ready', items: result.items, nextCursor: result.nextCursor });
    } else setActionFailed(true);
  }

  const paging = useSubjectPaging({ householdId, showArchived, list, cursorStack, currentCursor, generation, read, cancel,
    pagingFocus, pageLoad, setLoadingMore, setActionFailed, setCursorStack, setCurrentCursor, setList, onSignedOut });
  return {
    showArchived, setShowArchived, list, setList, loadingMore, setLoadingMore, mutationPending, setMutationPending,
    cursorStack, setCursorStack, currentCursor, setCurrentCursor, pageLoad, pagingFocusRef: pagingFocus, generationRef: generation, focusKeyRef: focusKey,
    reload, retryLoad, updateRow, reloadPage, actionFailed, setActionFailed, read, cancel, ...paging,
  };
}
