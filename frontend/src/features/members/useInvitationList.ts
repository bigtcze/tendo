import { useCallback, useRef, useState } from 'react';
import { answerUnlessCancelled } from '../../app/useScopedReads';
import { listInvitations, type Invitation, type PageResult } from './membersApi';
import { nextPage, previousPage } from './membersModel';
import type { MembersCore } from './useMembersCore';

export function useInvitationList(householdId: string, core: MembersCore) {
  const { mountedRef, onSignedOutRef, tRef, setAdmin, setNotice, setLastPager, read, cancel } = core;
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [invitationCursor, setInvitationCursor] = useState<string | null>(null);
  const [invitationStack, setInvitationStack] = useState<string[]>([]);
  const [currentInvitationCursor, setCurrentInvitationCursor] = useState<string | undefined>();
  const [invitationBusy, setInvitationBusy] = useState(false);
  const [invitationsError, setInvitationsError] = useState(false);
  const [invitationsLoaded, setInvitationsLoaded] = useState(false);
  const invitationHeadingRef = useRef<HTMLHeadingElement>(null);
  const invitationPageFocusRef = useRef<HTMLElement | null>(null);

  const applyPage = useCallback((page: PageResult<Invitation>, cursor: string, stack?: string[]): boolean => {
    if (page.kind === 'unauthenticated') { onSignedOutRef.current(); return false; }
    if (page.kind === 'forbidden') {
      setAdmin(false); setInvitations([]); setInvitationCursor(null); setInvitationStack([]); setCurrentInvitationCursor(undefined);
      setInvitationsError(false); setInvitationsLoaded(true); return false;
    }
    if (page.kind === 'rejected' || page.kind === 'notFound') {
      setInvitationsError(true);
      setInvitationsLoaded(true);
      setNotice(tRef.current(page.kind === 'rejected' ? 'members.error.requestRefused' : 'members.error.householdNotFound'));
      return false;
    }
    if (page.kind === 'ok') {
      // Only administrators can list invitations, so a successful list also settles an unknown role.
      setAdmin(true);
      // The server already omits expired invitations before paging; this guard keeps any that slip through hidden.
      setInvitations(page.items.filter((invitation) => invitation.status !== 'expired'));
      setInvitationCursor(page.nextCursor);
      setCurrentInvitationCursor(cursor || undefined);
      setInvitationStack(stack ?? []);
      setInvitationsError(false);
      setInvitationsLoaded(true);
      return true;
    }
    setInvitationsError(true);
    setInvitationsLoaded(true);
    return false;
  }, [onSignedOutRef, tRef, setAdmin, setNotice]);

  /**
   * Resolves to `undefined` when a newer invitation read, a refresh or leaving the screen cancelled this one: its
   * answer is dropped and it settles nothing. Otherwise resolves to whether the page was applied.
   */
  const loadInvitations = useCallback(async (cursor: string, stack?: string[]): Promise<boolean | undefined> => {
    const page = await answerUnlessCancelled(read('invitations', (signal) => listInvitations(householdId, cursor || undefined, signal)));
    // `mountedRef` is kept: a read that already resolved can run this continuation after unmount, which a cancel cannot reach.
    if (!page || !mountedRef.current) return undefined;
    return applyPage(page, cursor, stack);
    // Every input except householdId is a stable ref or state setter, so identity changes only with householdId.
  }, [householdId, mountedRef, read, applyPage]);

  function refreshInvitations() {
    void cancel('invitations');
    setInvitationBusy(false);
    invitationPageFocusRef.current = null;
    setInvitationStack([]);
    setCurrentInvitationCursor(undefined);
    setInvitationsLoaded(false);
    // Clearing the error swaps the retry button for the loading status, so a pending retry cannot be repeated.
    setInvitationsError(false);
    setInvitations([]);
    setInvitationCursor(null);
    void loadInvitations('');
  }

  async function pageInvitations(cursor: string | undefined, stack: string[], activated: HTMLElement) {
    if (invitationBusy) return;
    // A newer page supersedes an older one still on its way: its late answer is cancelled, never applied.
    void cancel('invitations');
    invitationPageFocusRef.current = activated;
    setLastPager('invitations');
    setInvitationBusy(true);
    const loaded = await loadInvitations(cursor ?? '', stack);
    // A cancelled read settles nothing: the newer read that cancelled it owns the busy state.
    if (loaded === undefined) return;
    setInvitationBusy(false);
    if (!loaded) invitationPageFocusRef.current = null;
  }
  function nextInvitations(event: React.MouseEvent<HTMLButtonElement>) {
    if (!invitationCursor) return;
    const page = nextPage(invitationStack, currentInvitationCursor, invitationCursor);
    void pageInvitations(page.cursor, page.stack, event.currentTarget);
  }
  function previousInvitations(event: React.MouseEvent<HTMLButtonElement>) {
    const page = previousPage(invitationStack);
    void pageInvitations(page.cursor, page.stack, event.currentTarget);
  }

  return {
    invitations, setInvitations, invitationCursor, setInvitationCursor, invitationStack, invitationBusy, setInvitationBusy, invitationOwnsFocus: core.lastPager === 'invitations' && invitationBusy,
    invitationsError, setInvitationsError, invitationsLoaded, setInvitationsLoaded, invitationHeadingRef, invitationPageFocusRef,
    loadInvitations, refreshInvitations, nextInvitations, previousInvitations,
  };
}

export type InvitationList = ReturnType<typeof useInvitationList>;
