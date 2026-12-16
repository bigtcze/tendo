import { useEffect, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { answerUnlessCancelled, useScopedReads, type ScopedRead } from '../../app/useScopedReads';
import { listMembers, type Member } from '../members/membersApi';
import { listActiveSubjects, type Subject } from './itemsApi';

export type Facet<T> = { state: 'loading' | 'ready' | 'failed'; values: T[] };
export type AllItemsFacets = { subjects: Facet<Subject>; members: Facet<Member> };
type Page<T> = { kind: 'ok'; values: T[]; nextCursor: string | null } | { kind: string };

async function loadAllPages<T>(fetchPage: (cursor?: string) => Promise<Page<T>>, limitMessage: string): Promise<T[]> {
  const values: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const result = await fetchPage(cursor);
    if (!('values' in result)) throw result;
    values.push(...result.values);
    if (!result.nextCursor) return values;
    cursor = result.nextCursor;
  }
  throw new Error(limitMessage);
}

function loadSubjects(read: ScopedRead, householdId: string, archived: boolean): Promise<Subject[]> {
  return loadAllPages(async (cursor) => {
    const result = await read(`subjects-${archived}`, (signal) => listActiveSubjects(householdId, archived, cursor, signal));
    return result.kind === 'ok' ? { kind: 'ok', values: result.subjects, nextCursor: result.nextCursor } : result;
  }, 'Subject page limit reached');
}

async function loadActiveAndArchivedSubjects(read: ScopedRead, householdId: string): Promise<Subject[]> {
  const active = await loadSubjects(read, householdId, false);
  const archived = await loadSubjects(read, householdId, true);
  return [...active, ...archived.filter((subject) => !active.some((entry) => entry.id === subject.id))];
}

function loadMembers(read: ScopedRead, householdId: string): Promise<Member[]> {
  return loadAllPages(async (cursor) => {
    const result = await read('members', (signal) => listMembers(householdId, cursor, signal));
    return result.kind === 'ok' ? { kind: 'ok', values: result.items, nextCursor: result.nextCursor } : result;
  }, 'Member page limit reached');
}

/**
 * Loads the subject and member filter choices once per household; a failed facet hides only its own filter. Leaving the
 * screen or changing household cancels both walks, so their late pages are never applied.
 */
export function useAllItemsFacets(userId: string, householdId: string, onSignedOut: () => void, onNoHousehold: () => void): AllItemsFacets {
  const [subjects, setSubjects] = useState<Facet<Subject>>({ state: 'loading', values: [] });
  const [members, setMembers] = useState<Facet<Member>>({ state: 'loading', values: [] });
  const { read, cancel } = useScopedReads(['account', userId, 'household', householdId, 'items', 'facets']);
  useEffect(() => {
    // `cancelled` is kept beside the cleanup cancels: a walk that already resolved runs its `then` after cleanup, which a cancel cannot reach.
    let cancelled = false;
    function track<T>(load: Promise<T[]>, set: Dispatch<SetStateAction<Facet<T>>>) {
      // A walk cancelled by cleanup resolves to `undefined` and sets nothing.
      void answerUnlessCancelled(load).then((values) => { if (values !== undefined && !cancelled) set({ state: 'ready', values }); }).catch((failure: { kind?: string }) => {
        if (failure.kind === 'unauthenticated') onSignedOut();
        if (failure.kind === 'noHousehold') onNoHousehold();
        // Keep values from an earlier load so existing rows still resolve subject and member names.
        set((facet) => ({ state: 'failed', values: facet.values }));
      });
    }
    track(loadActiveAndArchivedSubjects(read, householdId), setSubjects);
    track(loadMembers(read, householdId), setMembers);
    return () => { cancelled = true; void cancel('subjects-false'); void cancel('subjects-true'); void cancel('members'); };
  }, [householdId, userId, onSignedOut, onNoHousehold, read, cancel]);
  return { subjects, members };
}
