import type { RefObject } from 'react';
import { ActionMenu, type ActionMenuAction } from '../../app/ActionMenu';
import type { Translate } from '../../i18n';
import type { Item } from './itemsApi';
import type { WorkflowState } from './useItemDetailActions';

type Props = {
  item: Item; busy: boolean; stale: boolean; editLoading: boolean; t: Translate;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onEdit: () => void; onWorkflow: (state: WorkflowState) => void; onArchive: () => void;
};

/**
 * Every other live action, in the order a reader is likely to want it. Edit is always here; the workflow rows are
 * only the ones that lead somewhere new, so the item's current state is never offered again. Archive sits last,
 * set apart from the status changes.
 */
function actionsFor(state: WorkflowState, { t, editLoading, onEdit, onWorkflow, onArchive }: Pick<Props, 't' | 'editLoading' | 'onEdit' | 'onWorkflow' | 'onArchive'>): ActionMenuAction[] {
  const actions: ActionMenuAction[] = [{ key: 'edit', label: t('itemDetail.edit.button'), run: onEdit, disabled: editLoading }];
  if (state === 'open' || state === 'waiting') {
    actions.push({ key: 'start', label: t(state === 'waiting' ? 'itemDetail.resumeWork' : 'itemDetail.start'), run: () => onWorkflow('in_progress') });
  }
  if (state === 'paused') actions.push({ key: 'resume', label: t('itemDetail.resume'), run: () => onWorkflow('open') });
  if (state === 'open' || state === 'in_progress') actions.push({ key: 'waiting', label: t('itemDetail.waitingAction'), run: () => onWorkflow('waiting') });
  if (state !== 'paused') actions.push({ key: 'pause', label: t('itemDetail.pause'), run: () => onWorkflow('paused') });
  actions.push({ key: 'archive', label: t('subjects.archive'), run: onArchive, separated: true });
  return actions;
}

/**
 * The adjacent secondary action of a live item: the shared action menu with the item's other valid actions. Busy or
 * stale turns the trigger and rows `aria-disabled`, not `disabled`, so keyboard focus stays where the reader put it.
 */
export function ItemDetailMoreActions({ item, busy, stale, editLoading, t, triggerRef, onEdit, onWorkflow, onArchive }: Props) {
  const actions = actionsFor(item.workflowState, { t, editLoading, onEdit, onWorkflow, onArchive });
  return <ActionMenu label={t('itemDetail.moreActions')} busy={busy || stale} triggerRef={triggerRef} actions={actions} />;
}
