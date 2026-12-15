import { Link } from 'react-router';
import { Button, buttonLook } from '../components/ui/button';
import { LoadingLine } from '../components/ui/loading-line';
import { useTranslation } from 'react-i18next';
import { Heading, useMarkScreenTransition } from './Heading';
import { NavLink } from './NavLink';

/**
 * Signed in in the household shell, a state opens at the top of the household page column, at its left edge, like every
 * other household page (the shell already centres that column); the reading measure keeps the sentence comfortable.
 * Signed out, main follows its content and the language footer comes right after it, so the state opens at the top
 * and takes the sign-in family's narrow centred column (login, reset link, OIDC continue) instead of pushing the
 * footer into the middle of the page or hanging left of it. The centred heading is balanced and the sentence
 * wraps prettily, so neither leaves one word alone on a line.
 */
function stateColumn(signedOut: boolean) {
  return signedOut
    ? 'mx-auto w-full max-w-md text-center text-balance lg:mt-10'
    : 'w-full max-w-2xl';
}

/** Signed out the sentence fills the narrow column; signed in it keeps a readable measure in the wide one. */
function bodyText(signedOut: boolean) {
  return `mt-3 text-body text-muted ${signedOut ? 'text-pretty' : 'max-w-prose'}`;
}

/** The one way out follows the column: centred under a centred sentence, at the start edge in the household. */
function actionRow(signedOut: boolean) {
  return signedOut ? 'mt-6 flex justify-center' : 'mt-6';
}

/**
 * The secondary full-page states are plain content in that column: the shell names each screen with its own
 * heading alone, so no panel frame or eyebrow line is drawn around it.
 */
export function NotFoundScreen({ signedOut = false, onHome }: { signedOut?: boolean; onHome?: () => void }) {
  const { t } = useTranslation();
  const markTransition = useMarkScreenTransition();
  return (
    <section className={`settle ${stateColumn(signedOut)}`}>
      <Heading className="text-h1 leading-8 font-semibold text-ink">{t('app.notFound.title')}</Heading>
      <p className={bodyText(signedOut)}>{t(signedOut ? 'app.notFound.bodySignedOut' : 'app.notFound.body')}</p>
      <div className={actionRow(signedOut)}>
        {signedOut
          // Signed out, the sign-in move replaces this entry (as the base did), and the login heading takes focus.
          ? <Link to="/login" replace onClick={markTransition} {...buttonLook()}>{t('app.notFound.signIn')}</Link>
          // Signed in, Home is the app's own Home move, so it resets the same transient state as every other move.
          : <NavLink href="/" onNavigate={onHome ?? (() => undefined)} {...buttonLook()}>{t('app.notFound.home')}</NavLink>}
      </div>
    </section>
  );
}

export function LoadingScreen({ message, signedOut = false }: { message?: string; signedOut?: boolean }) {
  const { t } = useTranslation();
  return (
    <section className={stateColumn(signedOut)}>
      <LoadingLine>{message ?? t('app.loading')}</LoadingLine>
    </section>
  );
}

export function ErrorScreen({ onRetry, signedOut = false }: { onRetry: () => void; signedOut?: boolean }) {
  const { t } = useTranslation();
  return (
    <section className={`settle ${stateColumn(signedOut)}`}>
      <Heading className="text-h1 leading-8 font-semibold text-ink">{t('app.error.title')}</Heading>
      <p className={bodyText(signedOut)}>{t('app.error.body')}</p>
      <div className={actionRow(signedOut)}>
        <Button type="button" onClick={onRetry}>
          {t('app.error.retry')}
        </Button>
      </div>
    </section>
  );
}
