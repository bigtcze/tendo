import { AccountActions } from '../../app/AccountActions';
import { Heading } from '../../app/Heading';
import { Layout } from '../../app/Layout';
import { useHouseholdOnOpen } from '../../app/HouseholdData';
import { useState } from 'react';
import { useI18n } from '../../i18n';
import { AdminNotice } from './AdminStates';
import { AdminSectionSwitcher } from './AdminSectionSwitcher';
import { HouseholdAccounts } from './HouseholdAccounts';
import type { NoticeSpec } from './useRoleChange';

/**
 * The household's Admin center (`/admin`), until the Members page takes it over. The title, the section switcher and
 * this page's one live notice host live here; the accounts, their actions and the household settings are
 * `HouseholdAccounts`, shared with the Members page. Nothing here reads account data, so a member's refusal shows only
 * the calm only-administrators state.
 */
export function AdminScreen({ householdId, viewerId, login, onSignedOut, onSelfLeft, onDeleted }: {
  householdId: string;
  viewerId: string;
  login: string;
  onSignedOut: () => void;
  /** The viewer's own membership is gone: the shell adopts the fresh session and opens Home. */
  onSelfLeft: (household: string, alreadyGone: boolean) => void;
  /** This household was deleted by its administrator: the shell re-reads the session and opens Home. */
  onDeleted: (household: string) => void;
}) {
  const { t } = useI18n();
  const household = useHouseholdOnOpen();
  const [notice, setNotice] = useState<NoticeSpec | null>(null);
  return <Layout actions={<AccountActions login={login} onSignedOut={onSignedOut} />}>
    <section className="settle">
      <Heading className="text-h1 font-semibold text-ink">{t('admin.title')}</Heading>
      <AdminSectionSwitcher current="household" />
      <AdminNotice notice={notice} t={t} />
      <HouseholdAccounts
        householdId={householdId}
        viewerId={viewerId}
        household={household}
        onSignedOut={onSignedOut}
        onSelfLeft={onSelfLeft}
        onDeleted={onDeleted}
        onAccessLost={(carried) => {
          if (carried) setNotice(carried);
          household?.refresh();
        }}
        notify={setNotice}
      />
    </section>
  </Layout>;
}
