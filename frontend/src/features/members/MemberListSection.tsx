import type { MouseEvent, ReactNode, RefObject } from 'react';
import type { Translate } from '../../i18n';
import type { Member } from './membersApi';
import { CursorPager } from '../../components/ui/cursor-pager';
import { MemberInitial } from './MemberInitial';

/**
 * The household's people as one flat divided list: a decorative initial, the login (with "you") and its role as plain
 * muted text. The viewer's own row can carry one action (leaving the household). The roles explanation stays under
 * the list because it says what the roles mean.
 */
export function MemberListSection({ members, userId, headingRef, stack, cursor, busy, onPrevious, onNext, ownAction, t }: {
  members: Member[];
  userId: string;
  headingRef: RefObject<HTMLHeadingElement | null>;
  stack: string[];
  cursor: string | null;
  busy: boolean;
  onPrevious: (event: MouseEvent<HTMLButtonElement>) => void;
  onNext: (event: MouseEvent<HTMLButtonElement>) => void;
  /** Rendered on the viewer's own row only. */
  ownAction?: ReactNode;
  t: Translate;
}) {
  return <section role="region" aria-labelledby="members-list-heading" className="min-w-0">
    <h2 id="members-list-heading" ref={headingRef} tabIndex={-1} className="text-h2 text-ink outline-none">{t('members.list.title')}</h2>
    <ul aria-labelledby="members-list-heading" className="mt-2 divide-y divide-line border-t border-line">{members.map((member) => {
      const self = member.userId === userId;
      return <li key={member.userId} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 py-3">
        <MemberInitial login={member.login} />
        <div className="min-w-0 flex-1">
          <p className="min-w-0 break-words text-row-title font-semibold text-ink">
            <span data-member-login>{member.login}{self ? <span className="font-normal text-muted"> ({t('members.you')})</span> : null}</span>
          </p>
          <p data-member-role className="mt-0.5 text-meta text-muted">{t(member.role === 'admin' ? 'members.role.admin' : 'members.role.member')}</p>
        </div>
        {self && ownAction ? <div className="w-full sm:w-auto">{ownAction}</div> : null}
      </li>;
    })}</ul>
    <p className="mt-3 max-w-prose text-small text-muted">{t('members.roles.explained')}</p>
    {stack.length > 0 || cursor
      ? <CursorPager kind="member" stack={stack} cursor={cursor} busy={busy} onPrevious={onPrevious} onNext={onNext} t={t} />
      : null}
  </section>;
}
