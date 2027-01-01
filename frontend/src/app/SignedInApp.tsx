import { AccountScreen } from '../features/auth/AccountScreen';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fetchSession } from '../features/auth/sessionApi';
import type { useAppNavigation } from './useAppNavigation';
import type { useAppSession } from './useAppSession';
import type { HomeNotice } from './useHomeNotice';
import { HomeScreen } from '../features/home/HomeScreen';
import { ItemDetailScreen } from '../features/items/ItemDetailScreen';
import { AllItemsScreen } from '../features/items/AllItemsScreen';
import { SubjectsScreen } from '../features/subjects/SubjectsScreen';
import { MembersScreen } from '../features/members/MembersScreen';
import { InviteScreen } from '../features/members/InviteScreen';
import { ScreenTransitionContext } from './Heading';
import { HouseholdSwitchProvider } from './HouseholdSwitchProvider';
import { Layout } from './Layout';
import { ErrorScreen, LoadingScreen, NotFoundScreen } from './StatusScreens';
import { useHouseholdAddress } from './useHouseholdAddress';
import { SignOutContext } from './SignOutContext';
import { AccountActions } from './AccountActions';
import { HouseholdDataProvider } from './HouseholdData';
import { SignedInQueryProvider } from '../lib/queryClient';
import { HouseholdNavigationContext, type NavigationActions } from './HouseholdNavigation';
import { householdNavRoute, resolveAdminRoute, type Route } from './routes';
import type { Session } from '../features/auth/sessionApi';
import type { NoticeSpec } from '../features/admin/useRoleChange';
import { renderInstallation, type InstallHandoff, type InstallHandoffState } from './installationRoutes';

export type Props = {
  route: Route;
  session: Session;
  inviteVisit: string | null;
  inviteToken: string | null;
  allItemsVisit: number;
  transitioned: { current: boolean };
  homeNotice: HomeNotice | null;
  onDismissNotice: () => void;
  onContinuePending: () => void;
  navigation: ReturnType<typeof useAppNavigation>;
  sessionActions: ReturnType<typeof useAppSession>;
};

