import type { MouseEvent, ReactNode, RefObject } from 'react';
import type { Translate, PlainKey } from '../../i18n';
import { CursorPager } from '../../components/ui/cursor-pager';

/**
 * The shared frame of the household's people list, for the administrator and the member view alike: one region with
 * the Members heading (and the administrator's one list action on its line), a flat divided list of rows, the roles explanation and the pager. The rows, and what each one
 * carries, belong to the caller. With `emptyKey` set, no rows show that text in place of the list; without it the list
 * always renders, as the member view has always done.
 */
export function MemberListShell({ headingRef, stack, cursor, busy, onPrevious, onNext, hasRows, emptyKey, action, children, t }: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  stack: string[];
  cursor: string | null;
  busy: boolean;
  onPrevious: (event: MouseEvent<HTMLButtonElement>) => void;
  onNext: (event: MouseEvent<HTMLButtonElement>) => void;
  /** Whether there are rows to show; with none and `emptyKey` set, that text stands in for the list. */
  hasRows: boolean;
  emptyKey?: PlainKey;
  /** The control on the heading's line. `null` keeps the line's height for one that is not offered (yet). */
  action?: ReactNode;
  children: ReactNode;
  t: Translate;
}) {
  return <section role="region" aria-labelledby="members-list-heading" className="min-w-0">
    {/* A phone wraps the action under the title rather than squeezing both. */}
    <div className={action === undefined ? undefined : 'flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-2'}>
      <h2 id="members-list-heading" ref={headingRef} tabIndex={-1} className="text-h2 text-ink outline-none">{t('members.list.title')}</h2>
      {action}
    </div>
    {hasRows || !emptyKey
      ? <ul aria-labelledby="members-list-heading" className="mt-2 divide-y divide-line border-t border-line">{children}</ul>
      : <p className="mt-2 border-t border-line pt-3 text-body text-muted">{t(emptyKey)}</p>}
    <p className="mt-3 max-w-prose text-small text-muted">{t('members.roles.explained')}</p>
    {stack.length > 0 || cursor
      ? <CursorPager kind="member" stack={stack} cursor={cursor} busy={busy} onPrevious={onPrevious} onNext={onNext} t={t} />
      : null}
  </section>;
}
