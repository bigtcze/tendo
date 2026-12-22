import { useEffect, useId, useRef, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, BUSY_LOOK } from '../../components/ui/button';
import { Field } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import { formatExpiry } from './emailModel';
import type { EmailSettings } from './notificationsApi';
import type { EmailAddressState } from './useEmailAddress';

type Pending = NonNullable<EmailSettings['pendingVerification']>;

/**
 * The code step: the address a code went to, when it expires, and the typed code. Nothing submits on typing; the person
 * presses Confirm. The code input takes `one-time-code`, so a phone can offer the code from the message. Every control is
 * `aria-disabled` while a request is out, so focus stays where the reader put it.
 */
export function EmailCodeStep({ pending, address, busy, available }: {
  pending: Pending;
  address: EmailAddressState;
  busy: boolean;
  /** With email unavailable a new code cannot be sent, so only confirming the code that is already pending is offered. */
  available: boolean;
}) {
  const { t, i18n } = useTranslation();
  const uid = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const error = address.fieldError?.field === 'code' ? address.fieldError.message : null;
  const confirming = address.busyAction === 'confirm';
  const empty = address.code.trim() === '';

  // Focus moves to the code field when the step opens, after a send, and after a wrong code is refused.
  useEffect(() => {
    if (address.codeFocus > 0) inputRef.current?.focus();
  }, [address.codeFocus]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || empty) return;
    await address.confirm();
  }

  return <form noValidate onSubmit={(event) => void submit(event)} className="grid gap-4">
    <div className="space-y-2">
      <h4 className="text-body font-semibold text-ink">{t('email.pending.title')}</h4>
      <p className="text-body text-ink [overflow-wrap:anywhere]">{t('email.pending.sent', { address: pending.address })}</p>
      <p className="text-small text-muted" aria-live="off">
        {t('email.pending.expires', { time: formatExpiry(pending.expiresAt, i18n.language) })}
      </p>
    </div>
    <Field id={`${uid}-code`} label={t('email.code.label')} hint={t('email.code.hint')}
      error={error ? t(error) : undefined}>
      {(control) => <Input {...control} ref={inputRef} type="text" inputMode="text" autoComplete="one-time-code"
        autoCapitalize="characters" spellCheck={false} maxLength={64} value={address.code} readOnly={busy}
        onChange={(event) => address.setCode(event.currentTarget.value)} className="font-mono tracking-wider" />}
    </Field>
    <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
      <Button type="submit" aria-disabled={busy || empty} className={`w-full sm:w-auto ${BUSY_LOOK}`}>
        {confirming ? t('email.code.confirming') : t('email.code.confirm')}
      </Button>
      {available ? <Button variant="secondary" aria-disabled={busy} className={`w-full sm:w-auto ${BUSY_LOOK}`}
        onClick={() => { if (!busy) void address.send(pending.address, 'pending'); }}>
        {address.busyAction === 'send' ? t('email.code.sending') : t('email.code.resend')}
      </Button> : null}
      {available ? <Button variant="quiet" aria-disabled={busy} className={`w-full sm:w-auto ${BUSY_LOOK}`}
        onClick={() => { if (!busy) address.startChange(); }}>{t('email.code.otherAddress')}</Button> : null}
    </div>
  </form>;
}
