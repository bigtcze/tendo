import { LanguageSwitch } from '../../app/LanguageSwitch';
import { useTranslation } from 'react-i18next';
import { AppearanceControl } from '../../theme/AppearanceControl';

/**
 * One compact preference: the title and its one-line description, then the control. On phones the control stacks
 * under the copy; from `sm` the copy sits on the left and the control on the right.
 */
function PreferenceRow({ title, description, children }: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid gap-3 py-4 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-6">
      <div className="min-w-0">
        <h3 className="font-semibold text-ink">{title}</h3>
        <p className="mt-1 max-w-prose text-small text-muted">{description}</p>
      </div>
      <div className="min-w-0 sm:justify-self-end">{children}</div>
    </div>
  );
}

/** Appearance and language inside the Preferences group: one run of rows, with a hairline only between them. */
export function AccountPreferences() {
  const { t } = useTranslation();
  return (
    <div className="divide-y divide-line">
      <PreferenceRow title={t('account.appearance.title')} description={t('account.appearance.body')}>
        <AppearanceControl />
      </PreferenceRow>
      <PreferenceRow title={t('account.preferences.title')} description={t('account.preferences.body')}>
        <LanguageSwitch stacked />
      </PreferenceRow>
    </div>
  );
}
