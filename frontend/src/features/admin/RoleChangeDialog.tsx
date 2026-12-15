import type { RefObject } from 'react';
import { Button } from '../../components/ui/button';
import { Dialog, DialogActions } from '../../components/ui/dialog';
import { Notice } from '../../components/ui/notice';
import { type MessageKey } from '../../i18n';
import { useTranslation } from 'react-i18next';
import type { PendingChange } from './useRoleChange';

/**
 * Asks before a role change and names the account and the consequence. Demoting yourself gets its own
 * warning, because it ends your access to the Admin center. Every outcome closes the dialog and is announced
 * by the screen's live region.
 */
export function RoleChangeDialog({ pending, viewerId, busy, triggerRef, onConfirm, onCancel, selfDemoteBody = 'admin.dialog.selfDemote.body' }: {
  pending: PendingChange | null;
  viewerId: string;
  busy: boolean;
  triggerRef: RefObject<HTMLElement | null>;
  onConfirm: () => void;
  onCancel: () => void;
  /** What demoting yourself costs on this screen; the installation Admin center keeps its own access. */
  selfDemoteBody?: MessageKey;
}) {
  const { t } = useTranslation();
  const promote = pending?.nextRole === 'admin';
  const self = pending?.account.userId === viewerId;
  const login = pending?.account.login ?? '';
  const title = pending
    ? t(promote ? 'admin.dialog.promote.title' : 'admin.dialog.demote.title', { login })
    : '';
  return <Dialog
    open={pending !== null}
    onOpenChange={(open) => { if (!open) onCancel(); }}
    title={title}
    busy={busy}
    triggerRef={triggerRef}
  >
    <div className="space-y-4">
      {self && !promote
        ? <Notice>{t(selfDemoteBody)}</Notice>
        : <p className="max-w-prose text-body text-ink">{t(promote ? 'admin.dialog.promote.body' : 'admin.dialog.demote.body', { login })}</p>}
      <DialogActions>
        <Button disabled={busy} onClick={onConfirm}>
          {busy ? t('admin.action.saving') : t(promote ? 'admin.action.promote' : 'admin.action.demote')}
        </Button>
        <Button variant="quiet" disabled={busy} onClick={onCancel}>{t('admin.action.cancel')}</Button>
      </DialogActions>
    </div>
  </Dialog>;
}
