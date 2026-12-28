import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import type { Session } from './sessionApi';
import { errorTarget, fieldIds } from './onboardingModel';
import { OnboardingError, TextField } from './OnboardingScreen';
import { useRegisterActions } from './useRegisterActions';

/** The create-account form on the sign-in screen: the setup form's two fields, messages and focus rules. */
export function RegisterPanel({
  onSignedIn,
  onBack,
  onRefused,
}: {
  onSignedIn: (session: Session) => void;
  onBack: () => void;
  onRefused: () => void;
}) {
  const { t } = useTranslation();
  const form = useRegisterActions({ onSignedIn, onRefused });
  const target = form.error ? errorTarget(form.error) : null;
  // The panel replaces the sign-in form, so the caret lands on its first field.
  useEffect(() => {
    document.getElementById(fieldIds.login)?.focus();
  }, []);
  return (
    <form onSubmit={form.submit} className="grid gap-5 p-5 sm:p-7" noValidate>
      <TextField
        id={fieldIds.login}
        name="login"
        label={t('onboarding.login')}
        type="text"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        value={form.loginName}
        invalid={target === 'login'}
        onChange={form.setLoginName}
        hintId="onboarding-login-hint"
        hint={t('onboarding.login.hint')}
      />
      <TextField
        id={fieldIds.password}
        name="password"
        label={t('onboarding.password')}
        type="password"
        autoComplete="new-password"
        value={form.password}
        invalid={target === 'password'}
        onChange={form.setPassword}
        hintId="onboarding-password-hint"
        hint={t('onboarding.password.hint')}
      />
      <OnboardingError error={form.error} />
      <Button type="submit" disabled={form.pending} className="w-full">
        {form.pending ? t('register.submitting') : t('register.submit')}
      </Button>
      <Button type="button" variant="quiet" className="w-full" disabled={form.pending} onClick={onBack}>
        {t('register.back')}
      </Button>
    </form>
  );
}
