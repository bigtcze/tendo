import { useHouseholdOnOpen } from '../../app/HouseholdData';
import { useI18n } from '../../i18n';
import { LeaveHousehold } from '../members/LeaveHousehold';
import type { Session } from './sessionApi';

/**
 * The viewer's own membership, in the quiet settings stack on Account: the one place a plain member can leave a
 * household, since the Admin center stays closed to them. Nothing is offered without a household to name.
 * The Leave control itself is shared with the Members page (`LeaveHousehold`).
 */
export function AccountHouseholdSection({ session, onSignedOut, onSelfLeft }: {
  session: Session;
  onSignedOut: () => void;
  onSelfLeft: (household: string, alreadyGone: boolean) => void;
}) {
  const { t } = useI18n();
  // Opening over a known household re-reads it, so Leave follows the admin count as the server has it now.
  const household = useHouseholdOnOpen();
  if (household?.data.kind !== 'ready') return null;
  const { id, name, viewerRole, adminCount } = household.data.household;
  return <section aria-labelledby="account-household-heading" className="border-t border-line pt-6">
    <h2 id="account-household-heading" className="text-h2 text-ink">{t('account.household.title')}</h2>
    {/* The household name may be one unbroken 100-character token; it wraps rather than widening the page (#680). */}
    <p className="mt-1 max-w-prose text-small text-muted [overflow-wrap:anywhere]">{t('account.household.body', { household: name })}</p>
    <LeaveHousehold
      userId={session.userId}
      login={session.login}
      household={{ id, name }}
      role={viewerRole}
      adminCount={adminCount}
      refresh={household.refresh}
      onSignedOut={onSignedOut}
      onSelfLeft={onSelfLeft}
    />
  </section>;
}
