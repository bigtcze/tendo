import type { MouseEvent, ReactNode, RefObject } from 'react';
import type { Translate } from '../../i18n';
import type { Member } from './membersApi';
import { AccountAvatar } from './AccountAvatar';
import { MemberListShell } from './MemberListShell';

/**
 * The household's people as one flat divided list: a decorative avatar, the login (with "you") and its role as plain
 * muted text. The viewer's own row can carry one action (leaving the household). The roles explanation stays under
 * the list because it says what the roles mean. The member view always renders its list, even with no rows.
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
  return <MemberListShell headingRef={headingRef} stack={stack} cursor={cursor} busy={busy} onPrevious={onPrevious} onNext={onNext}
    hasRows={members.length > 0} t={t}>
    {members.map((member) => {
      const self = member.userId === userId;
      return <li key={member.userId} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 py-3">
        <AccountAvatar userId={member.userId} login={member.login} photoVersion={member.photoVersion} />
        <div className="min-w-0 flex-1">
          <p className="min-w-0 break-words text-row-title font-semibold text-ink">
            <span data-member-login>{member.login}</span>{self ? <span className="font-normal text-muted"> ({t('members.you')})</span> : null}
          </p>
          <p data-member-role className="mt-0.5 text-meta text-muted">{t(member.role === 'admin' ? 'members.role.admin' : 'members.role.member')}</p>
        </div>
        {self && ownAction ? <div className="w-full sm:w-auto">{ownAction}</div> : null}
      </li>;
    })}
  </MemberListShell>;
}
