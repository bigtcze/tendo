import type { MouseEvent, ReactNode, RefObject } from 'react';
import type { MessageKey, Translate } from '../../i18n';
import { CursorPager } from '../../components/ui/cursor-pager';

/**
 * The shared frame of the household's people list, for the administrator and the member view alike: one region with
 * the Members heading, a flat divided list of rows, the roles explanation and the pager. The rows, and what each one
 * carries, belong to the caller. With `emptyKey` set, no rows show that text in place of the list; without it the list
 * always renders, as the member view has always done.
 */
export function MemberListShell({ headingRef, stack, cursor, busy, onPrevious, onNext, hasRows, emptyKey, children, t }: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  stack: string[];
  cursor: string | null;
  busy: boolean;
  onPrevious: (event: MouseEvent<HTMLButtonElement>) => void;
  onNext: (event: MouseEvent<HTMLButtonElement>) => void;
  /** Whether there are rows to show; with none and `emptyKey` set, that text stands in for the list. */
  hasRows: boolean;
  emptyKey?: MessageKey;
  children: ReactNode;
  t: Translate;
}) {
  return <section role="region" aria-labelledby="members-list-heading" className="min-w-0">
    <h2 id="members-list-heading" ref={headingRef} tabIndex={-1} className="text-h2 text-ink outline-none">{t('members.list.title')}</h2>
    {hasRows || !emptyKey
      ? <ul aria-labelledby="members-list-heading" className="mt-2 divide-y divide-line border-t border-line">{children}</ul>
      : <p className="mt-2 border-t border-line pt-3 text-body text-muted">{t(emptyKey)}</p>}
    <p className="mt-3 max-w-prose text-small text-muted">{t('members.roles.explained')}</p>
    {stack.length > 0 || cursor
      ? <CursorPager kind="member" stack={stack} cursor={cursor} busy={busy} onPrevious={onPrevious} onNext={onNext} t={t} />
      : null}
  </section>;
}
