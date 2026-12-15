import { useCallback, useEffect, useState } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { ItemGroup } from '../features/items/itemsApi';
import type { BootState } from './useAppSession';
import {
  ADMIN_ACCOUNTS_PATH, ADMIN_AI_APPS_PATH, ADMIN_HOUSEHOLDS_PATH, adminAccountAiAppsPath, adminLanding, type Route,
} from './routes';

/** Where an open item detail was reached from, so the navigation highlights the route of origin. */
export type ItemOrigin = 'home' | 'allItems' | 'archive' | null;

/**
 * The name a drilled-down installation list showed on the way in: a household's name, or an account's login. It is
 * display state for that visit only: it keeps the detail heading truthful without a second read, is never written to
 * history or storage, and names the account it belongs to so it can never leak into another session's screen.
 */
export type AdminTargetName = { userId: string; targetId: string; name: string };

/** What the app keeps in `location.state`: navigation facts only, never tokens or display names. */
type VisitState = { fromHome?: boolean; returnTo?: string } | null;

type Options = {
  route: Route;
  transitionedRef: RefObject<boolean>;
  setAllItemsVisit: Dispatch<SetStateAction<number>>;
  setOidcOutcome: (outcome: null) => void;
  clearHomeNotice: () => void;
  state: BootState;
};

/** The archived filter is part of the All items address. */
function isArchivedSearch(search: string) {
  return new URLSearchParams(search).get('status') === 'archived';
}

function visitStateOf(state: unknown): VisitState {
  return state && typeof state === 'object' ? state as VisitState : null;
}

/** An item reached from Home, Archive or All items keeps that origin; a deep link has none, so it belongs to All items. */
function originOf(state: VisitState): ItemOrigin {
  if (state?.fromHome === true) return 'home';
  if (typeof state?.returnTo !== 'string') return 'allItems';
  return state.returnTo.includes('status=archived') ? 'archive' : 'allItems';
}

/**
 * /admin, /people without a household and a signed-in /login are only addresses. Each is corrected by replacing the
 * entry with the destination the screen really shows, so the address bar and the navigation match the screen.
 */
function useCanonicalUrl(route: Route, state: BootState) {
  const navigate = useNavigate();
  const signedIn = state.kind === 'signedIn' ? state.session : null;
  const adminTarget = signedIn ? adminLanding(signedIn.instanceAdmin, Boolean(signedIn.defaultHouseholdId)).path : null;
  const onAdmin = route.kind === 'admin' && adminTarget !== null;
  const noHouseholdPeople = signedIn !== null && !signedIn.defaultHouseholdId && route.kind === 'people';
  const signedInOnLogin = signedIn !== null && route.kind === 'login';
  useEffect(() => {
    if (onAdmin) navigate(adminTarget, { replace: true });
    else if (noHouseholdPeople || signedInOnLogin) navigate('/', { replace: true });
  }, [adminTarget, navigate, noHouseholdPeople, onAdmin, signedInOnLogin]);
}

