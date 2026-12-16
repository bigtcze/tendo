import { AccountActions } from '../../app/AccountActions';
import { useHouseholdOnOpen } from '../../app/HouseholdData';
import { Heading } from '../../app/Heading';
import { Layout } from '../../app/Layout';
import { LoadError } from '../../components/ui/load-error';
import { LoadingLine } from '../../components/ui/loading-line';
import { Notice } from '../../components/ui/notice';
import { type Translate, translateKey } from '../../i18n';
import { useTranslation } from 'react-i18next';
import { readyHouseholdRecord } from '../admin/AdminStates';
import { HouseholdAccounts } from '../admin/HouseholdAccounts';
import type { NoticeSpec } from '../admin/useRoleChange';
import { nonBreaking } from '../items/formatDate';
import { InvitationsError, InvitePanel } from './InvitePanel';
import { LeaveHousehold } from './LeaveHousehold';
import { MemberListSection } from './MemberListSection';
import { useInvitationList } from './useInvitationList';
import { useInviteActions } from './useInviteActions';
import { useMemberList } from './useMemberList';
import { useMembersCore } from './useMembersCore';
import { useMembersFocus } from './useMembersFocus';

type Core = ReturnType<typeof useMembersCore>;
type Inv = ReturnType<typeof useInvitationList>;

type MemberList = ReturnType<typeof useMemberList>;
type HouseholdRecord = NonNullable<ReturnType<typeof readyHouseholdRecord>>;

/**
 * The member view: the plain people list, with the viewer's own row carrying Leave. `leave` is set only once the role
 * is confirmed as a member, so an unsettled viewer never sees the control.
 */
function MemberView({ members, userId, login, leave, household, onSignedOut, onSelfLeft, notify, t }: {
  members: MemberList;
  userId: string;
  login: string;
  leave: HouseholdRecord | null;
  household: ReturnType<typeof useHouseholdOnOpen>;
  onSignedOut: () => void;
  onSelfLeft: (household: string, alreadyGone: boolean) => void;
  notify: (notice: NoticeSpec | null) => void;
  t: Translate;
}) {
  return <MemberListSection members={members.members} userId={userId} headingRef={members.memberHeadingRef} stack={members.memberStack}
    cursor={members.memberCursor} busy={members.memberBusy} onPrevious={members.previousMembers} onNext={members.nextMembers}
    ownAction={leave ? <LeaveHousehold
      userId={userId}
      login={login}
      household={{ id: leave.id, name: leave.name }}
      role={leave.viewerRole}
      adminCount={leave.adminCount}
      refresh={() => household?.refresh()}
      onSignedOut={onSignedOut}
      onSelfLeft={onSelfLeft}
      notify={notify}
    /> : null} t={t} />;
}

/** The unknown-role tail: the invitations' error with its retry, or the loading line while the role settles. */
function UnsettledRole({ core, inv, t }: { core: Core; inv: Inv; t: Translate }) {
  if (inv.invitationsError) return <InvitationsError notice={core.notice} onRetry={inv.refreshInvitations} className="min-w-0" t={t} />;
  return <LoadingLine>{t('members.loading')}</LoadingLine>;
}

/**
 * Household management. The viewer's role decides the view: an administrator gets the accounts with their actions, then
 * invitations, then the household's settings; a member gets the plain list and can leave. The accounts list is the
 * authorization probe for the administrator view, so no account data appears before the server confirms it.
 */
