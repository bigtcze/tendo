import type { Ref, RefObject } from 'react';
import { Button } from '../../components/ui/button';
import { Notice } from '../../components/ui/notice';
import type { Translate } from '../../i18n';
import type { Item } from './itemsApi';
import { ItemDetailMoreActions } from './ItemDetailMoreActions';
import type { WorkflowState } from './useItemDetailActions';

type Props = {
  item: Item; busy: boolean; editLoading: boolean; moreActionsRef: RefObject<HTMLButtonElement | null>; t: Translate;
  onEdit: () => void; onWorkflow: (state: WorkflowState) => void; onArchive: () => void; onRestore: () => void;
  onDone: () => void;
  stale: boolean;
  onReload: () => void;
  completionNotice: string | null;
  undoAvailable: boolean;
  retryAvailable: boolean;
  completionNoticeRef: Ref<HTMLDivElement>;
  onUndo: () => void;
  onRetry: () => void;
};

function StaleItemNotice({ busy, onReload, t }: Pick<Props, 'busy' | 'onReload' | 't'>) {
  return <div className="space-y-2">
    <p role="alert" className="text-small text-muted">{t('itemDetail.refreshFailed')}</p>
    <Button type="button" variant="secondary" disabled={busy} onClick={onReload}>{t('itemDetail.reload')}</Button>
  </div>;
}

/**
 * A live item has one primary, Done, and one adjacent secondary, More actions, which holds every other valid change.
 * Done is the only filled control on the page for a live item.
 */
function LiveRow(props: Props) {
  const { item, busy, editLoading, moreActionsRef, t, onEdit, onWorkflow, onArchive, onDone, stale } = props;
  return <>
    <Button
      type="button" data-action="detail-done" className="flex-1 sm:flex-none"
      aria-label={t('items.done.label', { title: item.title })} disabled={busy || stale} onClick={onDone}
    >
      {t('items.done')}
    </Button>
    <ItemDetailMoreActions
      item={item} busy={busy} stale={stale} editLoading={editLoading} t={t} triggerRef={moreActionsRef}
      onEdit={onEdit} onWorkflow={onWorkflow} onArchive={onArchive}
    />
  </>;
}

/** A finished item's one action is to archive it; an archived item's one action is to restore it. */
function SinglePrimary({ item, busy, stale, t, onArchive, onRestore }: Pick<Props, 'item' | 'busy' | 'stale' | 't' | 'onArchive' | 'onRestore'>) {
  return item.archived
    ? <Button type="button" disabled={busy || stale} onClick={onRestore}>{t('subjects.restore')}</Button>
    : <Button type="button" disabled={busy || stale} onClick={onArchive}>{t('subjects.archive')}</Button>;
}

function CompletionNotice(props: Props) {
  const { item, busy, t, completionNotice, undoAvailable, retryAvailable, stale, onReload, completionNoticeRef, onUndo, onRetry } = props;
  // An archived item cannot be changed, so the outcome stays as text and no Undo or Retry is offered for it.
  return <div className="space-y-2">
    <Notice role="status" ref={completionNoticeRef} tabIndex={-1}>{completionNotice}</Notice>
    {undoAvailable && !item.archived ? <Button type="button" variant="secondary" disabled={busy} onClick={onUndo}>{t('items.undo')}</Button> : null}
    {retryAvailable && !item.archived ? <Button type="button" variant="secondary" data-action="detail-retry" disabled={busy || stale} onClick={onRetry}>{t('items.retry')}</Button> : null}
    {stale ? <StaleItemNotice busy={busy} onReload={onReload} t={t} /> : null}
  </div>;
}

/**
 * The action band under the facts: one primary and, for a live item, the adjacent More actions menu. The outcome of a
 * completion sits under the band.
 */
export function ItemDetailActions(props: Props) {
  const { item, busy, t, stale, editLoading } = props;
  const live = !item.done && !item.archived;
  const staleNotice = stale && !props.completionNotice
    ? <StaleItemNotice busy={busy} onReload={props.onReload} t={t} /> : null;
  return <div data-item-actions className="mt-6 border-t border-line pt-4">
    {staleNotice ? <div className="mb-3">{staleNotice}</div> : null}
    {editLoading ? <p role="status" className="mb-3 text-small text-muted">{t('itemDetail.edit.loading')}</p> : null}
    <div className="flex flex-wrap items-center gap-2">
      {live
        ? <LiveRow {...props} />
        : <SinglePrimary item={item} busy={busy} stale={stale} t={t} onArchive={props.onArchive} onRestore={props.onRestore} />}
    </div>
    {props.completionNotice ? <div className="mt-3"><CompletionNotice {...props} /></div> : null}
  </div>;
}
