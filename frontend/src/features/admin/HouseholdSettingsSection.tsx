import { useId, useRef, useState, type RefObject } from 'react';
import { Button } from '../../components/ui/button';
import { Dialog, DialogActions } from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { type Translate } from '../../i18n';
import { useTranslation } from 'react-i18next';
import type { HouseholdLifecycle, HouseholdSummary } from './useHouseholdLifecycle';

/**
 * The household's own settings: its name, a rename, and permanent deletion. Both Admin centers show it, so the
 * presentation lives here once; the screens supply the state from `useHouseholdLifecycle`. Deletion is always
 * offered, but where it cannot succeed (`deletable` false) the control is disabled with the reason attached.
 */
export function HouseholdSettingsSection({ household, lifecycle, headingId }: {
  household: HouseholdSummary;
  lifecycle: HouseholdLifecycle;
  headingId: string;
}) {
  const { t } = useTranslation();
  const explanationId = `${headingId}-delete-why`;
  const deleteBlocked = household.deletable === false;
  return <section aria-labelledby={headingId} className="mt-6 border-t border-line pt-6 sm:mt-8">
    <h2 id={headingId} className="text-h2 text-ink">{t('household.settings.title')}</h2>
    <p className="mt-3 text-body text-ink">
      <span className="text-muted">{t('household.settings.name')}: </span>
      <span className="min-w-0 break-words font-semibold" data-household-name>{household.name}</span>
    </p>
    <div className="mt-4 flex flex-wrap gap-2">
      <Button variant="secondary" disabled={lifecycle.busy} onClick={(event) => lifecycle.openRename(event.currentTarget)}>
        {t('household.settings.rename')}
      </Button>
      <Button
        variant="danger"
        disabled={lifecycle.busy || deleteBlocked}
        aria-describedby={deleteBlocked ? explanationId : undefined}
        onClick={(event) => lifecycle.openDelete(event.currentTarget)}
      >
        {t('household.settings.delete')}
      </Button>
    </div>
    {deleteBlocked ? <p id={explanationId} className="mt-2 max-w-prose text-small text-muted">
      {t('household.settings.deleteUnavailable')}
    </p> : null}
    <RenameDialog household={household} lifecycle={lifecycle} t={t} />
    <DeleteDialog household={household} lifecycle={lifecycle} t={t} />
  </section>;
}

function RenameDialog({ household, lifecycle, t }: { household: HouseholdSummary; lifecycle: HouseholdLifecycle; t: Translate }) {
  const inputRef = useRef<HTMLInputElement>(null);
  return <Dialog
    open={lifecycle.renameOpen}
    onOpenChange={(open) => { if (!open) lifecycle.closeRename(); }}
    title={t('household.rename.title')}
    busy={lifecycle.busy}
    triggerRef={lifecycle.triggerRef}
    initialFocusRef={inputRef}
  >
    {/* Mounted only while open, so every opening starts from the current name rather than a leftover draft. */}
    {lifecycle.renameOpen ? <RenameForm name={household.name} lifecycle={lifecycle} t={t} inputRef={inputRef} /> : null}
  </Dialog>;
}

function RenameForm({ name, lifecycle, t, inputRef }: {
  name: string;
  lifecycle: HouseholdLifecycle;
  t: Translate;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const uid = useId();
  const [draft, setDraft] = useState(name);
  const fieldError = lifecycle.renameError ? t(lifecycle.renameError) : null;
  const errorId = `${uid}-error`;
  const hintId = `${uid}-hint`;
  return <form
    className="space-y-4"
    onSubmit={(event) => { event.preventDefault(); void lifecycle.submitRename(draft.trim()); }}
  >
    <div className="space-y-2">
      <Label htmlFor={`${uid}-name`}>{t('household.rename.label')}</Label>
      <Input
        ref={inputRef}
        id={`${uid}-name`}
        type="text"
        autoComplete="off"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        disabled={lifecycle.busy}
        aria-invalid={fieldError !== null}
        aria-describedby={fieldError ? `${hintId} ${errorId}` : hintId}
      />
      <p id={hintId} className="text-small text-muted">{t('household.rename.hint')}</p>
      {fieldError ? <p id={errorId} role="alert" className="text-small text-danger">{fieldError}</p> : null}
    </div>
    <DialogActions>
      <Button type="submit" disabled={lifecycle.busy || draft.trim().length === 0}>
        {lifecycle.busy ? t('household.rename.working') : t('household.rename.submit')}
      </Button>
      <Button variant="quiet" disabled={lifecycle.busy} onClick={lifecycle.closeRename}>{t('admin.action.cancel')}</Button>
    </DialogActions>
  </form>;
}

/** Confirm first, in the shared DialogActions band; the household's name is in the title and the consequences follow. */
function DeleteDialog({ household, lifecycle, t }: { household: HouseholdSummary; lifecycle: HouseholdLifecycle; t: Translate }) {
  return <Dialog
    open={lifecycle.deleteOpen}
    onOpenChange={(open) => { if (!open) lifecycle.closeDelete(); }}
    title={t('household.delete.title', { household: household.name })}
    busy={lifecycle.busy}
    triggerRef={lifecycle.triggerRef}
  >
    <div className="space-y-4">
      <p className="max-w-prose text-body text-ink">{t('household.delete.lead')}</p>
      <p className="max-w-prose text-body text-muted">{t('household.delete.accounts')}</p>
      <DialogActions>
        <Button variant="danger" disabled={lifecycle.busy} onClick={() => { void lifecycle.confirmDelete(); }}>
          {lifecycle.busy ? t('household.delete.working') : t('household.delete.confirm')}
        </Button>
        <Button variant="quiet" disabled={lifecycle.busy} onClick={lifecycle.closeDelete}>{t('admin.action.cancel')}</Button>
      </DialogActions>
    </div>
  </Dialog>;
}
