import { useRef } from 'react';
import { AccountActions } from '../../app/AccountActions';
import { Heading } from '../../app/Heading';
import { Layout } from '../../app/Layout';
import type { PlainKey } from '../../i18n';
import { useTranslation } from 'react-i18next';
import { AccountAvatar } from '../members/AccountAvatar';
import { EmailNotificationSection } from '../notifications/EmailNotificationSection';
import { ConnectedAppsSection } from '../mcp/ConnectedAppsSection';
import { OwnAiAppsSection } from '../mcp/OwnAiAppsSection';
import { AccountPasswordSection } from './AccountPasswordSection';
import { AccountPreferences } from './AccountPreferences';
import type { Session } from './sessionApi';

/** How this session signed in. A pre-upgrade session does not say, so its summary names only the login. */
const SIGN_IN: Partial<Record<Session['signInMethod'], PlainKey>> = {
  password: 'account.identity.password',
  oidc: 'account.identity.sso',
};

/**
 * Account is an identity summary, then two groups separated by a top rule: sign-in and security, and preferences.
 * The AI apps and connected apps sections follow and only show once they apply. Household membership and Leave live
 * on Members, and the installation's Admin center is reached from the navigation.
 */
export function AccountScreen({ session, onSessionChanged, onSignedOut }: {
  session: Session;
  onSessionChanged: (session: Session) => void;
  onSignedOut: () => void;
}) {
  const { t } = useTranslation();
  /** Last-resort focus target when a disconnect leaves the connected-apps section with nothing to focus. */
  const pageHeadingRef = useRef<HTMLHeadingElement>(null);
  const signIn = SIGN_IN[session.signInMethod];

  return (
    <Layout
      actions={<AccountActions userId={session.userId} login={session.login} photoVersion={session.photoVersion} onSignedOut={onSignedOut} />}
    >
      <section className="settle">
        <Heading className="text-h1 font-semibold text-ink" headingRef={pageHeadingRef}>{t('account.title')}</Heading>
        <div className="mt-6 max-w-3xl sm:mt-8">
          <div data-account-identity className="flex min-w-0 items-center gap-3">
            <AccountAvatar userId={session.userId} login={session.login} photoVersion={session.photoVersion} />
            <div className="min-w-0">
              <p className="break-words font-semibold text-ink">{session.login}</p>
              {session.instanceAdmin ? <p className="text-small text-muted">{t('instanceAdmin.label')}</p> : null}
              {signIn ? <p className="text-small text-muted">{t(signIn)}</p> : null}
            </div>
          </div>
          <section aria-labelledby="account-security-heading" className="mt-8 sm:mt-10">
            <h2 id="account-security-heading" className="text-h2 text-ink">{t('account.group.security')}</h2>
            <div className="mt-4">
              <AccountPasswordSection session={session} onChanged={onSessionChanged} onSignedOut={onSignedOut} />
            </div>
          </section>
          <section aria-labelledby="account-preferences-heading" className="mt-8 border-t border-line pt-6 sm:mt-10">
            <h2 id="account-preferences-heading" className="text-h2 text-ink">{t('account.group.preferences')}</h2>
            <div className="mt-4">
              <AccountPreferences />
            </div>
          </section>
          <EmailNotificationSection viewerId={session.userId} onSignedOut={onSignedOut} />
        </div>
        <OwnAiAppsSection viewerId={session.userId} householdId={session.defaultHouseholdId ?? null} onSignedOut={onSignedOut} />
        <ConnectedAppsSection viewerId={session.userId} onSignedOut={onSignedOut} pageHeadingRef={pageHeadingRef} />
      </section>
    </Layout>
  );
}