export function MembersScreen({ householdId, userId, login, onSignedOut, onSelfLeft, onDeleted }: {
  householdId: string;
  userId: string;
  login: string;
  onSignedOut: () => void;
  /** The viewer's own membership is gone: the shell adopts the fresh session and opens Home. */
  onSelfLeft: (household: string, alreadyGone: boolean) => void;
  /** This household was deleted by its administrator: the shell re-reads the session and opens Home. */
  onDeleted: (household: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const core = useMembersCore(onSignedOut, t, ['account', userId, 'household', householdId, 'members']);
  const inv = useInvitationList(householdId, core);
  const members = useMemberList(householdId, userId, onSignedOut, t, core, inv);
  const household = useHouseholdOnOpen();
  const householdRecord = readyHouseholdRecord(household);
  const { state, admin, notice, noticeTone, setNotice, setAttempt, noticeRef } = core;
  const listErrorNotice = notice ?? t('members.error.load');
  const listReady = state === 'ready' && (admin !== true || inv.invitationsLoaded);
  const actions = useInviteActions(householdId, onSignedOut, t, core, inv, listReady);
  useMembersFocus({
    members: members.members, memberBusy: members.memberBusy, memberPageFocusRef: members.memberPageFocusRef, memberHeadingRef: members.memberHeadingRef,
    invitations: inv.invitations, invitationBusy: inv.invitationBusy,
    invitationPageFocusRef: inv.invitationPageFocusRef, invitationHeadingRef: inv.invitationHeadingRef,
    notice: state === 'error' ? null : notice, noticeRef, t, link: actions.link, linkRef: actions.linkRef, pendingLinkFocusRef: actions.pendingLinkFocusRef,
    revokeId: actions.revokeId, restoreFocusIdRef: actions.restoreFocusIdRef, revokeButtonsRef: actions.revokeButtonsRef,
  });
  const formatDate = (date: string) => nonBreaking(new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(date)));
  // The admin actions speak in message keys; the page's one live host takes the translated text and tone.
  const notify = (spec: NoticeSpec | null) => {
    if (spec) setNotice(translateKey(t, spec), spec.tone);
    else setNotice(null);
  };
  // An authoritative refusal of administration: a demotion's notice carries onto this page, the household is read
  // again (its role hint may be stale), and the role is discovered again so the member view takes over.
  const onAccessLost = (carried: NoticeSpec | null) => {
    if (carried) notify(carried);
    household?.refresh();
    setAttempt((n) => n + 1);
  };

  return <Layout actions={<AccountActions login={login} onSignedOut={onSignedOut} />}><section className="settle">
    <Heading className="text-h1 font-semibold text-ink">{t('members.title')}</Heading>
    <div ref={noticeRef} tabIndex={-1} role="status" aria-atomic="true" className="mt-6 outline-none empty:mt-0">
      {notice && state !== 'error' ? <Notice tone={noticeTone === 'success' ? 'success' : 'neutral'} role={null}>{notice}</Notice> : null}
    </div>
    {state === 'loading' ? <LoadingLine className="mt-6">{t('members.loading')}</LoadingLine> : null}
    {state === 'error' ? <LoadError className="mt-8" message={listErrorNotice}
      retryLabel={t('app.error.retry')} onRetry={() => { setNotice(null); setAttempt((n) => n + 1); }} /> : null}
    {state === 'ready' ? <div className="mt-6 space-y-8 sm:mt-8 sm:space-y-10">
      {admin === true
        ? <HouseholdAccounts
          householdId={householdId}
          viewerId={userId}
          household={household}
          onSignedOut={onSignedOut}
          onSelfLeft={onSelfLeft}
          onDeleted={onDeleted}
          onAccessLost={onAccessLost}
          notify={notify}
          focusShare={{ otherOwns: inv.invitationOwnsFocus, onActivate: () => core.setLastPager('accounts') }}
          invitations={<InvitePanel inv={inv} actions={actions} listReady={listReady} notice={notice} formatDate={formatDate} t={t} />}
        />
        : null}
      {admin === true ? null : <MemberView
        members={members}
        userId={userId}
        login={login}
        leave={admin === false ? householdRecord : null}
        household={household}
        onSignedOut={onSignedOut}
        onSelfLeft={onSelfLeft}
        notify={notify}
        t={t}
      />}
      {admin === null ? <UnsettledRole core={core} inv={inv} t={t} /> : null}
    </div> : null}
  </section></Layout>;
}
