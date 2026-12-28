import { BrowserRouter } from 'react-router';
import { InviteScreen } from '../features/members/InviteScreen';
import { RegistrationHouseholdScreen } from '../features/auth/RegistrationHouseholdScreen';
import type { Session } from '../features/auth/sessionApi';
import { ConnectRoute } from './ConnectRoute';
import { ResetRoute } from './ResetRoute';
import { useConnectVisit } from './useConnectVisit';
import { useHomeNotice } from './useHomeNotice';
import { ScreenTransitionContext } from './Heading';
import { SignedOutApp } from './SignedOutApp';
import { SignedInApp } from './SignedInApp';
import { useAppRoute } from './useAppRoute';
import { useAppNavigation } from './useAppNavigation';
import { useAppSession } from './useAppSession';
import { useInviteVisit } from './useInviteVisit';
import { usePasswordResetVisit } from './usePasswordResetVisit';
import { useOidcEntry } from './useOidcEntry';
import { useOidcOutcome } from './useOidcOutcome';
import type { Route } from './routes';

/**
 * The one router for the app; every route, link and history entry goes through it. Location updates are not wrapped in
 * a transition: the screen and the session state a move depends on (a household switch, a sign-in, a membership change)
 * commit in the same render, as they did before the router, so no frame shows the old screen with the new state.
 */
export function App() {
  return <BrowserRouter useTransitions={false}><AppRoutes /></BrowserRouter>;
}

/** The routes of one-time links (invitation, password reset, consent). A pending account completing its household keeps them. */
const ONE_TIME_LINK_KINDS: ReadonlySet<Route['kind']> = new Set(['invite', 'resetPassword', 'connect']);

/**
 * A pending account's whole app: the household step, under the same screen-transition context as every other screen,
 * whatever address it opened. Completing it opens Home, unless the address is a one-time link the person followed,
 * which keeps its address so that flow can still finish.
 */
function PendingAccount({ session, routeState, actions }: {
  session: Session;
  routeState: ReturnType<typeof useAppRoute>;
  actions: ReturnType<typeof useAppSession>;
}) {
  const keepsAddress = ONE_TIME_LINK_KINDS.has(routeState.route.kind);
  return (
    <ScreenTransitionContext value={routeState.screenTransitions}>
      <RegistrationHouseholdScreen
        session={session}
        onCompleted={keepsAddress ? actions.updateSession : actions.householdCreated}
        onSessionEnded={actions.sessionEnded}
        onSignedOut={actions.signedOut}
      />
    </ScreenTransitionContext>
  );
}

function AppRoutes() {
  const [oidcOutcome, setOidcOutcome] = useOidcOutcome();
  const entry = useOidcEntry();
  const invite = useInviteVisit();
  const resetToken = usePasswordResetVisit();
  const connect = useConnectVisit();
  const routeState = useAppRoute();
  const session = useAppSession({
    transitionedRef: routeState.transitioned,
    setOidcOutcome,
    entry,
  });
  const [homeNotice, dismissHomeNotice] = useHomeNotice(session, entry);
  const navigation = useAppNavigation({
    route: routeState.route,
    transitionedRef: routeState.transitioned,
    setAllItemsVisit: routeState.setAllItemsVisit,
    setOidcOutcome,
    clearHomeNotice: dismissHomeNotice,
    state: session.state,
  });
  const { state } = session;

  // A self-registered account with no household yet may reach nothing else, whatever address it opened (see PendingAccount).
  if (state.kind === 'signedIn' && state.session.onboardingRequired) return <PendingAccount session={state.session} routeState={routeState} actions={session} />;

  if (routeState.route.kind === 'resetPassword') {
    return <ResetRoute token={resetToken} signedIn={state.kind === 'signedIn'} transitioned={routeState.screenTransitions} onRedeemed={session.passwordResetCompleted} />;
  }
  if (state.kind === 'signedIn' && routeState.route.kind === 'connect') {
    return <ConnectRoute visit={connect} session={state.session} transitioned={routeState.screenTransitions} onSignedOut={session.connectSignedOut} onHome={navigation.goHome} />;
  }
  if (state.kind === 'signedIn') {
    return (
      <SignedInApp
        route={routeState.route}
        session={state.session}
        inviteVisit={invite.inviteVisit}
        inviteToken={invite.inviteToken}
        allItemsVisit={routeState.allItemsVisit}
        transitioned={routeState.screenTransitions}
        homeNotice={homeNotice}
        onDismissNotice={dismissHomeNotice}
        onContinuePending={session.pendingSignedOut}
        navigation={navigation}
        sessionActions={session}
      />
    );
  }

  return (
    <ScreenTransitionContext value={routeState.screenTransitions}>
      {state.kind === 'signedOut' && routeState.route.kind === 'invite' ? (
        <InviteScreen
          key={invite.inviteVisit}
          token={invite.inviteToken}
          onSignedIn={session.signedIn}
          onSignedOut={session.inviteSignedOut}
          onAccountReady={session.accountReady}
          onJoinedSignedOut={session.signedOut}
          focusLogin={session.inviteFocusLogin}
        />
      ) : (
        <SignedOutApp
          state={state}
          retry={session.retry}
          signedIn={session.signedIn}
          signedOut={session.signedOut}
          accountReadyNotice={session.accountReadyNotice}
          oidcOutcome={oidcOutcome}
          sessionEndedNotice={session.sessionEndedNotice}
          passwordResetNotice={session.passwordResetNotice}
          loginPrefill={session.loginPrefill}
          oidcContinue={entry.continueRequested}
          oidcContinueExpired={session.oidcContinueExpired}
          continueCancelled={session.continueCancelled}
          continueExpired={session.continueExpired}
          connectOutcome={connect.outcome}
        />
      )}
    </ScreenTransitionContext>
  );
}
