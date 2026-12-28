import { useEffect, useRef } from 'react';
import { Button } from '../../components/ui/button';
import { NoticeRegion } from '../../components/ui/notice';
import { LoginProviderOptions, OPTIONS_SECTION } from './LoginProviderOptions';
import { RegisterPanel } from './RegisterPanel';
import { useCreateAccountMode } from './useRegistrationAvailability';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { type PlainKey, translateKey } from '../../i18n';
import { useTranslation } from 'react-i18next';
import type { Session } from './sessionApi';
import { type StartResult } from './oidcApi';
import { useLoginActions } from './useLoginActions';
import { useOidcProviderStatus } from './useOidcProviderStatus';
import { AUTH_TITLE_CLASS, Heading } from '../../app/Heading';
import { LoadingScreen } from '../../app/StatusScreens';

const errorKeys: Record<'invalid' | 'rateLimited' | 'unavailable', PlainKey> = {
  invalid: 'login.error.invalid',
  rateLimited: 'login.error.rateLimited',
  unavailable: 'login.error.unavailable',
};

type StartFailure = Exclude<StartResult['kind'], 'redirect'>;
const startErrorKeys: Record<Exclude<StartFailure, 'providerUnavailable'>, PlainKey> = {
  unauthenticated: 'oidc.start.unavailable',
  alreadySignedIn: 'oidc.error.session_changed',
  disabled: 'oidc.start.disabled',
  rateLimited: 'oidc.start.rateLimited',
  invalidInvitation: 'oidc.start.unavailable',
  unavailable: 'oidc.start.unavailable',
};

