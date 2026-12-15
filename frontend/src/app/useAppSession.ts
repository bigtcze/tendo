import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { fetchSession, fetchSetupRequired, type Session } from '../features/auth/sessionApi';
import type { NoticeMessage } from './notices';
import type { OidcEntryActions } from './useOidcEntry';
import { clearPendingStores, useSessionTransitions } from './useSessionTransitions';
import { takeConnectReturn } from '../features/mcp/connectEntry';
import { CONNECT_PATH } from './routes';

export { clearPendingStores } from './useSessionTransitions';

/** Entry addresses a sign-in can land on; only these may be replaced by the consent page after a boot. */
const CONNECT_RETURN_FROM = new Set(['/', '/login', CONNECT_PATH]);

export type BootState =
  | { kind: 'loading' | 'error' | 'setupRequired' | 'signedOut' }
  | { kind: 'signedIn'; session: Session };

async function boot(): Promise<BootState> {
  const result = await fetchSession();
  if (result.kind === 'signedIn') return { kind: 'signedIn', session: result.session };
  if (result.kind === 'error') return { kind: 'error' };
  const setup = await fetchSetupRequired();
  if (setup === 'required') return { kind: 'setupRequired' };
  if (setup === 'error') return { kind: 'error' };
  return { kind: 'signedOut' };
}

type Options = {
  transitionedRef: RefObject<boolean>;
  setOidcOutcome: (outcome: null) => void;
  entry: OidcEntryActions;
};

export function useAppSession({ transitionedRef, setOidcOutcome, entry }: Options) {
  const navigate = useNavigate();
  const { state: entryState, pathname } = useLocation();
  // The invite visit of the entry being left, which a replaced invite entry keeps so Back to it still finds its token.
  const inviteVisit = typeof entryState?.inviteVisit === 'string' ? entryState.inviteVisit : null;
  const [state, setState] = useState<BootState>({ kind: 'loading' });
  const [sessionGeneration, setSessionGeneration] = useState(0);
  const sessionGenerationRef = useRef(0);
  const advanceSessionGeneration = useCallback(() => {
    const next = sessionGenerationRef.current + 1;
    sessionGenerationRef.current = next;
    setSessionGeneration(next);
  }, []);
  const [attempt, setAttempt] = useState(0);
  const [accountReadyNotice, setAccountReadyNotice] = useState(false);
  const [sessionEndedNotice, setSessionEndedNotice] = useState(false);
  const [oidcContinueExpired, setOidcContinueExpired] = useState(false);
  const [inviteFocusLogin, setInviteFocusLogin] = useState(false);
  const [loginPrefill, setLoginPrefill] = useState<string | null>(null);
  const [passwordResetNotice, setPasswordResetNotice] = useState(false);
  const [householdLeftNotice, setHouseholdLeftNotice] = useState<NoticeMessage | null>(null);

  const isCurrentSession = useCallback(
    () => sessionGenerationRef.current === sessionGeneration && state.kind === 'signedIn',
    [sessionGeneration, state.kind],
  );
  const { clearContinue } = entry;
  // The boot read happens once per attempt; navigation identity changes on every move and must not re-read the session.
  const navigateRef = useRef(navigate);
  useEffect(() => { navigateRef.current = navigate; });
  // The address the boot read sees is the router's, so the connect return is decided by the same location the screens use.
  const pathnameRef = useRef(pathname);
  useEffect(() => { pathnameRef.current = pathname; });

  useEffect(() => {
    let cancelled = false;
    boot().then((next) => {
      if (cancelled) return;
      if (next.kind === 'signedIn') {
        advanceSessionGeneration();
        clearContinue();
        // A reload of the consent sign-in lands on the consent page once; the flag is consumed, so a later boot
        // does not repeat it. Any other address keeps its own destination.
        if (CONNECT_RETURN_FROM.has(pathnameRef.current) && takeConnectReturn()) {
          navigateRef.current(CONNECT_PATH, { replace: true });
        }
      }
      // Nothing is pending for a signed-out visitor: drop drafts owned by the previous signed-in session.
      if (next.kind === 'signedOut') clearPendingStores();
      setState(next);
    });
    return () => { cancelled = true; };
  }, [attempt, advanceSessionGeneration, clearContinue]);

  const retry = useCallback(() => {
    transitionedRef.current = true;
    setState({ kind: 'loading' });
    setAttempt((n) => n + 1);
  }, [transitionedRef]);

  /**
   * A fresh session for the same person and household, not a new sign-in: the password change rotates the cookie and
   * returns the new expiry, so the shell keeps reading the live session instead of the one it booted with. Nothing
   * else is reset — the route, the drafts and the household all stay where the person left them.
   */
  const updateSession = useCallback((session: Session) => {
    setState((previous) => (previous.kind === 'signedIn' ? { kind: 'signedIn', session } : previous));
  }, []);

  const transitions = useSessionTransitions({
    transitionedRef, setOidcOutcome, entry, setState, advanceSessionGeneration, isCurrentSession, navigate, inviteVisit,
    setAccountReadyNotice, setSessionEndedNotice, setOidcContinueExpired, setInviteFocusLogin,
    setLoginPrefill, setPasswordResetNotice, setHouseholdLeftNotice,
  });

  const dismissHouseholdLeft = useCallback(() => setHouseholdLeftNotice(null), []);

  return {
    state, retry, updateSession, householdLeftNotice, dismissHouseholdLeft,
    ...transitions,
    accountReadyNotice, sessionEndedNotice, oidcContinueExpired, inviteFocusLogin,
    loginPrefill, passwordResetNotice,
  };
}
