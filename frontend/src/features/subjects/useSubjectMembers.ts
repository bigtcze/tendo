import { useEffect, useState } from 'react';
import { answerUnlessCancelled, useScopedReads } from '../../app/useScopedReads';
import { listMembers, type Member } from '../members/membersApi';

const MAX_MEMBER_PAGES = 20;

/**
 * Members are needed to label member persons and to choose a transfer target, so this loads on mount and per editor.
 * The walk is one scoped read per page under the account and household; opening another editor, or leaving the
 * screen, cancels the walk still on its way so its late pages never land.
 */
export function useSubjectMembers(
  userId: string,
  householdId: string,
  editing: { subject: { id: string }; etag: string } | null,
  onSignedOut: () => void,
) {
  const [members, setMembers] = useState<Member[]>([]);
  const [membersLoaded, setMembersLoaded] = useState(false);
  const { read, cancel } = useScopedReads(['account', userId, 'household', householdId, 'subjects', 'members']);

  useEffect(() => {
    void (async () => {
      const collected: Member[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_MEMBER_PAGES; page++) {
        const result = await answerUnlessCancelled(read('page', (signal) => listMembers(householdId, cursor, signal)));
        if (!result) return;
        if (result.kind === 'unauthenticated') { onSignedOut(); return; }
        if (result.kind !== 'ok') { setMembers([]); setMembersLoaded(false); return; }
        collected.push(...result.items);
        if (!result.nextCursor) { setMembers(collected); setMembersLoaded(true); return; }
        cursor = result.nextCursor;
      }
      setMembers([]); setMembersLoaded(false);
    })();
    return () => { void cancel('page'); };
  }, [householdId, editing?.subject.id, editing?.etag, onSignedOut, read, cancel]);

  function resetMembers() {
    setMembers([]);
    setMembersLoaded(false);
  }

  return { members, membersLoaded, resetMembers };
}
