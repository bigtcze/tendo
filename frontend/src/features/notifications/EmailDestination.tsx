import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, BUSY_LOOK } from '../../components/ui/button';
import { Notice } from '../../components/ui/notice';
import { EmailAddressStep } from './EmailAddressStep';
import { EmailCodeStep } from './EmailCodeStep';
import { EmailDestinationTest } from './EmailDestinationTest';
import { languageLine } from './emailModel';
import type { EmailSettings } from './notificationsApi';
import type { EmailAddressState } from './useEmailAddress';

/** Where reminders go: the confirmed address and where it came from, or the statement that nothing is sent without one. */
function DestinationSummary({ settings }: { settings: EmailSettings }) {
  const { t } = useTranslation();
  if (!settings.destination) return <p className="text-body text-ink">{t('email.destination.missing')}</p>;
  return <div className="space-y-2">
    <p data-email-destination className="text-body text-ink [overflow-wrap:anywhere]">{settings.destination.address}</p>
    <p className="text-small text-muted">
      {settings.destination.source === 'sign_in' ? t('email.destination.signIn') : t('email.destination.own')}
    </p>
  </div>;
}

/**
 * Which address controls are on screen. With no confirmed address and no code waiting, the address field is the way
 * forward, so it is always offered. With email unavailable a new address cannot be requested, so the field never opens;
 * a pending code can still be confirmed. A pending code is replaced by the field only while the person is changing it.
 */
function addressStepState(settings: EmailSettings, editing: boolean) {
  const pending = Boolean(settings.pendingVerification);
  const destination = Boolean(settings.destination);
  const field = settings.available && (editing || (!destination && !pending));
  return {
    code: !editing,
    change: settings.available && !pending && !editing && destination,
    addressField: field,
  };
}

/** Opens the address field to use a different address. Busy controls stay focusable, so the reader keeps their place. */
function ChangeAddressButton({ busy, onChange }: { busy: boolean; onChange: () => void }) {
  const { t } = useTranslation();
  return <Button variant="secondary" aria-disabled={busy} onClick={() => { if (!busy) onChange(); }}
    className={`w-full sm:w-auto ${BUSY_LOOK}`}>{t('email.address.change')}</Button>;
}

/**
 * Where reminders go, with the one line that says which language emails use, read from the stored value. With no
 * confirmed address the reader is told that nothing is sent and is offered the address field. A pending address shows
 * the code step instead. Changing the address and testing need email to be available; a pending code can still be
 * confirmed when it is not, but nothing else that sends is offered.
 */
export function EmailDestination({ settings, address, busy }: {
  settings: EmailSettings;
  address: EmailAddressState;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const destination = settings.destination;
  const pending = settings.pendingVerification;
  const shown = addressStepState(settings, address.editing);

  // Focus goes to the destination heading when a step closes or an address is confirmed, so it never falls to the page.
  useEffect(() => {
    if (address.destinationFocus > 0) headingRef.current?.focus();
  }, [address.destinationFocus]);

  return <div className="space-y-4 border-t border-line pt-6">
    <h3 ref={headingRef} tabIndex={-1} className="text-body font-semibold text-ink focus:outline-none">
      {t('email.destination.title')}
    </h3>
    <DestinationSummary settings={settings} />

    {settings.enabled && !destination ? <Notice tone="error" role={null}>{t('email.destination.waiting')}</Notice> : null}

    {shown.code && pending ? <EmailCodeStep pending={pending} address={address} busy={busy} available={settings.available} /> : null}

    {shown.change ? <ChangeAddressButton busy={busy} onChange={() => address.startChange()} /> : null}

    {shown.addressField ? <EmailAddressStep address={address} busy={busy} hasDestination={Boolean(destination)}
      canCancel={Boolean(destination || pending)} /> : null}

    {settings.available && destination ? <EmailDestinationTest address={destination.address} busy={busy}
      sending={address.busyAction === 'test'} onTest={() => void address.test()} /> : null}

    <p data-email-language className="text-small text-muted">{t(languageLine(settings.language))}</p>
  </div>;
}
