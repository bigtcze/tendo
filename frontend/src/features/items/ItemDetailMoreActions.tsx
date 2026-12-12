import { useCallback, useId, useRef, useState, type RefObject } from 'react';
import { useDismiss } from '../../app/useDismiss';
import { Button } from '../../components/ui/button';
import type { Translate } from '../../i18n';
import type { Item } from './itemsApi';
import type { WorkflowState } from './useItemDetailActions';

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';
const ROW = `flex min-h-11 w-full items-center rounded-lg px-2.5 text-left text-small font-medium text-ink transition-colors hover:bg-sand ${FOCUS} aria-disabled:cursor-not-allowed aria-disabled:opacity-60`;
// Phones anchor the panel to the trigger's right edge: the trigger sits at the end of the row, so a left anchor would
// push the panel past the screen edge. From sm it hangs from the left edge, as the row starts there.
const PANEL = 'absolute left-0 max-sm:left-auto max-sm:right-0 top-[calc(100%+0.375rem)] z-30 w-[min(17rem,calc(100vw-2rem))] rounded-xl border border-line bg-raised p-1.5 shadow-[0_20px_50px_-32px_rgb(20_18_14/0.5)]';

type Row = { key: 'edit' | 'start' | 'resume' | 'waiting' | 'pause' | 'archive'; label: string; run: () => void };

type Props = {
  item: Item; busy: boolean; stale: boolean; editLoading: boolean; t: Translate;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onEdit: () => void; onWorkflow: (state: WorkflowState) => void; onArchive: () => void;
};

function Chevron({ open }: { open: boolean }) {
  return <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"
    className={`size-4 shrink-0 text-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}>
    <path d="m6 9 6 6 6-6" />
  </svg>;
}

/**
 * Every other live action, in the order a reader is likely to want it. Edit is always here; the workflow rows are
 * only the ones that lead somewhere new, so the item's current state is never offered again. Archive sits last,
 * set apart from the status changes.
 */
function rowsFor(state: WorkflowState, t: Translate, { onEdit, onWorkflow, onArchive }: Pick<Props, 'onEdit' | 'onWorkflow' | 'onArchive'>): Row[] {
  const rows: Row[] = [{ key: 'edit', label: t('itemDetail.edit.button'), run: onEdit }];
  if (state === 'open' || state === 'waiting') {
    rows.push({ key: 'start', label: t(state === 'waiting' ? 'itemDetail.resumeWork' : 'itemDetail.start'), run: () => onWorkflow('in_progress') });
  }
  if (state === 'paused') rows.push({ key: 'resume', label: t('itemDetail.resume'), run: () => onWorkflow('open') });
  if (state === 'open' || state === 'in_progress') rows.push({ key: 'waiting', label: t('itemDetail.waitingAction'), run: () => onWorkflow('waiting') });
  if (state !== 'paused') rows.push({ key: 'pause', label: t('itemDetail.pause'), run: () => onWorkflow('paused') });
  rows.push({ key: 'archive', label: t('subjects.archive'), run: onArchive });
  return rows;
}

/**
 * The adjacent secondary action of a live item: a disclosure that opens a small menu of the other valid actions.
 * Choosing a row closes the menu and returns focus to the trigger before the action runs, so the focus never falls
 * to the document while the action is in flight. Busy or stale turns the trigger and rows `aria-disabled`, not
 * `disabled`, so keyboard focus stays where the reader put it.
 */
export function ItemDetailMoreActions({ item, busy, stale, editLoading, t, triggerRef, onEdit, onWorkflow, onArchive }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, rootRef, triggerRef);
  const blocked = busy || stale;
  const isDisabled = (row: Row) => blocked || (row.key === 'edit' && editLoading);
  const rows = rowsFor(item.workflowState, t, { onEdit, onWorkflow, onArchive });
  const archive = rows.find((row) => row.key === 'archive');
  const others = rows.filter((row) => row.key !== 'archive');

  function choose(row: Row) {
    if (isDisabled(row)) return;
    setOpen(false);
    triggerRef.current?.focus();
    row.run();
  }

  function renderRow(row: Row) {
    return <button key={row.key} type="button" aria-disabled={isDisabled(row)} onClick={() => choose(row)} className={ROW}>
      {row.label}
    </button>;
  }

  return <div ref={rootRef} className="relative">
    <Button
      ref={triggerRef} variant="secondary" aria-expanded={open} aria-controls={panelId} aria-disabled={blocked}
      className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60 aria-disabled:active:translate-y-0"
      onClick={() => { if (open) setOpen(false); else if (!blocked) setOpen(true); }}
    >
      {t('itemDetail.moreActions')}
      <Chevron open={open} />
    </Button>
    <div id={panelId} role="group" aria-label={t('itemDetail.moreActions')} hidden={!open} className={PANEL}>
      {others.map(renderRow)}
      {archive ? <div className="mt-1 border-t border-line pt-1">{renderRow(archive)}</div> : null}
    </div>
  </div>;
}
