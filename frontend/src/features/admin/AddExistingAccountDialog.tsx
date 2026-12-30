import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import { Dialog, DialogActions } from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import type { Translate } from '../../i18n';
import type { DirectAddFailure, DirectAddState } from './useDirectAdd';

/** Every refusal the dialog stays open for is said under the username field. */
function failureText(failure: DirectAddFailure, t: Translate): string {
  if (failure.kind === 'accountNotFound') return t('members.add.notFound');
  if (failure.kind === 'alreadyAdmin') return t('members.add.alreadyAdmin', { login: failure.login });
  if (failure.kind === 'rateLimited') return t('members.add.rateLimited');
  return t(failure.kind === 'rejected' ? 'members.error.requestRefused' : 'members.add.failed');
}

/** Puts an existing account into this household as a member, by its exact username (ADR 0029). */
export function AddExistingAccountDialog({ add, householdName }: { add: DirectAddState; householdName: string | null }) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <Dialog
      open={add.open}
      onOpenChange={(open) => {
        if (!open) add.cancel();
      }}
      title={householdName === null ? t('install.add.title') : t('install.add.titleNamed', { household: householdName })}
      busy={add.busy}
      triggerRef={add.triggerRef}
      initialFocusRef={inputRef}
    >
      {/* Mounted only while open, so every opening starts with an empty field. */}
      {add.open ? <AddForm add={add} inputRef={inputRef} /> : null}
    </Dialog>
  );
}

function AddForm({ add, inputRef }: { add: DirectAddState; inputRef: RefObject<HTMLInputElement | null> }) {
  const { t } = useTranslation();
  const uid = useId();
  const [login, setLogin] = useState('');
  const error = add.failure ? failureText(add.failure, t) : null;
  const introId = `${uid}-intro`;
  const errorId = `${uid}-error`;
  // The submit button was disabled while the request ran, so the refusal puts the reader back on the field it is about.
  useEffect(() => {
    if (add.failure) inputRef.current?.focus();
  }, [add.failure, inputRef]);
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void add.submit(login.trim());
      }}
    >
      <p id={introId} className="max-w-prose text-small text-muted">
        {t('members.add.intro')}
      </p>
      <div className="space-y-2">
        <Label htmlFor={`${uid}-login`}>{t('install.add.query')}</Label>
        {/* A phone keyboard must not capitalise or correct a name that has to match exactly. */}
        <Input
          ref={inputRef}
          id={`${uid}-login`}
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={login}
          onChange={(event) => {
            setLogin(event.target.value);
            add.editLogin();
          }}
          readOnly={add.busy}
          aria-invalid={error !== null}
          aria-describedby={error ? `${introId} ${errorId}` : introId}
        />
        {error ? (
          <p id={errorId} role="alert" className="break-words text-small text-danger">
            {error}
          </p>
        ) : null}
      </div>
      <DialogActions>
        <Button type="submit" disabled={add.busy || login.trim().length === 0}>
          {add.busy ? t('install.add.adding') : t('install.add.submit')}
        </Button>
        <Button variant="quiet" disabled={add.busy} onClick={add.cancel}>
          {t('admin.action.cancel')}
        </Button>
      </DialogActions>
    </form>
  );
}
