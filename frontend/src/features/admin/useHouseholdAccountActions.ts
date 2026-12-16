import { useHouseholdOnOpen } from '../../app/HouseholdData';
import type { FocusShare } from '../../app/useCursorList';
import { changeAccountRole, readAccount, readViewerMembership, removeAccount } from './adminApi';
import { readyHouseholdRecord } from './AdminStates';
import { useAccountList } from './useAccountList';
import { useAccountRemoval } from './useAccountRemoval';
import { usePasswordReset } from './usePasswordReset';
import { useRoleChange, type NoticeSpec } from './useRoleChange';

type HouseholdHandle = ReturnType<typeof useHouseholdOnOpen>;

export type HouseholdAccountActionsInput = {
  householdId: string;
  viewerId: string;
  household: HouseholdHandle;
  onSignedOut: () => void;
  onSelfLeft: (household: string, alreadyGone: boolean) => void;
  onAccessLost: (carried: NoticeSpec | null) => void;
  setNotice: (notice: NoticeSpec | null) => void;
  /** Shares the page focus with another pager on the same screen (see FocusShare). */
  focusShare?: FocusShare;
};

/**
 * Every administrator action on the household's accounts, through the shared state machines. The account list is the
 * authorization probe; any `forbidden` answer ends the list's data and reports through `onAccessLost`.
 */
export function useHouseholdAccountActions({ householdId, viewerId, household, onSignedOut, onSelfLeft, onAccessLost, setNotice, focusShare }: HouseholdAccountActionsInput) {
  const householdName = readyHouseholdRecord(household)?.name ?? null;
  // An authoritative refusal of administration is announced, so the focus the refused action held is not lost to the body.
  const accessLost = () => onAccessLost({ key: 'admin.notice.accessLost', tone: 'neutral' });
  const list = useAccountList(viewerId, householdId, onSignedOut, accessLost, focusShare);
  // A mutation refused as `forbidden` ends the list's data as well as the administration.
  const refused = () => { list.markForbidden(); accessLost(); };
  const change = useRoleChange({
    viewerId, onSignedOut, onNotice: setNotice, onReload: list.reload, onAccount: list.replaceItem,
    onHouseholdChanged: () => household?.refresh(),
    onForbidden: refused,
    // Demoting yourself ends your administration of this household: the caller speaks the notice on its own page.
    onSelfChanged: (account, nextRole) => {
      if (nextRole === 'member') { list.markForbidden(); onAccessLost({ key: 'admin.notice.selfDemoted', tone: 'success' }); return; }
      list.replaceItem(account);
      setNotice({ key: 'admin.notice.promoted', params: { login: account.login }, tone: 'success' });
    },
    read: (userId) => readAccount(householdId, userId),
    change: (userId, role, etag) => changeAccountRole(householdId, userId, role, etag),
  });
  const reset = usePasswordReset({
    householdId, onSignedOut, onNotice: setNotice, onReload: list.reload, onAccount: list.replaceItem, onForbidden: refused,
  });
  const removal = useAccountRemoval({
    viewerId, onSignedOut, onNotice: setNotice, onReload: list.reload, onForbidden: refused,
    onHouseholdChanged: () => household?.refresh(),
    onSelfLeft: (alreadyGone) => { if (householdName !== null) onSelfLeft(householdName, alreadyGone); },
    read: (target, self) => (self ? readViewerMembership(householdId) : readAccount(householdId, target.userId)),
    remove: (userId, etag) => removeAccount(householdId, userId, etag),
  });
  const busy = list.busy || change.busy || reset.busy || removal.busy;
  return { householdName, list, change, reset, removal, busy, refused };
}
