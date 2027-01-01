import { useRef } from 'react';
import { AccountActions } from '../../app/AccountActions';
import { Heading } from '../../app/Heading';
import { useHouseholdData } from '../../app/HouseholdData';
import { Layout } from '../../app/Layout';
import { NavLink } from '../../app/NavLink';
import { ListSkeleton } from '../../components/ui/list-skeleton';
import { LoadError } from '../../components/ui/load-error';
import { Notice } from '../../components/ui/notice';
import { translateKey } from '../../i18n';
import { useTranslation } from 'react-i18next';
import { HouseholdAiApps } from '../admin/HouseholdAiApps';
import { HouseholdSettingsSection } from '../admin/HouseholdSettingsSection';
import { AdminSectionSwitcher } from '../admin/AdminSectionSwitcher';
import { RemoveAccountDialog } from '../admin/RemoveAccountDialog';
import { RoleChangeDialog } from '../admin/RoleChangeDialog';
import { useAccountRemoval } from '../admin/useAccountRemoval';
import { useRoleChange, type NoticeSpec } from '../admin/useRoleChange';
import { AddAccountDialog } from './AddAccountDialog';
import { readAdminHouseholdPermissions, saveAdminHouseholdPermissions } from './aiAppsApi';
import { formatHouseholdCreated } from './householdCreated';
import { InstallationHouseholdAccounts } from './InstallationHouseholdAccounts';
import {
  changeAdminHouseholdAccountRole, readAdminHouseholdAccount, removeAdminHouseholdAccount, type AdminHouseholdAccount,
} from './instanceAdminApi';
import { useHouseholdRecord, useInstallationHouseholdLifecycle, useLiveNotice } from './useInstallationHousehold';
import { InstallationGone, InstallationOnlyAdmins, BACK_LINK_LOOK } from './InstallationStates';
import { useAccountAssignment, type Assignment } from './useAccountAssignment';
import { useAdminHouseholdAccounts, type InstanceList } from './useInstanceAdminList';

/** Why the viewer's own membership in this household changed, which decides what the shell must assume about it. */
export type SelfChangeKind = 'role' | 'removal' | 'assignment';

/**
 * One household of the installation: who belongs to it, which role they hold and how they sign in, with the three
 * membership actions an installation administrator has here — add an existing account, change a role, or remove
 * someone from this household — followed by the household's AI apps permissions and settings. Every read and every
 * change uses the installation's own routes, the viewer's own row included, so this screen never reaches into the
 * household itself and never opens it.
 *
 * A change to the viewer's own membership keeps this screen where it is: demoting themselves, or even removing
 * themselves from this household, costs no access to the Admin center, so it is not treated as leaving. The shell
 * still reads the session, because the server may have moved the viewer's default household — adding the viewer
 * themselves included; only when it did does this screen come back through a remount, and then `handoffNotice` carries
 * the notice and the heading the focus.
 *
 * The screen reads its own household record on every mount (name and `deletable`). The heading shows the record's name
 * once it answers; until then, or when the read is refused or the household is gone, it shows `name` from the list
 * when one was passed in, else the generic title.
 */