export function SignedInApp(incoming: Props) {
  // `/admin` resolves to the screen that manages the viewer's access before anything renders.
  const props = { ...incoming, route: resolveAdminRoute(incoming.route, incoming.session) };
  const { route, session, navigation, sessionActions } = props;
  const { t } = useTranslation();
  const [announcement, setAnnouncement] = useState('');
  // The installation Admin center's notice about the viewer's own membership, or about a household just created. It
  // lives here, above the household keys, because a re-read session can move the default household and remount the
  // screen that reported it.
  const [installHandoff, setInstallHandoff] = useState<InstallHandoff | null>(null);
  // The households list's notice after a household was deleted from its own screen; spoken once, then cleared.
  const [listNotice, setListNotice] = useState<NoticeSpec | null>(null);
  const clearListNoticeState = useCallback(() => setListNotice(null), []);
  const clearInstallHandoff = useCallback(() => setInstallHandoff(null), []);
  const householdId = session.defaultHouseholdId;
  // A handoff belongs to the visit that reported it: leaving that visit — another route, or another household —
  // ends it, so a notice can never surface on a later one.
  const visitedHousehold = route.kind === 'adminHousehold' ? route.householdId : null;
  if (installHandoff !== null && installHandoff.householdId !== visitedHousehold) setInstallHandoff(null);
  const navRoute = householdNavRoute(route, Boolean(householdId));
  const navigationActions: NavigationActions = {
    home: navigation.goHome,
    allItems: navigation.openAllItems,
    archive: navigation.openArchive,
    people: navigation.openPeople,
    members: navigation.openMembers,
    account: navigation.openAccount,
    adminHouseholds: navigation.openAdminHouseholds,
    adminAccounts: navigation.openAdminAccounts,
    adminAiApps: navigation.openAdminAiApps,
  };
  // Adopting a household chosen in the top bar is the same transition as signing in: Home at '/', a new session
  // generation so callbacks from the previous household are ignored, and the returned session as the live one.
  const adopt = (next: Session, name: string) => {
    setAnnouncement(t('household.menu.switched', { name }));
    sessionActions.signedIn(next);
  };
  /**
   * The viewer's own membership is gone. The server has already moved their default membership, so a fresh session
   * read — not the one this screen booted with — decides where Home opens next. When even that read fails, re-boot
   * from the server instead of trusting a household that may no longer be theirs.
   */
  const selfLeft = async (household: string, alreadyGone: boolean) => {
    const result = await fetchSession();
    if (result.kind === 'signedIn') { sessionActions.householdLeft(result.session, household, alreadyGone); return; }
    if (result.kind === 'signedOut') { sessionActions.sessionEnded(); return; }
    sessionActions.retry();
  };
  /**
   * The household this shell shows was deleted by its administrator. The server already moved every default membership,
   * so the fresh session decides where Home opens: a remaining household, or none. A failed read re-boots instead.
   */
  const householdDeleted = async (household: string) => {
    const result = await fetchSession();
    if (result.kind === 'signedIn') { sessionActions.householdDeleted(result.session, household); return; }
    if (result.kind === 'signedOut') { sessionActions.sessionEnded(); return; }
    sessionActions.retry();
  };
  // A `household` address that names another household holds every household screen back until the server adopts it.
  const addressGate = useHouseholdAddress({
    route, session, adopt: sessionActions.householdAdopted, onSignedOut: sessionActions.sessionEnded,
  });
  if (route.kind === 'invite') return renderInvite(props);
  if (addressGate.gate !== 'open') {
    return <Layout>
      {addressGate.gate === 'failed'
        ? <ErrorScreen onRetry={addressGate.retry} />
        : <LoadingScreen message={t('app.loading')} />}
    </Layout>;
  }
  // The bar's household requests live here, above every screen, so a switch is still adopted when the menu that
  // asked for it was replaced on the way. The key restarts them with the new session: the list read for the account
  // that was left behind cannot land in the one that replaced it.
  return <>
    <SignedInQueryProvider key={`${session.userId}:${householdId ?? 'none'}`}>
      <HouseholdSwitchProvider
        userId={session.userId}
        householdId={householdId ?? null}
        onAdopt={adopt}
        onSignedOut={sessionActions.sessionEnded}
      >
        {route.kind === 'notFound'
          ? renderNotFound(props, householdId ?? null, navigationActions)
          : renderHouseholdScreens(props, householdId ?? null, navRoute, navigationActions, selfLeft, householdDeleted, {
            handoff: installHandoff, setHandoff: setInstallHandoff, clearHandoff: clearInstallHandoff,
            listNotice, setListNotice, clearListNotice: clearListNoticeState,
          })}
      </HouseholdSwitchProvider>
    </SignedInQueryProvider>
    {/* WCAG 4.1.3: one polite host sits beside the screens and never remounts, so a switch is spoken once Home has
        taken over. It carries no status role, so it never competes with the screen's own mutation notice. */}
    <p aria-live="polite" aria-atomic="true" className="sr-only">{announcement}</p>
  </>;
}

/** Unknown pages keep the signed-in shell (account actions and navigation); Home is the nearest destination. */
function renderNotFound(props: Props, householdId: string | null, navigationActions: NavigationActions) {
  const { session, sessionActions, navigation } = props;
  return <SignOutContext value={sessionActions.signedOut}>
    <HouseholdDataProvider key={householdId ?? 'none'} userId={session.userId} householdId={householdId} onSignedOut={sessionActions.sessionEnded}>
      <HouseholdNavigationContext value={{
        route: 'home', actions: navigationActions, household: Boolean(householdId), instanceAdmin: session.instanceAdmin,
        archivedView: navigation.archivedView, itemOrigin: navigation.itemOrigin,
      }}>
        <ScreenTransitionContext value={props.transitioned}>
          <Layout actions={<AccountActions userId={session.userId} login={session.login} photoVersion={session.photoVersion} onSignedOut={sessionActions.sessionEnded} />}>
            <NotFoundScreen onHome={navigationActions.home} />
          </Layout>
        </ScreenTransitionContext>
      </HouseholdNavigationContext>
    </HouseholdDataProvider>
  </SignOutContext>;
}

function renderInvite(props: Props) {
  const actions = props.sessionActions;
  return <ScreenTransitionContext value={props.transitioned}>
    <InviteScreen
      key={props.inviteVisit}
      token={props.inviteToken}
      session={props.session}
      onSignedIn={actions.signedIn}
      onSignedOut={actions.inviteSignedOut}
      onAccountReady={actions.accountReady}
      onJoinedSignedOut={actions.sessionEnded}
    />
  </ScreenTransitionContext>;
}

