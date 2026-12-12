import { useState } from 'react';
import { Button } from '../../components/ui/button';
import { NoticeRegion } from '../../components/ui/notice';
import { useI18n } from '../../i18n';
import type { AccountRole } from '../admin/adminApi';
import { readViewerMembership, removeAccount } from '../admin/adminApi';
import { RemoveAccountDialog } from '../admin/RemoveAccountDialog';
import { isSoleAdmin } from '../admin/soleAdmin';
import { useAccountRemoval } from '../admin/useAccountRemoval';
import type { NoticeSpec } from '../admin/useRoleChange';

const LEAVE_EXPLANATION_ID = 'household-leave-why';

/**
 * The viewer's own membership: one Leave control with its confirmation. Shared by the Members page (member view)
 * and the Account page. The only administrator cannot leave: the control waits on a visible reason and sends nothing.
 */
export function LeaveHousehold({ userId, login, household, role, adminCount, refresh, onSignedOut, onSelfLeft }: {
  userId: string;
  login: string;
  household: { id: string; name: string };
  role: AccountRole;
  /** The household's advisory admin count; unknown disables nothing. */
  adminCount: number | undefined;
  refresh: () => void;
  onSignedOut: () => void;
  onSelfLeft: (household: string, alreadyGone: boolean) => void;
}) {
  const { t } = useI18n();
  const [notice, setNotice] = useState<NoticeSpec | null>(null);
  const removal = useAccountRemoval({
    viewerId: userId,
    onSignedOut,
    onNotice: setNotice,
    onReload: refresh,
    onHouseholdChanged: refresh,
    onForbidden: () => {
      refresh();
      setNotice({ key: 'admin.error.action', tone: 'neutral' });
    },
    onSelfLeft: (alreadyGone) => onSelfLeft(household.name, alreadyGone),
    read: () => readViewerMembership(household.id),
    remove: (targetId, etag) => removeAccount(household.id, targetId, etag),
  });
  const soleAdmin = isSoleAdmin(role, adminCount);

  return <>
    <NoticeRegion className="mt-4 empty:mt-0" message={notice ? t(notice.key, notice.params) : ''} />
    <Button
      variant="secondary"
      className="mt-4"
      disabled={removal.busy || soleAdmin}
      aria-describedby={soleAdmin ? LEAVE_EXPLANATION_ID : undefined}
      onClick={(event) => removal.request({ userId, login, role }, event.currentTarget)}
    >
      {t('account.household.leave')}
    </Button>
    {soleAdmin
      ? <p id={LEAVE_EXPLANATION_ID} className="mt-2 max-w-prose text-small text-muted">{t('admin.error.lastAdminSelf')}</p>
      : null}
    <RemoveAccountDialog
      pending={removal.pending}
      viewerId={userId}
      householdName={household.name}
      busy={removal.busy}
      triggerRef={removal.triggerRef}
      onConfirm={() => { void removal.confirm(); }}
      onCancel={removal.cancel}
    />
  </>;
}
