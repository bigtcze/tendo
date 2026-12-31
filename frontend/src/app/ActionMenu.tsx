import { useCallback, useId, useRef, useState, type RefObject } from 'react';
import { BUSY_LOOK, Button } from '../components/ui/button';
import { Glyph } from '../components/ui/glyph';
import { NavLink } from './NavLink';
import { useDismiss } from './useDismiss';

export { BUSY_LOOK } from '../components/ui/button';

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';
// The icon-only trigger keeps a boundary: a borderless quiet control audits as an invisible 1.00:1 target (WCAG 1.4.11).
// The same border-field token the dialog close control uses reaches 3:1 against the surfaces both themes paint.
const COMPACT = 'size-11 shrink-0 border border-control-border px-0';
const ROW = `flex min-h-11 w-full items-center rounded-lg px-2.5 text-left text-small font-medium text-ink transition-colors hover:bg-sand ${FOCUS} aria-disabled:cursor-not-allowed aria-disabled:opacity-60`;
const PANEL = 'absolute top-[calc(100%+0.375rem)] z-30 w-[min(17rem,calc(100vw-2rem))] rounded-xl border border-line bg-raised p-1.5 shadow-[0_20px_50px_-32px_rgb(15_23_33/0.5)]';
// `start` hangs from the trigger's left edge; on phones it pins to the right edge instead, so it stays on screen when the
// trigger sits near the end of the row. `end` hangs from the right edge at every width, for a trigger at the row's end.
const ALIGN = { start: 'left-0 max-sm:left-auto max-sm:right-0', end: 'right-0' } as const;

export type ActionMenuAction = {
  key: string;
  label: string;
  /** Makes the row a link: a modified or middle click opens it in a new tab, a plain one is chosen like any row. */
  href?: string;
  /** Runs after the menu closes and focus has returned to the trigger, which it receives. */
  run: (trigger: HTMLElement) => void;
  /** Shown but not choosable: the row is `aria-disabled` and choosing it does nothing. */
  disabled?: boolean;
  /** Set apart from the rows above by a rule, for an action that is not like the others (such as Archive). */
  separated?: boolean;
  /** The id of visible text that explains why the row is unavailable, read as the row's description. */
  describedBy?: string;
};

export type ActionMenuProps = {
  /** Visible trigger text, which also names the panel. With `compact` it is the trigger's accessible name instead. */
  label: string;
  /** Icon-only 44 px trigger for a row; the ellipsis glyph is drawn and `label` names it. */
  compact?: boolean;
  /** Stands the compact trigger's dots up (⋮ rather than ⋯). */
  vertical?: boolean;
  align?: 'start' | 'end';
  /** Locks the trigger and every row with `aria-disabled`, so keyboard focus stays where the reader put it. */
  busy: boolean;
  /** Owned by the caller, so a dialog or screen can return focus to this trigger. */
  triggerRef: RefObject<HTMLButtonElement | null>;
  /** The list's row-focus key, so it can restore focus to this trigger after the row re-renders. */
  focusKey?: string;
  actions: ActionMenuAction[];
};

function Chevron({ open }: { open: boolean }) {
  return <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"
    className={`size-4 shrink-0 text-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}>
    <path d="m6 9 6 6 6-6" />
  </svg>;
}

function MoreGlyph({ vertical }: { vertical: boolean }) {
  return <Glyph className={vertical ? 'size-5 rotate-90' : 'size-5'}>
    <circle cx="5.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
    <circle cx="18.5" cy="12" r="1.6" fill="currentColor" stroke="none" />
  </Glyph>;
}

/** One row of the panel: a button, or a link for an action with an `href`. A separated row sits under a rule. */
function MenuRow({ action, busy, onChoose }: { action: ActionMenuAction; busy: boolean; onChoose: (action: ActionMenuAction) => void }) {
  const disabled = busy || action.disabled === true;
  const row = action.href
    ? <NavLink href={action.href} disabled={disabled} aria-describedby={action.describedBy}
      onNavigate={() => onChoose(action)} className={ROW}>
      {action.label}
    </NavLink>
    : <button type="button" aria-disabled={disabled} aria-describedby={action.describedBy}
      onClick={() => onChoose(action)} className={ROW}>
      {action.label}
    </button>;
  return action.separated ? <div className="mt-1 border-t border-line pt-1">{row}</div> : row;
}

/**
 * The one popover menu of the product: a trigger that opens a `role="group"` panel of plain rows. Choosing a row closes
 * the menu and returns focus to the trigger before the action runs, so focus never falls to the document while the
 * action is in flight. Escape, a press outside and tabbing out close it through `useDismiss`.
 */
export function ActionMenu({ label, compact = false, vertical = false, align = 'start', busy, triggerRef, focusKey, actions }: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, rootRef, triggerRef);

  function choose(action: ActionMenuAction) {
    if (busy || action.disabled) return;
    setOpen(false);
    // The trigger is always mounted while its own menu is open, so a missing one is a broken invariant: fail loudly
    // rather than run an action with nowhere to return focus.
    const trigger = triggerRef.current;
    if (!trigger) throw new Error('ActionMenu: the trigger is not mounted while its menu is open');
    trigger.focus();
    action.run(trigger);
  }

  return <div ref={rootRef} className="relative">
    <Button
      ref={triggerRef} variant={compact ? 'quiet' : 'secondary'} data-focus={focusKey}
      aria-label={compact ? label : undefined} aria-expanded={open} aria-controls={panelId} aria-disabled={busy}
      className={`${compact ? COMPACT : ''} ${BUSY_LOOK}`}
      onClick={() => { if (open) setOpen(false); else if (!busy) setOpen(true); }}
    >
      {compact ? <MoreGlyph vertical={vertical} /> : <>{label}<Chevron open={open} /></>}
    </Button>
    <div id={panelId} role="group" aria-label={label} hidden={!open} className={`${PANEL} ${ALIGN[align]}`}>
      {actions.map((action) => <MenuRow key={action.key} action={action} busy={busy} onChoose={choose} />)}
    </div>
  </div>;
}
