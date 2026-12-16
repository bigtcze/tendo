import { listMembers, type Member } from '../members/membersApi';

const MAX_MEMBER_PAGES = 20;

export type MemberCollection = { kind: 'ok'; members: Member[] } | { kind: 'stale' } | { kind: 'unauthenticated' } | { kind: 'unavailable' };

/**
 * Walks the member list up to 20 pages under one signal. An aborted walk stops after the page in flight and is `stale`;
 * a failed page or a list longer than the cap is `unavailable`.
 */
export async function collectMembers(householdId: string, signal?: AbortSignal): Promise<MemberCollection> {
  const members: Member[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_MEMBER_PAGES; page++) {
    const listed = await listMembers(householdId, cursor, signal);
    if (signal?.aborted) return { kind: 'stale' };
    if (listed.kind === 'unauthenticated') return { kind: 'unauthenticated' };
    if (listed.kind !== 'ok') return { kind: 'unavailable' };
    members.push(...listed.items);
    if (!listed.nextCursor) return { kind: 'ok', members };
    cursor = listed.nextCursor;
  }
  return { kind: 'unavailable' };
}
