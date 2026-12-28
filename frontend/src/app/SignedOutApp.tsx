import { useLocation, useNavigate } from 'react-router';
import { LoginScreen } from '../features/auth/LoginScreen';
import { OidcContinueScreen } from '../features/auth/OidcContinueScreen';
import { OnboardingScreen } from '../features/auth/OnboardingScreen';
import type { Translate, PlainKey } from '../i18n';
import { useTranslation } from 'react-i18next';
import { ErrorScreen, LoadingScreen, NotFoundScreen } from './StatusScreens';
import { useMarkScreenTransition } from './Heading';
import { Layout } from './Layout';
import { routeForPath, type Route } from './routes';
import type { BootState } from './useAppSession';
import type { OidcErrorCode } from '../features/auth/oidcApi';
import type { Session } from '../features/auth/sessionApi';
// A sign-in begun anywhere but the consent page abandons any pending consent, so it can never return there.
import { clearConnectEntry, markConnectReturn } from '../features/mcp/connectEntry';
import { ConnectProblem, connectProblemKey } from '../features/mcp/ConnectProblem';
import type { ConnectOutcome } from './useConnectVisit';

export type Props = {
  state: BootState;
  retry: () => void;
  signedIn: (session: Session, notice?: PlainKey | null) => void;
  signedOut: () => void;
  accountReadyNotice: boolean;
  oidcOutcome: OidcErrorCode | null;
  sessionEndedNotice: boolean;
  passwordResetNotice: boolean;
  loginPrefill: string | null;
  oidcContinue: boolean;
  oidcContinueExpired: boolean;
  continueCancelled: () => void;
  continueExpired: () => void;
  connectOutcome: ConnectOutcome;
};

/** Signed out at /connect without a stored request: the calm problem state replaces sign-in, never a login prompt. */
function connectUnusable(props: Props, route: Route): boolean {
  return route.kind === 'connect' && !props.oidcContinue && props.connectOutcome.kind !== 'request';
}

function connectProblemMessage(outcome: ConnectOutcome): PlainKey {
  if (outcome.kind === 'error') return connectProblemKey(outcome.code);
  return 'connect.problem.request';
}

/** Signed out, Home is the sign-in screen at `/`, so a full navigation there is the simplest honest way back. */
const goHome = () => window.location.assign('/');

export function SignedOutApp(props: Props) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const markTransition = useMarkScreenTransition();
  const route = routeForPath(pathname);
  const notice = getLoginNotice(props, t, route);
  // Back from the form opened at /register: the sign-in screen at / replaces that entry, and its heading takes focus.
  const goSignIn = () => {
    markTransition();
    navigate('/', { replace: true });
  };
  return <Layout>
    {props.state.kind === 'loading' ? <LoadingScreen message={t('app.loading')} signedOut /> : null}
    {props.state.kind === 'error' ? <ErrorScreen onRetry={props.retry} signedOut /> : null}
    {props.state.kind === 'setupRequired' ? <OnboardingScreen onSignedIn={props.signedIn} onSetupComplete={props.signedOut} /> : null}
    {props.state.kind === 'signedOut' && route.kind === 'notFound' ? <NotFoundScreen signedOut /> : null}
    {props.state.kind === 'signedOut' && connectUnusable(props, route) ? (
      <ConnectProblem messageKey={connectProblemMessage(props.connectOutcome)} onHome={goHome} />
    ) : null}
    {props.state.kind === 'signedOut' && route.kind !== 'notFound' && !connectUnusable(props, route) ? (
      props.oidcContinue
        ? <OidcContinueScreen
          onSignedIn={props.signedIn}
          onCancelled={props.continueCancelled}
          onExpired={props.continueExpired}
        />
        : <LoginScreen
          key={route.kind === 'register' ? 'register' : 'sign-in'}
          onSignedIn={props.signedIn}
          notice={notice}
          initialLogin={props.loginPrefill ?? undefined}
          onSignInStart={route.kind === 'connect' ? markConnectReturn : clearConnectEntry}
          direct={route.kind === 'register'}
          onDirectBack={goSignIn}
        />
    ) : null}
  </Layout>;
}

/** The consent page explains why sign-in is needed, unless an outcome of the attempt already has its own notice. */
export function getLoginNotice(props: Props, t: Translate, route: Route = { kind: 'login' }): string | undefined {
  if (props.passwordResetNotice) return t('reset.notice.success');
  if (props.accountReadyNotice) return t('invite.error.accountReady');
  if (props.oidcOutcome) return t(`oidc.error.${props.oidcOutcome}`);
  if (props.oidcContinueExpired) return t('oidc.continue.expired');
  if (props.sessionEndedNotice) return t('login.sessionEnded');
  if (route.kind === 'connect') return t('connect.signIn.notice');
  return undefined;
}
