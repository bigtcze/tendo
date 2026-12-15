import { useEffect, useRef, useState, type ChangeEvent, type RefObject } from 'react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { useTranslation } from 'react-i18next';
import { fieldFailure, formMessageKey } from './passwordChangeModel';
import type { Session } from './sessionApi';
import { usePasswordChange } from './usePasswordChange';

const PANEL_ID = 'account-password-panel';

/** One password entry: the message under it is the only description, and the hint stays in front of the error. */
function PasswordField({ id, label, name, autoComplete, value, onChange, inputRef, invalid, hint, error }: {
  id: string;
  label: string;
  name: string;
  autoComplete: 'current-password' | 'new-password';
  value: string;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  invalid: boolean;
  hint?: string;
  error: string | null;
}) {
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        ref={inputRef}
        id={id}
        name={name}
        type="password"
        autoComplete={autoComplete}
        required
        value={value}
        onChange={onChange}
        aria-invalid={invalid}
        aria-describedby={describedBy}
      />
      {hint ? <p id={`${id}-hint`} className="text-small text-muted">{hint}</p> : null}
      {error ? <p id={`${id}-error`} className="text-small text-danger">{error}</p> : null}
    </div>
  );
}

type Change = ReturnType<typeof usePasswordChange>;

/**
 * The change form inside the open panel. It mounts when the panel opens, so the current-password field takes focus
 * first; collapsing unmounts it, and the section clears the entries it held.
 */
function PasswordForm({ change, onCancel }: { change: Change; onCancel: () => void }) {
  const { t } = useTranslation();
  const {
    currentPassword, setCurrentPassword, newPassword, setNewPassword, confirm, setConfirm,
    failure, pending, currentRef, newRef, confirmRef, submit,
  } = change;
  useEffect(() => { currentRef.current?.focus(); }, [currentRef]);
  const failed = fieldFailure(failure);
  const errorFor = (field: 'current' | 'newPassword' | 'confirm') => (
    failed?.field === field ? t(failed.message) : null
  );
  const currentError = errorFor('current');
  const newError = errorFor('newPassword');
  const confirmError = errorFor('confirm');
  const messageKey = formMessageKey(failure);
  const formMessage = messageKey ? t(messageKey) : null;

  return (
    <form
      aria-label={t('account.password.form.label')}
      onSubmit={(event) => void submit(event)}
      className="grid max-w-md gap-6"
      noValidate
    >
      <PasswordField
        id="account-password-current"
        label={t('account.password.current')}
        name="current-password"
        autoComplete="current-password"
        value={currentPassword}
        onChange={(event) => setCurrentPassword(event.target.value)}
        inputRef={currentRef}
        invalid={currentError !== null}
        error={currentError}
      />
      <PasswordField
        id="account-password-new"
        label={t('account.password.new')}
        name="new-password"
        autoComplete="new-password"
        value={newPassword}
        onChange={(event) => setNewPassword(event.target.value)}
        inputRef={newRef}
        invalid={newError !== null}
        hint={t('account.password.hint')}
        error={newError}
      />
      <PasswordField
        id="account-password-confirm"
        label={t('account.password.confirm')}
        name="confirm-password"
        autoComplete="new-password"
        value={confirm}
        onChange={(event) => setConfirm(event.target.value)}
        inputRef={confirmRef}
        invalid={confirmError !== null}
        error={confirmError}
      />
      {/* The alert host stays mounted and is display:contents while empty, so a message is never inserted into a live
          region that did not exist yet. */}
      <div role="alert" className="empty:contents">
        {formMessage ? <div className="rounded-xl border border-danger bg-danger-bg px-4 py-3 text-small text-danger">{formMessage}</div> : null}
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <Button type="submit" disabled={pending} className="w-full sm:w-auto">
          {pending ? t('account.password.submitting') : t('account.password.submit')}
        </Button>
        <Button variant="quiet" disabled={pending} onClick={onCancel} className="w-full sm:w-auto">
          {t('account.password.cancel')}
        </Button>
      </div>
    </form>
  );
}

/**
 * The password row of the sign-in and security group. Only a session that signed in with the password may change it,
 * so the other kinds state plainly why there is no button and what to do instead: the refusal is a fact about this
 * session, not an error. The change form opens inline from a disclosure button.
 */
export function AccountPasswordSection({ session, onChanged, onSignedOut }: {
  session: Session;
  onChanged: (session: Session) => void;
  onSignedOut: () => void;
}) {
  const { t } = useTranslation();
  const [refused, setRefused] = useState(false);
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const explanationRef = useRef<HTMLParagraphElement>(null);
  const canChange = session.signInMethod === 'password' && !refused;
  // A refusal during submit means the session kind changed under the form, which reads like a pre-upgrade session.
  const explanation = session.signInMethod === 'oidc' && !refused
    ? t('account.password.provider')
    : t('account.password.sessionRequired');
  const expanded = canChange && open;
  // Set when the panel collapses by the reader's choice or a success; the effect below moves focus once the button
  // is enabled again, because a focus call made in the same tick would land on the still-disabled button.
  const returnFocusRef = useRef(false);
  // The hook stays mounted while the panel is closed, so a change still in flight finishes and hands back its session.
  const change = usePasswordChange({
    signInMethod: session.signInMethod,
    onChanged: (next) => {
      returnFocusRef.current = true;
      setOpen(false);
      onChanged(next);
    },
    onSignedOut,
    onRefused: () => {
      setOpen(false);
      setRefused(true);
    },
  });
  const { reset } = change;
  useEffect(() => {
    if (!expanded && returnFocusRef.current) {
      returnFocusRef.current = false;
      toggleRef.current?.focus();
    }
  }, [expanded]);
  // A refusal removes the form and the field that held focus with it, so the explanation takes focus instead of the body,
  // and the typed entries are cleared with the form that held them.
  useEffect(() => {
    if (!refused) return;
    reset();
    explanationRef.current?.focus();
  }, [refused, reset]);

  function openForm() {
    change.reset();
    setOpen(true);
  }
  /** Collapsing empties the entries, so no typed password outlives the panel; focus returns to the button. */
  function cancel() {
    change.reset();
    returnFocusRef.current = true;
    setOpen(false);
  }

  return (
    <section aria-labelledby="account-password-heading">
      <h3 id="account-password-heading" className="text-body font-semibold text-ink">{t('account.password.title')}</h3>
      <p ref={explanationRef} tabIndex={-1} className="mt-1 max-w-prose text-small text-muted outline-none">
        {canChange ? t('account.password.body') : explanation}
      </p>
      {canChange ? (
        <Button
          ref={toggleRef}
          variant="secondary"
          aria-expanded={expanded}
          aria-controls={PANEL_ID}
          disabled={change.pending}
          onClick={expanded ? cancel : openForm}
          className="mt-4 w-full sm:w-auto"
        >
          {t('account.password.change')}
        </Button>
      ) : null}
      {canChange ? (
        <div id={PANEL_ID} hidden={!expanded} className="mt-4">
          {expanded ? <PasswordForm change={change} onCancel={cancel} /> : null}
        </div>
      ) : null}
      <div role="status" aria-live="polite" aria-atomic="true" className="empty:contents">
        {change.success ? <div className="mt-4 rounded-xl border border-success bg-success-bg px-4 py-3 text-small text-success">{t('account.password.success')}</div> : null}
      </div>
    </section>
  );
}
