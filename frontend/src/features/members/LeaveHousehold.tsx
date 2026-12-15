import { Button } from '../../components/ui/button';
import { useTranslation } from 'react-i18next';
import type { AccountRole } from '../admin/adminApi';
import { readViewerMembership, removeAccount } from '../admin/adminApi';
import { RemoveAccountDialog } from '../admin/RemoveAccountDialog';
import { isSoleAdmin } from '../admin/soleAdmin';
import { useAccountRemoval } from '../admin/useAccountRemoval';
import type { NoticeSpec } from '../admin/useRoleChange';

const LEAVE_EXPLANATION_ID = 'household-leave-why';

/**
 * The viewer's own membership: one Leave control with its confirmation, on the viewer's own row of the Members page.
 * Its outcome goes to the page's one status host through `notify`, never a region of its own. The only administrator
 * cannot leave: the control waits on a visible reason and sends nothing.
 */
export function LeaveHousehold({ userId, login, household, role, adminCount, refresh, onSignedOut, onSelfLeft, notify }: {
  userId: string;
  login: string;
  household: { id: string; name: string };
  role: AccountRole;
  /** The household's advisory admin count; unknown disables nothing. */
  adminCount: number | undefined;
  refresh: () => void;
  onSignedOut: () => void;
  onSelfLeft: (household: string, alreadyGone: boolean) => void;
  /** Speaks the outcome on the page's status host. */
  notify: (notice: NoticeSpec | null) => void;
}) {
  const { t } = useTranslation();
  const removal = useAccountRemoval({
    viewerId: userId,
    onSignedOut,
    onNotice: notify,
    onReload: refresh,
    onHouseholdChanged: refresh,
    onForbidden: () => {
      refresh();
      notify({ key: 'admin.error.action', tone: 'neutral' });
    },
    onSelfLeft: (alreadyGone) => onSelfLeft(household.name, alreadyGone),
    read: () => readViewerMembership(household.id),
    remove: (targetId, etag) => removeAccount(household.id, targetId, etag),
  });
  const soleAdmin = isSoleAdmin(role, adminCount);

  return <>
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
