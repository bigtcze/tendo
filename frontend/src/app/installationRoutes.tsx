import type { NoticeSpec } from '../features/admin/useRoleChange';
import { InstallationHouseholdsScreen } from '../features/installation/InstallationHouseholdsScreen';
import { InstallationHouseholdScreen, type SelfChangeKind } from '../features/installation/InstallationHouseholdScreen';
import type { AdminHousehold } from '../features/installation/instanceAdminApi';
import { rereadInstanceAdminSession } from '../features/installation/installationSession';
import type { Props } from './SignedInApp';
import { renderAccountSections } from './installationSections';

export type InstallHandoff = { householdId: string; notice: NoticeSpec };
export type InstallHandoffState = {
  handoff: InstallHandoff | null;
  setHandoff: (next: InstallHandoff | null) => void;
  /** Stable for the screen's hand-off effect, which calls it once per noticed visit. */
  clearHandoff: () => void;
  /** The households list's own notice, after an action on a household's screen sent the reader back to the list. */
  listNotice: NoticeSpec | null;
  setListNotice: (next: NoticeSpec | null) => void;
  clearListNotice: () => void;
};

type Shared = { login: string; photoVersion?: string; onSignedOut: () => void; onForbidden: () => void; onOwnLoginChanged: () => void };

/**
 * The installation-wide side of the Admin center. It belongs to the account, not to a household, so it renders
 * without one; the household list is also what a household-less /admin really means on its first render, before the
 * canonical correction replaces the route with the list's own.
 */
export function renderInstallation(props: Props, install: InstallHandoffState) {
  const { route, session, navigation, sessionActions } = props;
  const shared: Shared = {
    login: session.login,
    photoVersion: session.photoVersion,
    onSignedOut: sessionActions.sessionEnded,
    // The viewer renamed their own account: the shell's login is the session's, so the session is read again for the
    // same account. A different account behind the tab reboots the app, exactly as a refused grant does.
    onOwnLoginChanged: () => {
      void rereadInstanceAdminSession({
        viewerId: session.userId,
        onSession: sessionActions.updateSession,
        onSignedOut: sessionActions.sessionEnded,
        onReboot: sessionActions.retry,
      });
    },
    // A refused installation read means the grant hint is stale; the re-read follows whatever the account really is.
    onForbidden: () => {
      void rereadInstanceAdminSession({
        viewerId: session.userId,
        onSession: sessionActions.updateSession,
        onSignedOut: sessionActions.sessionEnded,
        onReboot: sessionActions.retry,
      });
    },
  };
  /**
   * A household was just created, with the viewer themselves or someone else as its first administrator. The reader
   * lands on the new household, which carries the notice like any page the shell opens on their behalf.
   *
   * A first administrator who is the viewer may also have just been given their first household, so the session is
   * read again before moving: only a fresh session can say where Home opens now, and setting the notice in the same
   * step as the adopted session keeps it with the page even when that read remounts the subtree. Someone else's
   * membership moves nothing about the session, so that path goes straight to the new household.
   */
  const onCreated = (created: AdminHousehold, asSelf: boolean) => {
    const notice: NoticeSpec = { key: 'install.notice.created', params: { household: created.name }, tone: 'success' };
    if (!asSelf) {
      install.setHandoff({ householdId: created.id, notice });
      navigation.openAdminHousehold(created.id, created.name);
      return;
    }
    void rereadInstanceAdminSession({
      viewerId: session.userId,
      onSession: (next) => {
        install.setHandoff({ householdId: created.id, notice });
        sessionActions.updateSession(next);
        navigation.openAdminHousehold(created.id, created.name);
      },
      onSignedOut: sessionActions.sessionEnded,
      // A create can hand a household-less shell its first household, so a read that failed is not trusted.
      onError: sessionActions.retry,
      onReboot: sessionActions.retry,
    });
  };
  const householdList = () => <InstallationHouseholdsScreen
    {...shared}
    viewerId={session.userId}
    notice={install.listNotice}
    onNoticeDone={install.clearListNotice}
    onOpenHousehold={navigation.openAdminHousehold}
    onCreated={onCreated}
  />;
  if (route.kind === 'adminHouseholds') return householdList();
  const accountSection = renderAccountSections(route, shared, session.userId, navigation);
  if (accountSection) return accountSection;
  if (route.kind !== 'adminHousehold') return null;
  return renderInstallationHousehold(props, install, shared, route.householdId);
}

/**
 * One household of the installation. The viewer's own membership changing keeps this screen where it is — it never
 * opens the household or treats this as leaving it — but the server may have moved the default household, so the
 * session is read again for the same account.
 *
 * The notice only travels through here when that read really moved the default, because only then does the household
 * subtree remount and take the notice the screen was showing with it. It is set in the same callback as the adopted
 * session, so the remount and the notice happen together; and because the visit is still the current one at that
 * moment, a notice can never outlive the household page that reported it.
 */
function renderInstallationHousehold(props: Props, install: InstallHandoffState, shared: Shared, target: string) {
  const { session, navigation, sessionActions } = props;
  const name = navigation.adminTargetNameFor(target);
  const onSelfChange = (notice: NoticeSpec, kind: SelfChangeKind) => {
    void rereadInstanceAdminSession({
      viewerId: session.userId,
      onSession: (next) => {
        const moved = next.defaultHouseholdId !== session.defaultHouseholdId;
        if (moved) install.setHandoff({ householdId: target, notice });
        sessionActions.updateSession(next);
      },
      onSignedOut: sessionActions.sessionEnded,
      // An assignment never takes a household away from the viewer (ADR 0020), so a failed read changes nothing about
      // a membership they already had. It may, however, have given a household-less shell its first household, and a
      // shell that keeps trusting "no household" is worse than a re-boot from the server. A role change can move
      // nothing at all, so only a failure after an assignment or a removal re-boots.
      onError: kind === 'role' ? undefined : sessionActions.retry,
      onReboot: sessionActions.retry,
    });
  };
  const handoff = install.handoff?.householdId === target ? install.handoff.notice : null;
  // The household is gone: the households list takes its notice, and the session read settles the shell's own default,
  // which the server has already moved for every membership that pointed at this household.
  const onDeleted = (deletedName: string) => {
    install.setListNotice({ key: 'install.notice.householdDeleted', params: { household: deletedName }, tone: 'success' });
    void rereadInstanceAdminSession({
      viewerId: session.userId,
      onSession: sessionActions.updateSession,
      onSignedOut: sessionActions.sessionEnded,
      onError: sessionActions.retry,
      onReboot: sessionActions.retry,
    });
    navigation.openAdminHouseholds();
  };
  return <InstallationHouseholdScreen
    key={target}
    householdId={target}
    defaultHouseholdId={session.defaultHouseholdId ?? null}
    name={name}
    viewerId={session.userId}
    {...shared}
    handoffNotice={handoff}
    onSelfChange={onSelfChange}
    onHandoffDone={install.clearHandoff}
    onBack={navigation.openAdminHouseholds}
    onDeleted={onDeleted}
  />;
}