export function InstallationHouseholdScreen({
  householdId, defaultHouseholdId, name, viewerId, login, handoffNotice, onSelfChange, onHandoffDone,
  onSignedOut, onForbidden, onBack, onDeleted, photoVersion,
}: {
  householdId: string;
  /** The household the shell is showing: the only one whose role the navigation rail follows. */
  defaultHouseholdId: string | null;
  name: string | null;
  viewerId: string;
  login: string; photoVersion?: string;
  /**
   * A notice handed back by the shell because an action elsewhere — a self change, or a household created here —
   * remounted or opened this screen; spoken once, then cleared.
   */
  handoffNotice: NoticeSpec | null;
  /** A self change was accepted: the shell reads the session again, so it follows the households really held. */
  onSelfChange: (notice: NoticeSpec, kind: SelfChangeKind) => void;
  onHandoffDone: () => void;
  onSignedOut: () => void;
  onForbidden: () => void;
  onBack: () => void;
  /** The household was deleted here: the shell returns to the households list, with its notice. */
  onDeleted: (name: string) => void;
}) {
  const { t } = useTranslation();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { notice, announce } = useLiveNotice(handoffNotice, headingRef, onHandoffDone);
  const list = useAdminHouseholdAccounts(viewerId, householdId, { onSignedOut, onForbidden });
  const record = useHouseholdRecord(viewerId, householdId, { onSignedOut, onForbidden });
  const { change, removal, busy } = useMembershipActions({
    householdId, defaultHouseholdId, viewerId, list, record, announce, onSelfChange, onSignedOut, onForbidden,
  });
  const shownName = record.record?.name ?? name;
  const lifecycle = useInstallationHouseholdLifecycle({
    householdId, defaultHouseholdId, list, record, announce, onSignedOut, onForbidden,
    onDeleted: () => onDeleted(shownName ?? ''),
  });
  const assignment = useAccountAssignment(householdId, {
    viewerId,
    onSignedOut,
    onNotice: announce,
    onReload: list.reload,
    onHouseholdChanged: record.reload,
    // The viewer added themselves: whether this became their household is the session's answer, not this screen's.
    onSelfAssigned: (next) => { announce(next); onSelfChange(next, 'assignment'); },
    onForbidden: () => { list.markForbidden(); onForbidden(); },
  });

  return <Layout actions={<AccountActions userId={viewerId} login={login} photoVersion={photoVersion} onSignedOut={onSignedOut} />}>
    <section className="settle">
      <Heading headingRef={headingRef} className="text-h1 font-semibold text-ink">
        <span className="break-words">{shownName ?? t('install.household.title')}</span>
      </Heading>
      <HouseholdCreated household={record.record} />
      {/* The one live host, right under the heading, exactly as the household Admin center keeps it. */}
      <div role="status" aria-atomic="true" className="mt-6 empty:mt-0">
        {notice ? <Notice tone={notice.tone === 'success' ? 'success' : 'neutral'} role={null}>{translateKey(t, notice)}</Notice> : null}
      </div>
      <AdminSectionSwitcher current="households" />
      <NavLink href="/admin/households" onNavigate={onBack} {...BACK_LINK_LOOK}>{t('install.household.back')}</NavLink>
      {list.state === 'loading' ? <ListSkeleton label={t('admin.loading')} /> : null}
      {list.state === 'error'
        ? <LoadError className="mt-8" message={t('install.error.accounts')} retryLabel={t('app.error.retry')} onRetry={list.retry} />
        : null}
      {list.state === 'notFound' ? <InstallationGone t={t} /> : null}
      {list.state === 'forbidden' ? <InstallationOnlyAdmins t={t} /> : null}
      {list.state === 'ready' ? <InstallationHouseholdAccounts
        accounts={list.items}
        viewerId={viewerId}
        adminCount={record.record?.adminCount}
        stack={list.stack}
        nextCursor={list.nextCursor}
        busy={busy}
        addBusy={change.busy || removal.busy}
        headingRef={list.headingRef}
        onPrevious={list.previous}
        onNext={list.next}
        onAdd={assignment.start}
        onChange={change.request}
        onRemove={removal.request}
        pageFailure={list.pageFailure !== null}
        onRetryPage={list.retryPage}
        t={t}
      /> : null}
    </section>
    <HouseholdSections viewerId={viewerId} list={list} household={record.record} lifecycle={lifecycle} onSignedOut={onSignedOut} onForbidden={onForbidden} />
    <ScreenDialogs viewerId={viewerId} householdName={shownName} change={change} removal={removal} assignment={assignment} />
  </Layout>;
}

/**
 * The creation day, under the heading on every width. The list hides this day below `sm`, so a phone reads it here,
 * from the same record and formatter as the list's date column.
 */
function HouseholdCreated({ household }: { household: { createdAt: string } | null }) {
  const { t, i18n } = useTranslation();
  if (!household) return null;
  return <p data-install-household-created className="mt-1 text-meta text-muted">
    {t('install.created', { date: formatHouseholdCreated(household.createdAt, i18n.language) })}
  </p>;
}

/** What follows the accounts once they and the record are read: the household's AI apps, then its own settings. */
function HouseholdSections({ viewerId, list, household, lifecycle, onSignedOut, onForbidden }: {
  viewerId: string;
  list: InstanceList<AdminHouseholdAccount>;
  household: ReturnType<typeof useHouseholdRecord>['record'];
  lifecycle: ReturnType<typeof useInstallationHouseholdLifecycle>;
  onSignedOut: () => void;
  onForbidden: () => void;
}) {
  if (list.state !== 'ready' || !household) return null;
  return <>
    <HouseholdAiApps
      viewerId={viewerId}
      household={household}
      read={readAdminHouseholdPermissions}
      save={saveAdminHouseholdPermissions}
      onSignedOut={onSignedOut}
      onForbidden={() => { list.markForbidden(); onForbidden(); }}
    />
    <HouseholdSettingsSection household={household} lifecycle={lifecycle} headingId="install-household-settings-heading" />
  </>;
}

