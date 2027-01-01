import { useTranslation } from 'react-i18next';
import { AUTH_TITLE_CLASS, Heading } from '../../app/Heading';
import { Layout } from '../../app/Layout';
import { AccountActions } from '../../app/AccountActions';
import type { Session } from './sessionApi';
import { errorTarget } from './onboardingModel';
import { OnboardingError, OnboardingSubmit, TextField, TimezoneField } from './OnboardingScreen';
import { useRegistrationHouseholdForm } from './useRegistrationHouseholdForm';

/**
 * The only screen a pending self-registered account can reach: name the first household, or sign out. Nothing here
 * reads household data, so none of the app's navigation is offered.
 */
export function RegistrationHouseholdScreen({
  session,
  onCompleted,
  onSessionEnded,
  onSignedOut,
}: {
  session: Session;
  onCompleted: (session: Session) => void;
  onSessionEnded: () => void;
  onSignedOut: () => void;
}) {
  const { t, i18n } = useTranslation();
  const form = useRegistrationHouseholdForm({ onCompleted, onSessionEnded });
  const target = form.error ? errorTarget(form.error) : null;

  return (
    <Layout
      actions={
        <AccountActions userId={session.userId} login={session.login} photoVersion={session.photoVersion} onSignedOut={onSignedOut} />
      }
    >
      <section className="settle mx-auto w-full max-w-md lg:mt-10">
        <Heading className={AUTH_TITLE_CLASS}>{t('registration.household.title')}</Heading>
        <p className="mt-3 text-center text-base text-muted text-pretty">{t('registration.household.intro')}</p>
        <form
          onSubmit={form.submit}
          className="mt-8 grid gap-5 overflow-hidden rounded-2xl border border-line bg-raised p-5 sm:p-7"
          noValidate
        >
          <TextField
            id="household-name"
            name="householdName"
            label={t('onboarding.householdName')}
            type="text"
            autoComplete="off"
            value={form.householdName}
            invalid={target === 'householdName'}
            onChange={form.setHouseholdName}
            placeholder={t('onboarding.householdName.placeholder')}
          />
          <TimezoneField
            value={form.timezone}
            onChange={form.setTimezone}
            invalid={target === 'timezone'}
            zones={form.zones}
            locale={i18n.language}
          />
          <OnboardingError error={form.error} />
          <OnboardingSubmit pending={form.pending} />
        </form>
      </section>
    </Layout>
  );
}