/** Every way out of a screen: each action records the transition and then navigates; nothing else holds the route. */
function useNavigationActions({ transitionedRef, setAllItemsVisit, clearTransient, userId, setAdminTargetName }: {
  transitionedRef: RefObject<boolean>;
  setAllItemsVisit: Dispatch<SetStateAction<number>>;
  clearTransient: () => void;
  userId: string | null;
  setAdminTargetName: Dispatch<SetStateAction<AdminTargetName | null>>;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  // All items destinations differ only in their query: subject, group status or the archive filter.
  const openItemsPath = useCallback((search = '') => {
    transitionedRef.current = true;
    setAllItemsVisit((visit) => visit + 1);
    navigate(`/items${search}`, { state: { allItemsCursors: [] } });
  }, [navigate, setAllItemsVisit, transitionedRef]);
  const openAllItems = useCallback((subjectId?: string) => {
    openItemsPath(subjectId ? `?subject=${encodeURIComponent(subjectId)}` : '');
  }, [openItemsPath]);
  const openArchive = useCallback(() => openItemsPath('?status=archived'), [openItemsPath]);
  const openAllItemsForStatus = useCallback((status: ItemGroup) => openItemsPath(`?status=${status}`), [openItemsPath]);
  /** A plain page has no origin: the navigation highlights the page itself. */
  const simple = useCallback((path: string, transient: boolean) => {
    transitionedRef.current = true;
    setAdminTargetName(null);
    if (transient) clearTransient();
    navigate(path);
  }, [clearTransient, navigate, setAdminTargetName, transitionedRef]);
  const goHome = useCallback(() => simple('/', true), [simple]);
  const openPeople = useCallback(() => simple('/people', false), [simple]);
  const openAccount = useCallback(() => simple('/account', true), [simple]);
  const openMembers = useCallback(() => simple('/members', false), [simple]);
  const openAdminHouseholds = useCallback(() => simple(ADMIN_HOUSEHOLDS_PATH, true), [simple]);
  const openAdminAccounts = useCallback(() => simple(ADMIN_ACCOUNTS_PATH, true), [simple]);
  const openAdminAiApps = useCallback(() => simple(ADMIN_AI_APPS_PATH, true), [simple]);
  /** The list row already knows the household's name; the detail screen shows it instead of a generic heading. */
  const openAdminHousehold = useCallback((householdId: string, name: string) => {
    simple(`${ADMIN_HOUSEHOLDS_PATH}/${encodeURIComponent(householdId)}`, true);
    setAdminTargetName(userId ? { userId, targetId: householdId, name } : null);
  }, [setAdminTargetName, simple, userId]);
  /** The directory row already knows the login; the account's AI apps heading names it. */
  const openAdminAccountAiApps = useCallback((accountId: string, login: string) => {
    simple(adminAccountAiAppsPath(accountId), true);
    setAdminTargetName(userId ? { userId, targetId: accountId, name: login } : null);
  }, [setAdminTargetName, simple, userId]);
  const goBackFromItem = useCallback(() => {
    const returnTo = visitStateOf(location.state)?.returnTo;
    if (typeof returnTo === 'string' && returnTo.startsWith('/items')) {
      transitionedRef.current = true;
      // Back returns to the exact list entry the item was opened from; a fresh tab has no entry to go back to.
      if (window.history.length > 1) navigate(-1);
      else navigate(returnTo);
      return;
    }
    goHome();
  }, [goHome, location.state, navigate, transitionedRef]);
  const openItemFromAllItems = useCallback((itemId: string, returnTo: string) => {
    transitionedRef.current = true;
    navigate(`/items/${encodeURIComponent(itemId)}`, { state: { returnTo, fromAllItems: true } });
  }, [navigate, transitionedRef]);
  const openItemFromHome = useCallback((itemId: string) => {
    transitionedRef.current = true;
    navigate(`/items/${encodeURIComponent(itemId)}`, { state: { fromHome: true } });
  }, [navigate, transitionedRef]);
  return { openAllItems, openAllItemsForStatus, openArchive, openPeople, openAccount, openMembers,
    openAdminHouseholds, openAdminAccounts, openAdminAiApps, openAdminHousehold, openAdminAccountAiApps,
    goHome, goBackFromItem, openItemFromAllItems, openItemFromHome };
}

export function useAppNavigation({ route, transitionedRef, setAllItemsVisit, setOidcOutcome, clearHomeNotice, state }: Options) {
  const location = useLocation();
  // The archived view is the All items screen's own report (its filter lives in the URL it writes), so it is kept as
  // screen state and recomputed from the address whenever the router moves to a new entry.
  const [archivedView, setArchivedView] = useState(() => route.kind === 'allItems' && isArchivedSearch(location.search));
  const [seenKey, setSeenKey] = useState(location.key);
  if (seenKey !== location.key) {
    setSeenKey(location.key);
    setArchivedView(route.kind === 'allItems' && isArchivedSearch(location.search));
  }
  const [adminTargetName, setAdminTargetName] = useState<AdminTargetName | null>(null);
  const userId = state.kind === 'signedIn' ? state.session.userId : null;
  // A one-shot request from another screen to open Add item on Home. It is screen state, never history state, so Back
  // or Forward to Home (and any other move) never reopens the form. It names the account and household it was made
  // for, so signing out, another sign-in or a household switch while Home is still loading can never inherit it.
  const homeKey = state.kind === 'signedIn' ? `${state.session.userId}:${state.session.defaultHouseholdId ?? ''}` : null;
  const [addItemFor, setAddItemFor] = useState<string | null>(null);
  // A notice belongs to the screen that received it; any move away retires it together with callback fragments.
  const clearTransient = useCallback(() => {
    setOidcOutcome(null);
    clearHomeNotice();
    setAddItemFor(null);
  }, [clearHomeNotice, setOidcOutcome]);
  const actions = useNavigationActions({ transitionedRef, setAllItemsVisit, clearTransient, userId, setAdminTargetName });
  // Back and Forward retire transient notices and the admin target name, as every move does; the router owns the entry.
  useEffect(() => {
    const onPop = () => {
      transitionedRef.current = true;
      clearTransient();
      // A history entry never carried the name, so a detail reached by Back or Forward keeps the generic heading.
      setAdminTargetName(null);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [clearTransient, transitionedRef]);
  useCanonicalUrl(route, state);
  /** The name this visit carried in for one target; dropped when it belongs to another account or page. */
  const adminTargetNameFor = useCallback((targetId: string) => (
    adminTargetName?.userId === userId && adminTargetName.targetId === targetId ? adminTargetName.name : null
  ), [adminTargetName, userId]);
  const { goHome } = actions;
  /** Add item lives on Home: go there and ask it to open the form once it is ready. */
  const openAddItem = useCallback(() => { goHome(); setAddItemFor(homeKey); }, [goHome, homeKey]);
  const addItemHandled = useCallback(() => setAddItemFor(null), []);
  // Leaving Home, or the session or household changing, before Home was ready spends the request too.
  if (addItemFor !== null && (route.kind !== 'home' || addItemFor !== homeKey)) setAddItemFor(null);
  const addItemRequested = addItemFor !== null;
  // Item origin is read from the entry the item was opened with, so a reload or Back/Forward keeps it.
  const itemOrigin: ItemOrigin = route.kind === 'item' ? originOf(visitStateOf(location.state)) : null;
  /** The All items screen owns the filter; it reports back so the Archive link matches what is on screen. */
  const reportItemsView = useCallback((archived: boolean) => setArchivedView(archived), []);
  return { ...actions, reportItemsView, itemOrigin, archivedView, adminTargetNameFor, openAddItem, addItemRequested, addItemHandled };
}
