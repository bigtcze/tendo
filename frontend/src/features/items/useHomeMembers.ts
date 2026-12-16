import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { SignedOutError } from '../../lib/queryClient';
import type { Member } from '../members/membersApi';
import { readMemberList } from './collectMembers';

const NO_MEMBERS: Member[] = [];

/**
 * The household's members for Home's assignee names, one query per account and household. Changing household leaves
 * the previous household's members behind (its query is a different key), and leaving Home aborts the walk.
 */
export function useHomeMembers(householdId: string, onSignedOut: () => void, userId: string) {
  const onSignedOutRef = useRef(onSignedOut);
  useEffect(() => { onSignedOutRef.current = onSignedOut; }, [onSignedOut]);
  const query = useQuery({
    queryKey: ['account', userId, 'household', householdId, 'items', 'members'],
    queryFn: ({ signal }) => readMemberList(householdId, signal),
  });
  const signedOut = query.error instanceof SignedOutError;
  useEffect(() => { if (signedOut) onSignedOutRef.current(); }, [signedOut]);
  return { members: query.data ?? NO_MEMBERS, loaded: query.data !== undefined };
}