/** People, things, items and their details: the household records that need a household to exist. */
function renderHouseholdRecords(
  props: Props,
  householdId: string,
  onSelfLeft: (household: string, alreadyGone: boolean) => void,
  onDeleted: (household: string) => void,
) {
  const { route, session, navigation, sessionActions } = props;
  if (route.kind === 'people') {
    return <SubjectsScreen userId={session.userId} householdId={householdId} login={session.login} photoVersion={session.photoVersion} onSignedOut={sessionActions.sessionEnded} />;
  }
  if (route.kind === 'members') {
    return <MembersScreen householdId={householdId} userId={session.userId} login={session.login} photoVersion={session.photoVersion} onSignedOut={sessionActions.sessionEnded}
      onSelfLeft={onSelfLeft} onDeleted={onDeleted} />;
  }
  if (route.kind === 'allItems') {
    return <AllItemsScreen
      key={props.allItemsVisit}
      householdId={householdId}
      login={session.login}
      userId={session.userId}
      photoVersion={session.photoVersion}
      onAdd={navigation.openAddItem}
      onSignedOut={sessionActions.sessionEnded}
      onOpenItem={navigation.openItemFromAllItems}
    />;
  }
  if (route.kind === 'item' || route.kind === 'invalidItem') {
    const itemId = route.kind === 'item' ? route.itemId : 'invalid';
    return <ItemDetailScreen
      key={`${householdId}:${itemId}`}
      householdId={householdId}
      itemId={itemId}
      login={session.login}
      userId={session.userId}
      photoVersion={session.photoVersion}
      onBack={route.kind === 'item' ? navigation.goBackFromItem : navigation.goHome}
      onSignedOut={sessionActions.sessionEnded}
    />;
  }
  return null;
}

/** The destination screen for the current route; every household route falls back to Home without a household. */
function renderRouteScreen(
  props: Props,
  householdId: string | null,
  onSelfLeft: (household: string, alreadyGone: boolean) => void,
  onDeleted: (household: string) => void,
  install: InstallHandoffState,
) {
  const { route, session, navigation, sessionActions } = props;
  if (route.kind === 'account') {
    return <AccountScreen
      session={session}
      onSessionChanged={sessionActions.updateSession}
      onSignedOut={sessionActions.sessionEnded}
    />;
  }
  const installation = renderInstallation(props, install);
  if (installation) return installation;
  const records = householdId ? renderHouseholdRecords(props, householdId, onSelfLeft, onDeleted) : null;
  if (records) return records;
  return <HomeScreen
    session={session}
    onSignedOut={sessionActions.sessionEnded}
    onOpenPeople={navigation.openPeople}
    onOpenAllItems={navigation.openAllItemsForStatus}
    onOpenItem={navigation.openItemFromHome}
    addRequested={navigation.addItemRequested}
    onAddRequestHandled={navigation.addItemHandled}
    homeNotice={props.homeNotice}
    onDismissNotice={props.onDismissNotice}
    onContinuePending={props.onContinuePending}
  />;
}

/**
 * The household subtree (and its data) is keyed by the household it shows: after a switch it mounts again with the
 * new household's own requests, and nothing keeps reading the household that was left behind.
 */
function renderHouseholdScreens(
  props: Props,
  householdId: string | null,
  navRoute: ReturnType<typeof householdNavRoute>,
  navigationActions: NavigationActions,
  onSelfLeft: (household: string, alreadyGone: boolean) => void,
  onDeleted: (household: string) => void,
  install: InstallHandoffState,
) {
  const { sessionActions, navigation } = props;
  return <SignOutContext value={sessionActions.signedOut}>
    <HouseholdDataProvider key={householdId ?? 'none'} userId={props.session.userId} householdId={householdId} onSignedOut={sessionActions.sessionEnded}>
      <HouseholdNavigationContext value={{
        route: navRoute, actions: navigationActions, household: Boolean(householdId), instanceAdmin: props.session.instanceAdmin,
        archivedView: navigation.archivedView, itemOrigin: navigation.itemOrigin,
      }}>
        <ScreenTransitionContext value={props.transitioned}>{renderRouteScreen(props, householdId, onSelfLeft, onDeleted, install)}</ScreenTransitionContext>
      </HouseholdNavigationContext>
    </HouseholdDataProvider>
  </SignOutContext>;
}