function LoginForm({
  notice, loginName, setLoginName, password, setPassword, pending, oidcPending, message, submit, passwordRef,
}: {
  notice?: string;
  loginName: string;
  setLoginName: (value: string) => void;
  password: string;
  setPassword: (value: string) => void;
  pending: boolean;
  oidcPending: boolean;
  message: string | null;
  submit: (event: React.FormEvent<HTMLFormElement>) => void;
  passwordRef: React.RefObject<HTMLInputElement | null>;
}) {
  const { t } = useTranslation();
  return (
    <div className="p-5 sm:p-7">
      <NoticeRegion message={notice} className={notice ? 'mb-5' : undefined} />
      <form aria-label={t('login.heading')} onSubmit={(event) => void submit(event)} className="grid gap-5" noValidate>
        <div className="space-y-2">
          <Label htmlFor="login">{t('login.login')}</Label>
          <Input
            id="login"
            name="login"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={loginName}
            onChange={(e) => setLoginName(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="password">{t('login.password')}</Label>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            ref={passwordRef}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={false}
            aria-describedby={message ? 'login-error' : undefined}
          />
        </div>
        <div id="login-error" role="alert" className="empty:contents">
          {message ? (
            <div className="rounded-xl border border-danger bg-danger-bg px-4 py-3 text-small text-danger">
              {message}
            </div>
          ) : null}
        </div>
        <Button type="submit" disabled={pending || oidcPending} className="w-full">
          {pending ? t('login.submitting') : t('login.submit')}
        </Button>
      </form>
    </div>
  );
}

/** The entry to account creation under the sign-in form. Returning from the form focuses this button, not the page. */
function CreateAccountEntry({ returning, disabled, onOpen }: { returning: boolean; disabled: boolean; onOpen: () => void }) {
  const { t } = useTranslation();
  const buttonRef = useRef<HTMLButtonElement>(null);
  // The entry mounts again when the form closes, so this is where focus goes back to.
  useEffect(() => {
    if (returning) buttonRef.current?.focus();
  }, [returning]);
  return (
    <div className={OPTIONS_SECTION}>
      <Button ref={buttonRef} type="button" variant="secondary" className="w-full" disabled={disabled} onClick={onOpen}>
        {t('register.open')}
      </Button>
    </div>
  );
}

function CreateAccount({ onSignedIn, onBack, onRefused }: {
  onSignedIn: (session: Session) => void;
  onBack: () => void;
  onRefused: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="settle mx-auto w-full max-w-md lg:mt-10">
      <Heading className={AUTH_TITLE_CLASS}>{t('register.heading')}</Heading>
      <p className="mt-3 text-center text-base text-muted text-pretty">{t('register.intro')}</p>
      <div className="mt-8 w-full overflow-hidden rounded-2xl border border-line bg-raised">
        <RegisterPanel onSignedIn={onSignedIn} onBack={onBack} onRefused={onRefused} />
      </div>
    </section>
  );
}

/**
 * The sign-in screen. `direct` is the /register address: it shows a loading line until availability answers, opens the
 * create-account form when registration is enabled, and otherwise shows the ordinary sign-in screen with a notice: that
 * the installation takes no new accounts when the server said so, or that availability could not be checked.
 */
export function LoginScreen({ onSignedIn, notice, initialLogin, onSignInStart, direct = false, onDirectBack }: {
  onSignedIn: (session: Session) => void;
  notice?: string;
  initialLogin?: string;
  onSignInStart?: () => void;
  direct?: boolean;
  /** Back from a form opened at the /register address: the app leaves that address for the sign-in screen. */
  onDirectBack?: () => void;
}) {
  const { t } = useTranslation();
  const oidcButtonRef = useRef<HTMLButtonElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const create = useCreateAccountMode(direct);
  const status = useOidcProviderStatus(
    () => passwordRef.current?.focus(),
    () => oidcButtonRef.current?.focus(),
  );
  const { provider, status: oidcStatus, pending: oidcStatusPending, retryRef: statusRetryRef, retry: loadOidcStatus } = status;
  const actions = useLoginActions({
    onSignedIn,
    initialLogin,
    focusPassword: () => passwordRef.current?.focus(),
    focusProvider: () => oidcButtonRef.current?.focus(),
    onProviderDisabled: status.disableProvider,
    onSignInStart,
  });
  const { loginName, setLoginName, password, setPassword, pending, error, oidcPending, oidcError } = actions;
  const message = error ? t(errorKeys[error])
    : oidcError === 'providerUnavailable' ? translateKey(t, { key: 'oidc.start.providerUnavailable', params: { provider: provider ?? '' } })
    : oidcError ? t(startErrorKeys[oidcError]) : null;

  // The direct link waits for the availability answer: no sign-in flash before the form, and no form before "open".
  if (direct && create.loading) return <LoadingScreen message={t('app.loading')} signedOut />;

  if (create.open) {
    return <CreateAccount onSignedIn={onSignedIn} onBack={direct && onDirectBack ? onDirectBack : create.close} onRefused={create.refuse} />;
  }

  return (
    <section className="settle mx-auto w-full max-w-md lg:mt-10">
      <Heading className={AUTH_TITLE_CLASS}>{t('login.welcome')}</Heading>
      <div className="mt-8 w-full overflow-hidden rounded-2xl border border-line bg-raised">
        <LoginForm
          notice={direct && create.directNotice ? t(create.directNotice) : notice}
          loginName={loginName}
          setLoginName={setLoginName}
          password={password}
          setPassword={setPassword}
          pending={pending}
          oidcPending={oidcPending}
          message={message}
          submit={actions.submit}
          passwordRef={passwordRef}
        />
        <LoginProviderOptions
          provider={provider}
          status={oidcStatus}
          statusPending={oidcStatusPending}
          passwordPending={pending}
          oidcPending={oidcPending}
          oidcError={oidcError !== null}
          retryRef={statusRetryRef}
          providerRef={oidcButtonRef}
          retry={loadOidcStatus}
          signIn={() => void actions.signInWithProvider()}
        />
        {create.enabled ? <CreateAccountEntry returning={create.returning} disabled={pending || oidcPending} onOpen={create.openForm} /> : null}
      </div>
    </section>
  );
}
