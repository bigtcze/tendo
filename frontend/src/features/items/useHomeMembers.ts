import { useEffect, useState } from 'react';
import { isCancelledError } from '@tanstack/react-query';
import { useScopedReads } from '../../app/useScopedReads';
import { listMembers, type Member } from '../members/membersApi';

const MAX_MEMBER_PAGES = 20;

/**
 * The household's members for Home's assignee names, walked page by page under the account and household scope. A
 * change of household or leaving Home cancels the walk, so its late pages never show another household's members.
 */
export function useHomeMembers(householdId: string, onSignedOut: () => void, userId: string) {
  const [state, setState] = useState<{
    householdId: string;
    members: Member[];
  } | null>(null);
  const { read, cancel } = useScopedReads(['account', userId, 'household', householdId, 'items', 'members']);

  useEffect(() => {
    const collected: Member[] = [];
    let cursor: string | undefined;
    let active = true;
    const load = async () => {
      for (let page = 0; page < MAX_MEMBER_PAGES; page++) {
        const result = await read('page', (signal) => listMembers(householdId, cursor, signal));
        if (!active) return;
        if (result.kind === 'unauthenticated') {
          onSignedOut();
          return;
        }
        if (result.kind !== 'ok') {
          setState(null);
          return;
        }
        collected.push(...result.items);
        if (!result.nextCursor) {
          setState({ householdId, members: collected });
          return;
        }
        cursor = result.nextCursor;
      }
      if (active) setState(null);
    };
    load().catch((failure: unknown) => { if (!isCancelledError(failure)) setState(null); });
    return () => {
      active = false;
      void cancel('page');
    };
  }, [householdId, onSignedOut, read, cancel]);

  const current = state?.householdId === householdId;
  return { members: current ? state.members : [], loaded: current };
}
