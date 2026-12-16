import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { answerUnlessCancelled } from '../../app/useScopedReads';
import { listMembers, type Member, type PageResult } from './membersApi';
import type { MembersCore } from './useMembersCore';
import type { InvitationList } from './useInvitationList';

/** Pages scanned to find the viewer's own membership before settling the role. */
const DISCOVERY_PAGES = 20;

export type MemberSetters = {
  setMembers: Dispatch<SetStateAction<Member[]>>;
  setMemberCursor: Dispatch<SetStateAction<string | null>>;
  setCurrentMemberCursor: Dispatch<SetStateAction<string | undefined>>;
  setMemberStack: Dispatch<SetStateAction<string[]>>;
  setMemberBusy: Dispatch<SetStateAction<boolean>>;
};

/**
 * Initial load: shows the first member page and scans up to DISCOVERY_PAGES
 * pages for the viewer, then loads invitations unless the viewer is a plain
 * member. Each `listMembers` await is followed directly by the
 * cancellation/generation check, with no extra async boundary.
 */
export function useMembersDiscovery(householdId: string, userId: string, core: MembersCore, inv: InvitationList, m: MemberSetters) {
  const { attempt, mountedRef, onSignedOutRef, tRef, setState, setAdmin, setNotice, read, discardReads, memberGenerationRef } = core;
  const { loadInvitations, setInvitationBusy, setInvitations, setInvitationCursor, setInvitationsError, setInvitationsLoaded } = inv;
  const { setMembers, setMemberCursor, setCurrentMemberCursor, setMemberStack, setMemberBusy } = m;
  useEffect(() => {
    // A restart (new household, user or retry) discards the reads of the previous run and bumps the write gate, so an
    // invite or revoke that started under the previous discovery is still discarded when it settles.
    memberGenerationRef.current += 1;
    discardReads();
    // `cancelled` is kept beside `discardReads`: a page that already resolved runs its continuation after cleanup, which a cancel cannot reach.
    let cancelled = false;
    const stale = () => cancelled;
    function fail(page: PageResult<Member>) {
      if (page.kind === 'unauthenticated') { if (mountedRef.current) onSignedOutRef.current(); return; }
      setState('error');
      if (page.kind === 'notFound') setNotice(tRef.current('members.error.householdNotFound'));
      else if (page.kind === 'rejected' || page.kind === 'forbidden') setNotice(tRef.current('members.error.requestRefused'));
      else setNotice(null);
    }
    function apply(firstPage: Member[], firstNext: string | null, viewer: Member | undefined) {
      setMembers(firstPage);
      setMemberCursor(firstNext);
      setCurrentMemberCursor(undefined);
      setMemberStack([]);
      setAdmin(viewer ? viewer.role === 'admin' : null);
      setState('ready');
      setInvitations([]);
      setInvitationCursor(null);
      setInvitationsError(false);
      setInvitationsLoaded(viewer !== undefined && viewer.role !== 'admin');
    }
    (async () => {
      setMemberBusy(false);
      setInvitationBusy(false);
      setState('loading');
      setAdmin(null);
      let cursor: string | undefined;
      let discovered: Member | undefined;
      let firstNext: string | null = null;
      let firstPage: Member[] = [];
      for (let pageNumber = 0; pageNumber < DISCOVERY_PAGES; pageNumber++) {
        const page = await answerUnlessCancelled(read('discovery', (signal) => listMembers(householdId, cursor, signal)));
        if (!page || stale()) return;
        if (page.kind !== 'ok') { fail(page); return; }
        if (pageNumber === 0) { firstPage = page.items; firstNext = page.nextCursor; }
        discovered = page.items.find((member) => member.userId === userId) ?? discovered;
        if (discovered || !page.nextCursor) break;
        cursor = page.nextCursor;
      }
      if (stale()) return;
      apply(firstPage, firstNext, discovered);
      // An administrator beyond the discovery cap is settled by the admin-only invitations list.
      if (discovered?.role !== 'member') await loadInvitations('', []);
    })();
    return () => { cancelled = true; discardReads(); };
  }, [householdId, userId, attempt, loadInvitations, mountedRef, onSignedOutRef, tRef, setState, setAdmin, setNotice,
    read, discardReads, memberGenerationRef, setInvitationBusy, setInvitations, setInvitationCursor,
    setInvitationsError, setInvitationsLoaded, setMembers, setMemberCursor, setCurrentMemberCursor, setMemberStack, setMemberBusy]);
}
