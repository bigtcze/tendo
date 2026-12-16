import type { MouseEvent } from 'react';
import { BUSY_LOOK, Button } from './button';
import type { Translate } from '../../i18n';

type PagerKind = 'member' | 'invitation' | 'account' | 'household' | 'directory';

/** The list a pager belongs to; its own name heads the navigation landmark. */
const LABEL: Record<PagerKind, 'members.list.title' | 'members.invitations.title' | 'admin.list.title' | 'install.title' | 'install.add.resultsLabel'> = {
  member: 'members.list.title',
  invitation: 'members.invitations.title',
  account: 'admin.list.title',
  household: 'install.title',
  directory: 'install.add.resultsLabel',
};

/**
 * Previous/next pager shared by the member, invitation, account, household and directory lists; `kind` names it.
 * A busy pager is `aria-disabled`, never `disabled`: a disabled button drops keyboard focus to the document, so the
 * pager the reader just used would lose focus and the list heading could take it (the reasoning in AccountActions).
 * Its look is the shared BUSY_LOOK.
 */
export function CursorPager({ kind, stack, cursor, busy, onPrevious, onNext, t }: {
  kind: PagerKind;
  stack: string[];
  cursor: string | null;
  busy: boolean;
  onPrevious: (event: MouseEvent<HTMLButtonElement>) => void;
  onNext: (event: MouseEvent<HTMLButtonElement>) => void;
  t: Translate;
}) {
  const marker = { [`data-${kind}-page`]: true };
  const label = t(LABEL[kind]);
  // A busy pager ignores the click too: aria-disabled keeps it focusable, so the guard has to be here, not in `disabled`.
  const guard = <E,>(handler: (event: E) => void) => (event: E) => { if (!busy) handler(event); };
  return <nav aria-label={label} className="mt-3 flex flex-wrap items-center justify-between gap-2">
    {stack.length
      ? <Button {...marker} variant="quiet" aria-disabled={busy} className={BUSY_LOOK} onClick={guard(onPrevious)}>
        {stack.length > 1 ? t('members.page.previous') : t('members.page.first')}
      </Button>
      : <span />}
    {cursor ? <Button {...marker} variant="quiet" aria-disabled={busy} className={BUSY_LOOK} onClick={guard(onNext)}>{t('members.page.next')}</Button> : null}
    <p aria-live="polite" className="w-full text-center text-sm text-muted">{t('members.page.number', { n: String(stack.length + 1) })}</p>
  </nav>;
}
