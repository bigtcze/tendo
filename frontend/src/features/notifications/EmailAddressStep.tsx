import { useEffect, useId, useRef, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, BUSY_LOOK } from '../../components/ui/button';
import { Field } from '../../components/ui/field';
import { Input } from '../../components/ui/input';
import type { EmailAddressState } from './useEmailAddress';

/**
 * The step where a new address is typed. With a confirmed address the copy says the current one stays in use until the
 * new one is confirmed. Cancel is offered whenever there is something to go back to: a confirmed address or a pending
 * code. Busy controls stay focusable (`aria-disabled`), so the reader keeps their place while a request is out.
 */
export function EmailAddressStep({ address, busy, hasDestination, canCancel }: {
  address: EmailAddressState;
  busy: boolean;
  hasDestination: boolean;
  canCancel: boolean;
}) {
  const { t } = useTranslation();
  const uid = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const error = address.fieldError?.field === 'address' ? address.fieldError.message : null;
  const sending = address.busyAction === 'send';
  // A new step starts with focus on its field; an unchanged re-render never moves it.
  useEffect(() => {
    if (address.addressFocus > 0) inputRef.current?.focus();
  }, [address.addressFocus]);

  // A busy submit is refused by the gate, so a second Enter or click changes nothing while the first request is out.
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || address.address.trim() === '') return;
    await address.send(address.address, 'address');
  }

  return <form noValidate onSubmit={(event) => void submit(event)} className="grid gap-4">
    <h4 className="text-body font-semibold text-ink">
      {hasDestination ? t('email.address.changeTitle') : t('email.address.add')}
    </h4>
    <Field id={`${uid}-address`} label={t('email.address.label')} hint={t('email.address.hint')}
      error={error ? t(error) : undefined}>
      {(control) => <Input {...control} ref={inputRef} type="email" inputMode="email" autoComplete="email"
        spellCheck={false} autoCapitalize="none" maxLength={254} value={address.address} readOnly={busy}
        onChange={(event) => address.setAddress(event.currentTarget.value)} className="break-all" />}
    </Field>
    {hasDestination ? <p className="text-small text-muted">{t('email.address.current')}</p> : null}
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
      <Button type="submit" aria-disabled={busy || address.address.trim() === ''}
        className={`w-full sm:w-auto ${BUSY_LOOK}`}>
        {sending ? t('email.address.sending') : t('email.address.send')}
      </Button>
      {canCancel ? <Button variant="quiet" aria-disabled={busy} onClick={() => { if (!busy) address.cancelChange(); }}
        className={`w-full sm:w-auto ${BUSY_LOOK}`}>{t('email.address.cancel')}</Button> : null}
    </div>
  </form>;
}