/**
 * The two membership actions of this screen, wired to the installation's account routes. An accepted change to the
 * viewer's own membership is announced here: the row shows the server's answer, the notice speaks now, and the shell
 * reads the session again because the default household may have moved. A self role change in the household the shell
 * is showing is followed by a refresh of that household, so the navigation rail shows the role the viewer really
 * holds; that is the provider's read of the default household, never a read this screen makes of the one it shows.
 */
function useMembershipActions({ householdId, defaultHouseholdId, viewerId, list, record, announce, onSelfChange, onSignedOut, onForbidden }: {
  householdId: string;
  defaultHouseholdId: string | null;
  viewerId: string;
  list: InstanceList<AdminHouseholdAccount>;
  /** This household's record: re-read after a change so its advisory admin count follows the server. */
  record: ReturnType<typeof useHouseholdRecord>;
  announce: (notice: NoticeSpec) => void;
  onSelfChange: (notice: NoticeSpec, kind: 'role' | 'removal') => void;
  onSignedOut: () => void;
  onForbidden: () => void;
}) {
  const household = useHouseholdData();
  const selfChanged = (notice: NoticeSpec, kind: 'role' | 'removal') => {
    announce(notice);
    onSelfChange(notice, kind);
  };
  // An authoritative `instance_admin_required` says the grant hint is stale: drop the rows and let the shell re-read.
  const denied = () => { list.markForbidden(); onForbidden(); };
  const change = useRoleChange<AdminHouseholdAccount>({
    viewerId,
    onSignedOut,
    onNotice: announce,
    onReload: list.reload,
    onAccount: list.replaceItem,
    onHouseholdChanged: record.reload,
    onForbidden: denied,
    // Staying here is the point: the installation grant, not this household role, is what opened this screen.
    onSelfChanged: (account, nextRole) => {
      list.replaceItem(account);
      selfChanged({
        key: nextRole === 'admin' ? 'install.notice.selfPromoted' : 'install.notice.selfDemoted',
        tone: 'success',
      }, 'role');
      // Only the household the shell shows carries a role the rail reads, and only a role change leaves the viewer
      // in it: a removal moves the default household, which the shell's own session read already settles.
      if (defaultHouseholdId === householdId) household?.refresh();
    },
    read: (userId) => readAdminHouseholdAccount(householdId, userId),
    change: (userId, role, etag) => changeAdminHouseholdAccountRole(householdId, userId, role, etag),
  });
  const removal = useAccountRemoval({
    viewerId,
    onSignedOut,
    onNotice: announce,
    onReload: list.reload,
    onHouseholdChanged: record.reload,
    onForbidden: denied,
    // The viewer's own row leaves this household, not the Admin center: the list is read again and this screen stays.
    onSelfLeft: (alreadyGone) => {
      list.reload();
      record.reload();
      selfChanged({ key: 'install.notice.selfRemoved', tone: alreadyGone ? 'neutral' : 'success' }, 'removal');
    },
    read: (target) => readAdminHouseholdAccount(householdId, target.userId),
    remove: (userId, etag) => removeAdminHouseholdAccount(householdId, userId, etag),
  });
  return { change, removal, busy: list.busy || change.busy || removal.busy };
}

type ChangeState = Pick<ReturnType<typeof useRoleChange<AdminHouseholdAccount>>, 'pending' | 'busy' | 'triggerRef' | 'confirm' | 'cancel'>;
type RemovalState = Pick<ReturnType<typeof useAccountRemoval>, 'pending' | 'busy' | 'triggerRef' | 'confirm' | 'cancel'>;

/** The dialogs this screen can open; the hooks above own every outcome they can announce. */
function ScreenDialogs({ viewerId, householdName, change, removal, assignment }: {
  viewerId: string;
  householdName: string | null;
  change: ChangeState;
  removal: RemovalState;
  assignment: Assignment;
}) {
  return <>
    <AddAccountDialog assignment={assignment} householdName={householdName} />
    <RoleChangeDialog
      pending={change.pending}
      viewerId={viewerId}
      busy={change.busy}
      triggerRef={change.triggerRef}
      onConfirm={() => { void change.confirm(); }}
      onCancel={change.cancel}
      selfDemoteBody="install.dialog.selfDemote.body"
    />
    {/* The household may not be named on a direct load; the dialog says “this household” instead of hiding the action. */}
    <RemoveAccountDialog
      pending={removal.pending}
      viewerId={viewerId}
      householdName={householdName}
      busy={removal.busy}
      triggerRef={removal.triggerRef}
      onConfirm={() => { void removal.confirm(); }}
      onCancel={removal.cancel}
    />
  </>;
}
