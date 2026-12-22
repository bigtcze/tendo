import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { SettingSwitch } from '../installation/AiAppsFields';
import type { EmailSettings } from './notificationsApi';

/**
 * The two switches: reminders, and the 3-day reminder that depends on them. The dependent switch stays visible but
 * disabled while reminders are off, and keeps its saved value so turning reminders back on restores it. While a save
 * is out a switch is only `busy`: it keeps keyboard focus and refuses a second change.
 */
export function EmailPreferences({ settings, busy, onEnabled, onAdvance }: {
  settings: EmailSettings;
  busy: boolean;
  onEnabled: (enabled: boolean) => void;
  onAdvance: (advanceReminder: boolean) => void;
}) {
  const { t } = useTranslation();
  const uid = useId();
  const locked = !settings.available;
  return <div className="grid gap-6">
    <SettingSwitch id={`${uid}-enabled`} label={t('email.enabled.label')} hint={t('email.enabled.hint')}
      checked={settings.enabled} disabled={locked} busy={busy} onChange={onEnabled} />
    <SettingSwitch id={`${uid}-advance`} label={t('email.advance.label')} hint={t('email.advance.hint')}
      checked={settings.advanceReminder} disabled={locked || !settings.enabled} busy={busy} onChange={onAdvance} />
  </div>;
}
