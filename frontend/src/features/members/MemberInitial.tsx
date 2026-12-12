import { initialOf } from '../../app/AccountActions';

/** The decorative initial of a member, the same circle the top bar shows for the viewer. Screen readers hear the login. */
export function MemberInitial({ login }: { login: string }) {
  return <span aria-hidden="true" data-member-initial={initialOf(login)}
    className="grid size-8 shrink-0 place-items-center rounded-full bg-nav-selected text-sm font-semibold text-ink before:content-[attr(data-member-initial)]" />;
}
