import { useEffect, useRef } from 'react';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { SignedOutError } from '../../lib/queryClient';
import type { Member } from '../members/membersApi';
import { readMemberList } from './collectMembers';
import { listActiveSubjects, type Subject, type SubjectsResult } from './itemsApi';

export type Facet<T> = { state: 'loading' | 'ready' | 'failed'; values: T[] };
export type AllItemsFacets = { subjects: Facet<Subject>; members: Facet<Member> };

const MAX_FACET_PAGES = 20;
const NO_VALUES: never[] = [];

/**
 * Every page of one subject list. A refused session throws `SignedOutError`; any other non-ok answer is thrown as it
 * came, so its `kind` (such as `noHousehold`) reaches the screen.
 */
async function walkSubjects(householdId: string, archived: boolean, signal: AbortSignal): Promise<Subject[]> {
  const subjects: Subject[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_FACET_PAGES; page++) {
    const result: SubjectsResult = await listActiveSubjects(householdId, archived, cursor, signal);
    if (result.kind === 'unauthenticated') throw new SignedOutError();
    if (result.kind !== 'ok') throw result;
    subjects.push(...result.subjects);
    if (!result.nextCursor) return subjects;
    cursor = result.nextCursor;
  }
  throw new Error('Subject page limit reached');
}

/** Active subjects, then the archived ones not already listed: a filter offers every subject the list can show. */
async function readSubjectFacet(householdId: string, signal: AbortSignal): Promise<Subject[]> {
  const active = await walkSubjects(householdId, false, signal);
  const archived = await walkSubjects(householdId, true, signal);
  return [...active, ...archived.filter((subject) => !active.some((entry) => entry.id === subject.id))];
}

/** A facet is `ready` with its values, `loading` before its first answer, and `failed` while keeping the values it had. */
function facetOf<T>(query: UseQueryResult<T[]>): Facet<T> {
  const state = query.isError ? 'failed' : query.data ? 'ready' : 'loading';
  return { state, values: query.data ?? NO_VALUES };
}

/** The `kind` a failed read was refused with, when it has one (a list the household cannot show). */
const refusalKind = (error: unknown): string | undefined => (error as { kind?: string } | null)?.kind;

/**
 * The subject and member filter choices, one query each per account and household. A failed facet hides only its own
 * filter, and keeps the values it already had so rows still resolve names. A refused session ends once through
 * `onSignedOut`; leaving the screen or changing household aborts both walks.
 */
export function useAllItemsFacets(userId: string, householdId: string, onSignedOut: () => void, onNoHousehold: () => void): AllItemsFacets {
  const onSignedOutRef = useRef(onSignedOut);
  const onNoHouseholdRef = useRef(onNoHousehold);
  useEffect(() => { onSignedOutRef.current = onSignedOut; onNoHouseholdRef.current = onNoHousehold; }, [onSignedOut, onNoHousehold]);

  const subjects = useQuery({
    queryKey: ['account', userId, 'household', householdId, 'items', 'facets', 'subjects'],
    queryFn: ({ signal }) => readSubjectFacet(householdId, signal),
  });
  const members = useQuery({
    queryKey: ['account', userId, 'household', householdId, 'items', 'facets', 'members'],
    queryFn: ({ signal }) => readMemberList(householdId, signal),
  });

  const errors = [subjects.error, members.error];
  const signedOut = errors.some((error) => error instanceof SignedOutError);
  useEffect(() => { if (signedOut) onSignedOutRef.current(); }, [signedOut]);
  const noHousehold = errors.some((error) => refusalKind(error) === 'noHousehold');
  useEffect(() => { if (noHousehold) onNoHouseholdRef.current(); }, [noHousehold]);

  return { subjects: facetOf(subjects), members: facetOf(members) };
}
