import { useCallback, useEffect, useRef, useState } from 'react';
import { useScopedReads } from '../../app/useScopedReads';
import type { Translate } from '../../i18n';
import type { State } from './membersModel';

export type NoticeTone = 'neutral' | 'success';

/** Every read part of the members screen: the discovery walk, the member pages and the invitation pages. */
const READ_PARTS = ['discovery', 'members', 'invitations'] as const;

/**
 * Shared screen state. Reads run under the screen's scope (account, household, members); a new discovery, a page
 * change, a refresh or leaving the screen cancels the read still on its way, so its late answer never lands.
 * `memberGenerationRef` is kept only as the write gate: an invite or revoke that started under an earlier discovery
 * is still discarded when it settles. `mountedRef` gates write and sign-out continuations after unmount.
 */
export function useMembersCore(onSignedOut: () => void, t: Translate, scope: readonly unknown[]) {
  const [state, setState] = useState<State>('loading');
  const [admin, setAdmin] = useState<boolean | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** The pager the user activated last; the accounts list yields its heading focus to a newer invitation page. */
  const [lastPager, setLastPager] = useState<'accounts' | 'invitations' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<NoticeTone>('neutral');
  const setTypedNotice = useCallback((message: string | null, tone: NoticeTone = 'neutral') => {
    setNotice(message);
    setNoticeTone(tone);
  }, [setNotice, setNoticeTone]);
  const onSignedOutRef = useRef(onSignedOut);
  useEffect(() => { onSignedOutRef.current = onSignedOut; }, [onSignedOut]);
  const mountedRef = useRef(false);
  const memberGenerationRef = useRef(0);
  const tRef = useRef(t);
  useEffect(() => { tRef.current = t; }, [t]);
  const noticeRef = useRef<HTMLDivElement>(null);
  const { read, cancel } = useScopedReads(scope);

  /** Cancels every read still on its way: a restart, a refresh that supersedes them, or leaving the screen. */
  const discardReads = useCallback(() => {
    for (const part of READ_PARTS) void cancel(part);
  }, [cancel]);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; memberGenerationRef.current += 1; discardReads(); };
  }, [discardReads]);

  return {
    state, setState, admin, setAdmin, attempt, setAttempt, lastPager, setLastPager, notice, setNotice: setTypedNotice, noticeTone, noticeRef,
    onSignedOutRef, tRef, mountedRef, memberGenerationRef, read, cancel, discardReads,
  };
}

export type MembersCore = ReturnType<typeof useMembersCore>;
