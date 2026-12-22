import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LoadError } from '../../components/ui/load-error';
import { LoadingLine } from '../../components/ui/loading-line';
import { Notice } from '../../components/ui/notice';
import type { PlainKey } from '../../i18n';
import { translateKey } from '../../i18n';
import { EmailDestination } from './EmailDestination';
import { EmailPreferences } from './EmailPreferences';
import type { EmailNotice } from './emailModel';
import type { EmailSettings } from './notificationsApi';
import { useEmailAddress } from './useEmailAddress';
import { useEmailSettings } from './useEmailSettings';
import { useWriteGate } from './useWriteGate';

const HEADING_ID = 'account-email-heading';

/** The one line under the heading: unavailable says so, otherwise it says what reminders need. */
function leadKey(settings: EmailSettings): PlainKey {
  if (!settings.available) return 'email.unavailable';
  return settings.destination ? 'email.body.set' : 'email.body.none';
}

/**
 * True when a notice would repeat the line under the heading (unavailable). Such a notice is still announced, but it is
 * not shown a second time.
 */
function repeatsLead(message: EmailNotice['message'], settings: EmailSettings | undefined): boolean {
  return message === 'email.unavailable' && settings !== undefined && !settings.available;
}

/**
 * Email notifications on Account, after the preferences: whether reminders are sent by email, where they go and in
 * which language. The section stays visible when email is unavailable, so the person sees why nothing is sent and
 * that their choices are kept. A failed load has its own retry and never breaks the rest of Account.
 */
export function EmailNotificationSection({ viewerId, onSignedOut }: { viewerId: string; onSignedOut: () => void }) {
  const { t } = useTranslation();
  const [notice, setNotice] = useState<EmailNotice | null>(null);
  const gate = useWriteGate();
  const settings = useEmailSettings({ viewerId, onSignedOut, gate, setNotice });
  const address = useEmailAddress({ settings, gate, setNotice });
  const data = settings.data;

  return <section aria-labelledby={HEADING_ID} className="mt-8 border-t border-line pt-6 sm:mt-10">
    <h2 id={HEADING_ID} className="text-h2 text-ink">{t('email.title')}</h2>
    {data ? <p className="mt-1 max-w-prose text-small text-muted">{t(leadKey(data.settings))}</p> : null}

    {settings.loading ? <LoadingLine className="mt-4">{t('email.loading')}</LoadingLine> : null}
    {settings.failed ? <LoadError className="mt-4" message={t('email.error.load')}
      retryLabel={t('app.error.retry')} onRetry={settings.retry} /> : null}

    {data ? <div className="mt-6 grid gap-6">
      <EmailPreferences settings={data.settings} busy={gate.busy}
        onEnabled={settings.setEnabled} onAdvance={settings.setAdvanceReminder} />
      <EmailDestination settings={data.settings} address={address} busy={gate.busy} />
    </div> : null}

    <div role="alert" className="empty:contents">
      {notice?.tone === 'error' && repeatsLead(notice.message, data?.settings)
        ? <p className="sr-only">{translateKey(t, notice.message)}</p> : null}
      {notice?.tone === 'error' && !repeatsLead(notice.message, data?.settings)
        ? <Notice tone="error" role={null} className="mt-4">{translateKey(t, notice.message)}</Notice> : null}
    </div>
    <div role="status" aria-live="polite" aria-atomic="true" className="empty:contents">
      {notice?.tone === 'success' ? <Notice tone="success" role={null} className="mt-4">{translateKey(t, notice.message)}</Notice> : null}
    </div>
  </section>;
}
