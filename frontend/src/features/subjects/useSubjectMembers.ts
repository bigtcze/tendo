import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { readMemberList } from '../items/collectMembers';
import { useSignedOutOnError } from '../../lib/queryClient';
import type { Member } from '../members/membersApi';

const NO_MEMBERS: Member[] = [];

/**
 * Members are needed to label member persons and to choose a transfer target, so they are read on mount and again for
 * every editor: opened, closed, or saved under a new version. The editor's subject and version are part of the query
 * key, so each change is a new read and a read still on its way for the previous key is aborted. The list on screen
 * is kept until the new read answers, so row labels do not blank while it runs; a failed read leaves it empty and not
 * loaded, so no transfer target is offered.
 */
export function useSubjectMembers(
  userId: string,
  householdId: string,
  editing: { subject: { id: string }; etag: string } | null,
  onSignedOut: () => void,
) {
  const query = useQuery({
    queryKey: ['account', userId, 'household', householdId, 'subjects', 'members', editing?.subject.id ?? null, editing?.etag ?? null],
    queryFn: ({ signal }) => readMemberList(householdId, signal),
    placeholderData: keepPreviousData,
  });
  useSignedOutOnError(query.error, onSignedOut);
  // A list kept on screen while its read is on its way is not loaded: the transfer picker stays hidden until the read
  // for the current editor answers, so no target is offered from the previous editor's answer.
  return { members: query.data ?? NO_MEMBERS, membersLoaded: query.data !== undefined && !query.isPlaceholderData };
}
