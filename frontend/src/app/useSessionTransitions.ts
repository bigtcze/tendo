import { useCallback, useEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { NavigateFunction } from 'react-router';
import type { PlainKey } from '../i18n';
import type { NoticeMessage } from './notices';
import type { Session } from '../features/auth/sessionApi';
import { clearPendingCompletions } from '../features/items/pendingCompletions';
import { clearPendingItemCreates } from '../features/items/pendingItemCreate';
import { clearPendingSubjectCreates } from '../features/subjects/pendingSubjectCreate';
import { CONNECT_PATH, INVITE_PATH, LOGIN_PATH } from './routes';
import type { OidcEntryActions } from './useOidcEntry';
import type { BootState } from './useAppSession';
import { clearConnectEntry, markConnectReturn, takeConnectReturn } from '../features/mcp/connectEntry';

export function clearPendingStores(): void {
  clearPendingCompletions();
  clearPendingSubjectCreates();
  clearPendingItemCreates();
}

/** Replaces the invite entry, keeping its visit id in location state so Back to it still finds its token. */
function preserveInviteHistoryEntry(navigate: NavigateFunction, inviteVisit: string | null): void {
  navigate(INVITE_PATH, { replace: true, state: inviteVisit ? { inviteVisit } : null });
}

/** Every membership change lands on Home, with the transition recorded so the fresh screen fades in. */
function enterHome(transitionedRef: RefObject<boolean>, navigate: NavigateFunction): void {
  transitionedRef.current = true;
  navigate('/', { replace: true });
}

/** The consent page after a sign-in that began there: the same transition as Home, but a different destination. */
function enterConnect(transitionedRef: RefObject<boolean>, navigate: NavigateFunction): void {
  transitionedRef.current = true;
  navigate(CONNECT_PATH, { replace: true });
}

/** A sign-in that began on the consent page returns there once; Home never renders in between. */
function enterSignedIn(transitionedRef: RefObject<boolean>, navigate: NavigateFunction): void {
  if (takeConnectReturn()) enterConnect(transitionedRef, navigate);
  else enterHome(transitionedRef, navigate);
}

/** Leaving and being removed read differently; so does having a household left and having none. */
function leftNoticeKey(remaining: boolean, alreadyGone: boolean): 'home.notice.removed.households' | 'home.notice.removed.none' | 'home.notice.left.households' | 'home.notice.left.none' {
  return alreadyGone
    ? (remaining ? 'home.notice.removed.households' : 'home.notice.removed.none')
    : (remaining ? 'home.notice.left.households' : 'home.notice.left.none');
}

type Deps = {
  navigate: NavigateFunction;
  /** The invite visit id of the entry being left; preserved on the replaced invite entry. */
  inviteVisit: string | null;
  transitionedRef: RefObject<boolean>;
  setOidcOutcome: (outcome: null) => void;
  entry: OidcEntryActions;
  setState: Dispatch<SetStateAction<BootState>>;
  advanceSessionGeneration: () => void;
  /** True while the callback still belongs to the live signed-in session. */
  isCurrentSession: () => boolean;
  setAccountReadyNotice: (notice: boolean) => void;
  setSessionEndedNotice: (notice: boolean) => void;
  setOidcContinueExpired: (expired: boolean) => void;
  setInviteFocusLogin: (focus: boolean) => void;
  setLoginPrefill: (login: string | null) => void;
  setPasswordResetNotice: (notice: boolean) => void;
  setHouseholdLeftNotice: (notice: NoticeMessage | null) => void;
};

/** A household deleted by its administrator reads the same as a left one, with its own words. */
function deletedNoticeKey(remaining: boolean): 'home.notice.deleted.households' | 'home.notice.deleted.none' {
  return remaining ? 'home.notice.deleted.households' : 'home.notice.deleted.none';
}

/** A membership that ended lands on Home with the fresh session, never the one the shell held before. */
function landOnHome(deps: Deps, session: Session, notice: NoticeMessage): void {
  deps.advanceSessionGeneration();
  deps.setHouseholdLeftNotice(notice);
  deps.setState({ kind: 'signedIn', session });
  enterHome(deps.transitionedRef, deps.navigate);
}

/** A household the address named is adopted in place: the same person, the same route, a new generation. */
function adoptHousehold(deps: Deps, session: Session): void {
  if (!deps.isCurrentSession()) return;
  deps.advanceSessionGeneration();
  deps.setState({ kind: 'signedIn', session });
}

/**
 * A self-registered account named its first household: the app opens on that household's Home, with the same
 * transition as every other membership change. Nothing moves if the session is no longer the current one.
 */
function createdHouseholdHome(deps: Deps, session: Session): void {
  if (!deps.isCurrentSession()) return;
  adoptHousehold(deps, session);
  enterHome(deps.transitionedRef, deps.navigate);
}

type LeaveOptions = { path: string; expired?: boolean; sessionEnded?: boolean };

/**
 * Every way out of the signed-in shell clears the same transient state before the sign-in screen
 * owns the page: drafts, callback fragments, OIDC entry state and the history entry.
 */
function leaveSignedIn(deps: Deps, options: LeaveOptions): void {
  deps.advanceSessionGeneration();
  clearPendingStores();
  deps.entry.clearContinue();
  deps.entry.clearNotice();
  deps.setOidcOutcome(null);
  deps.setSessionEndedNotice(Boolean(options.sessionEnded));
  deps.setOidcContinueExpired(Boolean(options.expired));
  deps.transitionedRef.current = true;
  deps.navigate(options.path, { replace: true });
  deps.setState({ kind: 'signedOut' });
}

/**
 * A plain sign-out abandons any pending consent: the stored entry, return flag included, is removed, so the next
 * sign-in at / is never sent back to /connect.
 */
function leaveAbandoningConsent(leave: (options: LeaveOptions) => void) {
  clearConnectEntry();
  leave({ path: '/' });
}

/** All session transitions in one place so every entry/exit clears the same transient state. */
export function useSessionTransitions(deps: Deps) {
  const {
    navigate, transitionedRef, setOidcOutcome, entry, setState, advanceSessionGeneration,
    setAccountReadyNotice, setSessionEndedNotice, setOidcContinueExpired, setInviteFocusLogin,
    setLoginPrefill, setPasswordResetNotice,
  } = deps;
  const { clearContinue, requestContinue, clearNotice, showNotice } = entry;
  // Latest dependencies without making every callback change identity on each render.
  const depsRef = useRef(deps);
  useEffect(() => { depsRef.current = deps; });

  const leave = useCallback((options: LeaveOptions) => leaveSignedIn(depsRef.current, options), []);
  const signedOut = useCallback(() => leaveAbandoningConsent(leave), [leave]);

  const inviteSignedOut = useCallback(() => {
    advanceSessionGeneration();
    clearPendingStores();
    clearContinue();
    clearNotice();
    transitionedRef.current = true;
    preserveInviteHistoryEntry(navigate, depsRef.current.inviteVisit);
    setInviteFocusLogin(true);
    setState({ kind: 'signedOut' });
  }, [advanceSessionGeneration, clearContinue, clearNotice, navigate, setInviteFocusLogin, setState, transitionedRef]);

  const accountReady = useCallback(() => {
    advanceSessionGeneration();
    clearContinue();
    clearNotice();
    enterHome(transitionedRef, navigate);
    setOidcOutcome(null);
    setSessionEndedNotice(false);
    setAccountReadyNotice(true);
    setState({ kind: 'signedOut' });
  }, [advanceSessionGeneration, clearContinue, clearNotice, navigate, setAccountReadyNotice, setOidcOutcome, setSessionEndedNotice, setState, transitionedRef]);

  const sessionEnded = useCallback(() => {
    if (depsRef.current.isCurrentSession()) leave({ path: '/', sessionEnded: true });
  }, [leave]);

  /** The account was discarded server-side; a fresh continuation waits behind the pending cookie. */
  const pendingSignedOut = useCallback(() => {
    leave({ path: LOGIN_PATH });
    requestContinue();
  }, [leave, requestContinue]);

  /** The continuation was cancelled: the ordinary sign-in screen, without a notice. */
  const continueCancelled = useCallback(() => {
    leave({ path: LOGIN_PATH });
  }, [leave]);

  /** The continuation is gone: the ordinary sign-in screen explains the expiry. */
  const continueExpired = useCallback(() => {
    leave({ path: LOGIN_PATH, expired: true });
  }, [leave]);

  /**
   * The consent session ended (expired, or "Not you? Sign out"). The request handle stays stored and the next sign-in
   * is marked to return to the consent page, so the person finishes the same consent.
   */
  const connectSignedOut = useCallback(() => {
    leave({ path: CONNECT_PATH });
    markConnectReturn();
  }, [leave]);

  /** The link replaced the password and deleted that account's sessions, so the only next step is sign-in. */
  const passwordResetCompleted = useCallback((login: string) => {
    leave({ path: LOGIN_PATH });
    setLoginPrefill(login);
    setPasswordResetNotice(true);
  }, [leave, setLoginPrefill, setPasswordResetNotice]);

  /**
   * The viewer's own membership is gone: they left, or an administrator removed them meanwhile. The server has already
   * moved their default membership, so the fresh session — never the old one — decides where they land: Home in a
   * remaining household, or the no-household state when none is left. Home carries the explanation.
   */
  const householdLeft = useCallback((session: Session, household: string, alreadyGone = false) => {
    landOnHome(depsRef.current, session, { key: leftNoticeKey(Boolean(session.defaultHouseholdId), alreadyGone), params: { household } });
  }, []);

  /** The household was deleted by its administrator: the same landing as a left household, with its own words. */
  const householdDeleted = useCallback((session: Session, household: string) => {
    landOnHome(depsRef.current, session, { key: deletedNoticeKey(Boolean(session.defaultHouseholdId)), params: { household } });
  }, []);

  /**
   * A `household` address named another household of the reader's: the session the server stored for it becomes the
   * live one in place. The route stays where it is; a new generation makes callbacks of the household left behind inert.
   */
  const householdAdopted = useCallback((session: Session) => adoptHousehold(depsRef.current, session), []);

  // Completion of a self-registered account's first household; App keeps the address for one-time links instead.
  const householdCreated = useCallback((session: Session) => createdHouseholdHome(depsRef.current, session), []);

  const signedIn = useCallback((session: Session, notice: PlainKey | null = null) => {
    advanceSessionGeneration();
    clearContinue();
    showNotice(notice);
    setAccountReadyNotice(false);
    setSessionEndedNotice(false);
    setInviteFocusLogin(false);
    setOidcContinueExpired(false);
    setLoginPrefill(null);
    setPasswordResetNotice(false);
    enterSignedIn(transitionedRef, navigate);
    setOidcOutcome(null);
    setState({ kind: 'signedIn', session });
  }, [advanceSessionGeneration, clearContinue, setAccountReadyNotice, setOidcContinueExpired, setOidcOutcome, navigate, setSessionEndedNotice, setState, setInviteFocusLogin, setLoginPrefill, setPasswordResetNotice, showNotice, transitionedRef]);

  return {
    inviteSignedOut, accountReady, signedOut, sessionEnded, pendingSignedOut, continueCancelled, continueExpired,
    passwordResetCompleted, signedIn, householdLeft, householdDeleted, householdAdopted, householdCreated, connectSignedOut,
  };
}
