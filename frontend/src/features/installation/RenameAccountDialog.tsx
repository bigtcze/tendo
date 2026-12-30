import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import { Dialog, DialogActions } from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Notice } from '../../components/ui/notice';
import { type PlainKey } from '../../i18n';
import type { AccountRename, RenameFailure } from './useAccountRename';

/** The field answers a login the server refused; the reader fixes the field itself. */
const FIELD_ANSWERS: Partial<Record<RenameFailure['kind'], PlainKey>> = {
  invalid: 'install.accounts.rename.error.invalid',
  unavailable: 'install.accounts.rename.error.unavailable',
};

/** A refusal that changed nothing: a calm sentence under the field, in the dialog's quiet voice. */
const SENTENCES: Partial<Record<RenameFailure['kind'], PlainKey>> = {
  notRenameable: 'install.accounts.rename.error.notRenameable',
  rejected: 'install.accounts.rename.error.rejected',
  error: 'install.accounts.rename.error.failed',
};

/**
 * Renames an installation account's login. The account itself stays: its sign-ins, memberships and data are untouched,
 * and only the name it is shown and signs in by changes. The field starts with the current login, so the button is
 * enabled only for a different login, and the server decides whether that login is valid and free.
 */
export function RenameAccountDialog({ rename, onSubmit }: { rename: AccountRename; onSubmit: () => void }) {
  const { t } = useTranslation();
  const uid = useId();
  const fieldRef = useRef<HTMLInputElement>(null);
  const refusalRef = useRef<HTMLSpanElement>(null);
  const failure = rename.failure;
  const fieldKey = failure ? FIELD_ANSWERS[failure.kind] : undefined;
  const sentenceKey = failure ? SENTENCES[failure.kind] : undefined;
  const current = rename.target?.login ?? '';
  const changed = rename.target !== null && rename.login !== current && rename.login.length > 0;

  // A field answer goes to the field; any other refusal is a sentence the reader has to hear, and it takes the focus
  // because the control that was pressed is disabled while the request runs.
  useEffect(() => {
    if (!failure) return;
    if (fieldKey) fieldRef.current?.focus();
    else refusalRef.current?.focus();
  }, [failure, fieldKey]);

  return (
    <Dialog
      open={rename.target !== null}
      onOpenChange={(open) => {
        if (!open) rename.cancel();
      }}
      title={t('install.accounts.rename.title', { login: current })}
      busy={rename.busy}
      triggerRef={rename.triggerRef}
      returnFocusRef={rename.returnFocusRef}
      initialFocusRef={fieldRef}
    >
      <div className="space-y-4">
        <p className="max-w-prose text-body text-ink">{t('install.accounts.rename.lead')}</p>
        <ul className="max-w-prose list-disc space-y-1.5 pl-5 text-body text-muted">
          <li>{t('install.accounts.rename.keeps')}</li>
          <li>{t('install.accounts.rename.signIn')}</li>
        </ul>
        <div className="space-y-2">
          <Label htmlFor={`${uid}-login`} className="min-w-0 break-words">
            {t('install.accounts.rename.field')}
          </Label>
          <Input
            ref={fieldRef}
            id={`${uid}-login`}
            type="text"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={rename.login}
            onChange={(event) => rename.edit(event.target.value)}
            disabled={rename.busy}
            aria-invalid={fieldKey !== undefined}
            aria-describedby={fieldKey ? `${uid}-field-error` : undefined}
          />
          {fieldKey ? (
            <p id={`${uid}-field-error`} role="alert" className="text-small text-danger">
              {t(fieldKey)}
            </p>
          ) : null}
        </div>
      </div>
      {/* Kept mounted, so a refusal is announced by a host that was already there. */}
      <div role="status" aria-atomic="true" data-rename-refusal-host>
        {sentenceKey ? (
          <Notice tone={failure?.kind === 'error' ? 'error' : 'neutral'} role={null} className="mt-4 min-w-0 break-words">
            <span ref={refusalRef} tabIndex={-1} data-rename-refusal className="block min-w-0 break-words outline-none">
              {t(sentenceKey)}
            </span>
          </Notice>
        ) : null}
      </div>
      <DialogActions className="mt-4">
        <Button disabled={rename.busy || !changed} onClick={onSubmit}>
          {rename.busy ? t('install.accounts.rename.working') : t('install.accounts.rename.action')}
        </Button>
        <Button variant="quiet" disabled={rename.busy} onClick={rename.cancel}>
          {t('admin.action.cancel')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
