import type { ReactNode } from 'react';
import type { useHouseholdOnOpen } from '../../app/HouseholdData';
import { useTranslation } from 'react-i18next';
import { AdminAccountList } from './AdminAccountList';
import { AdminHouseholdSettings } from './AdminHouseholdSettings';
import { HouseholdAiApps } from './HouseholdAiApps';
import { AdminListSkeleton, AdminLoadError, formatResetExpiry, readyHouseholdRecord } from './AdminStates';
import { PasswordResetDialog } from './PasswordResetDialog';
import { RemoveAccountDialog } from './RemoveAccountDialog';
import { RoleChangeDialog } from './RoleChangeDialog';
import { useHouseholdAccountActions } from './useHouseholdAccountActions';
import type { NoticeSpec } from './useRoleChange';

type HouseholdHandle = ReturnType<typeof useHouseholdOnOpen>;
type Actions = ReturnType<typeof useHouseholdAccountActions>;

export type HouseholdAccountsProps = {
  householdId: string;
  viewerId: string;
  household: HouseholdHandle;
  onSignedOut: () => void;
  /** The viewer's own membership is gone: the shell adopts the fresh session and opens Home. */
  onSelfLeft: (household: string, alreadyGone: boolean) => void;
  /** This household was deleted by its administrator: the shell re-reads the session and opens Home. */
  onDeleted: (household: string) => void;
  /**
   * An authoritative refusal of administration. The caller speaks any carried notice (the viewer demoted themselves),
   * re-reads the household and stops showing administration.
   */
  onAccessLost: (carried: NoticeSpec | null) => void;
  /**
   * The page's one live notice host speaks every outcome, so this component renders none of its own. The caller owns
   * the host and passes its setter here.
   */
  notify: (notice: NoticeSpec | null) => void;
  /** Rendered between the accounts and the household's own sections (the invitations on the Members page). */
  invitations?: ReactNode;
};

/** The list's state: loading, error, the refusal, or the accounts with the settings after them. */
function AccountsBody({ props, actions }: {
  props: HouseholdAccountsProps;
  actions: Actions;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { list, change, reset, removal, householdName, refused, busy } = actions;
  const { household, viewerId, onDeleted, onSignedOut } = props;
  const householdRecord = readyHouseholdRecord(household);
  const ready = list.state === 'ready';
  // Every slot keeps a fixed position in this fragment. The invitations panel sits in the same slot while the accounts
  // load and after they arrive; moving it would remount the panel and drop any control or focus the user has on it.
  // Invitations keep their own loading and error states while the accounts load; only a refusal hides them.
  return <>
    {ready ? <AdminAccountList
      accounts={list.accounts}
      viewerId={viewerId}
      adminCount={householdRecord?.adminCount}
      busy={busy}
      headingRef={list.headingRef}
      stack={list.stack}
      nextCursor={list.nextCursor}
      onPrevious={list.previous}
      onNext={list.next}
      onChange={change.request}
      onReset={reset.request}
      onCancelReset={(account) => { void reset.cancelLink(account); }}
      onRemove={householdName === null ? undefined : removal.request}
      formatExpiry={(iso) => formatResetExpiry(iso, locale)}
      t={t}
    /> : null}
    {list.state === 'loading' ? <AdminListSkeleton label={t('admin.loading')} /> : null}
    {list.state === 'error' ? <AdminLoadError notice={t('admin.error.load')} onRetry={list.retry} t={t} /> : null}
    {list.state === 'notFound' ? <AdminLoadError notice={t('members.error.householdNotFound')} onRetry={list.retry} t={t} /> : null}
    {ready && list.pageFailure ? <AdminLoadError notice={t('admin.error.load')} onRetry={list.retryPage} t={t} /> : null}
    {list.state === 'forbidden' ? null : props.invitations}
    {/* Only after the account list has confirmed administrator access: a member's refusal shows no settings at all. */}
    {ready && householdRecord ? <HouseholdAiApps
      viewerId={viewerId}
      household={householdRecord}
      onSignedOut={onSignedOut}
      onNotice={props.notify}
      onForbidden={refused}
    /> : null}
    {ready && householdRecord ? <AdminHouseholdSettings
      household={householdRecord}
      onSignedOut={onSignedOut}
      onNotice={props.notify}
      onForbidden={refused}
      onRefresh={() => household?.refresh()}
      onDeleted={onDeleted}
    /> : null}
  </>;
}

/** The three dialogs the account list can open, each owned by one state machine. */
function AccountDialogs({ viewerId, actions }: { viewerId: string; actions: Actions }) {
  const { change, reset, removal, householdName } = actions;
  return <>
    <RoleChangeDialog
      pending={change.pending}
      viewerId={viewerId}
      busy={change.busy}
      triggerRef={change.triggerRef}
      onConfirm={() => { void change.confirm(); }}
      onCancel={change.cancel}
    />
    <PasswordResetDialog
      pending={reset.pending}
      issued={reset.issued}
      busy={reset.busy}
      triggerRef={reset.triggerRef}
      onConfirm={() => { void reset.confirm(); }}
      onCancel={reset.cancelRequest}
      onCloseLink={reset.closeLink}
    />
    {householdName === null ? null : <RemoveAccountDialog
      pending={removal.pending}
      viewerId={viewerId}
      householdName={householdName}
      busy={removal.busy}
      triggerRef={removal.triggerRef}
      onConfirm={() => { void removal.confirm(); }}
      onCancel={removal.cancel}
    />}
  </>;
}

/**
 * The household's accounts with every administrator action, then the optional invitations slot, then the household's
 * AI apps permissions and own settings once the list has confirmed administrator access. The account list is the authorization probe: the
 * server decides, and a refusal reports through `onAccessLost` after the caller re-reads the household. Neither the
 * page title nor the section switcher belongs here.
 */
export function HouseholdAccounts(props: HouseholdAccountsProps) {
  const actions = useHouseholdAccountActions({
    householdId: props.householdId,
    viewerId: props.viewerId,
    household: props.household,
    onSignedOut: props.onSignedOut,
    onSelfLeft: props.onSelfLeft,
    onAccessLost: props.onAccessLost,
    setNotice: props.notify,
  });

  return <>
    <AccountsBody props={props} actions={actions} />
    <AccountDialogs viewerId={props.viewerId} actions={actions} />
  </>;
}
