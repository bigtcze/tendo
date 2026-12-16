import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { answerUnlessCancelled, type ScopedRead } from '../../app/useScopedReads';
import { listSubjects, type Subject } from './subjectsApi';
import type { SubmitOutcome } from './SubjectForm';
import { insertById, type ListState } from './subjectsModel';

type RefreshAfterCreateContext = {
  householdId: string;
  subject: Subject;
  /** The list's write gate: bumped as before, so a write continuation that started earlier is still discarded. */
  generation: MutableRefObject<number>;
  /** The list's scoped read and its cancel: a newer page, reload, view switch or leaving the screen drops this refresh. */
  read: ScopedRead;
  cancel: (part: string) => unknown;
  form: number;
  finishAdd: (form: number, subject: Subject) => SubmitOutcome;
  setLoadingMore: Dispatch<SetStateAction<boolean>>;
  pagingFocus: MutableRefObject<HTMLElement | null>;
  pageLoad: MutableRefObject<number>;
  setCursorStack: Dispatch<SetStateAction<string[]>>;
  setCurrentCursor: Dispatch<SetStateAction<string | undefined>>;
  setList: Dispatch<SetStateAction<ListState>>;
  onSignedOut: () => void;
};

/**
 * Re-reads the active list after a create. A refresh cancelled by a newer read is dropped: the list is not touched,
 * and the add still finishes against its own form.
 */
export async function refreshAfterCreate(ctx: RefreshAfterCreateContext): Promise<SubmitOutcome> {
  ++ctx.generation.current;
  void ctx.cancel('page');
  ctx.setLoadingMore(false);
  ctx.pagingFocus.current = null;
  const refreshed = await answerUnlessCancelled(ctx.read('page', (signal) => listSubjects(ctx.householdId, { archived: false }, signal)));
  if (!refreshed) return ctx.finishAdd(ctx.form, ctx.subject);
  if (refreshed.kind === 'unauthenticated') {
    ctx.onSignedOut();
    return { kind: 'handled' };
  }
  if (refreshed.kind === 'ok') {
    ctx.pageLoad.current += 1;
    ctx.setCursorStack([]);
    ctx.setCurrentCursor(undefined);
    const refreshedItems = refreshed.nextCursor || ctx.subject.archived
      ? refreshed.items
      : insertById(refreshed.items, ctx.subject);
    ctx.setList({ kind: 'ready', items: refreshedItems, nextCursor: refreshed.nextCursor });
  }
  return ctx.finishAdd(ctx.form, ctx.subject);
}
