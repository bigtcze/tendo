import { AccountActions } from '../../app/AccountActions';
import { useHouseholdData } from '../../app/HouseholdData';
import type { HomeNotice } from '../../app/useHomeNotice';
import { Layout } from '../../app/Layout';
import { ErrorScreen, LoadingScreen } from '../../app/StatusScreens';
import { useTranslation } from 'react-i18next';
import type { Session } from '../auth/sessionApi';
import { ItemsScreen } from '../items/ItemsScreen';
import { Button } from '../../components/ui/button';
import { Notice } from '../../components/ui/notice';
import { NoHouseholdScreen } from './NoHouseholdScreen';
import { translateKey } from '../../i18n';

/** One-time calm note about the result of a provider sign-in or leaving a household; dismissible so it never blocks. */
function HomeNoticeLine({ notice, onDismiss }: { notice: HomeNotice; onDismiss: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="mb-5 flex max-w-3xl flex-wrap items-start gap-2">
      <Notice className="min-w-0 flex-1">{'message' in notice ? translateKey(t, notice.message) : translateKey(t, notice.entry)}</Notice>
      <Button variant="quiet" size="small" onClick={onDismiss}>{t('notice.dismiss')}</Button>
    </div>
  );
}

export function HomeScreen({
  session,
  onSignedOut,
  onOpenPeople,
  onOpenItem,
  onOpenAllItems,
  addRequested,
  onAddRequestHandled,
  homeNotice,
  onDismissNotice,
  onContinuePending,
}: {
  session: Session;
  onSignedOut: () => void;
  onOpenPeople: () => void;
  onOpenItem: (itemId: string) => void;
  onOpenAllItems: (status: import('../items/itemsApi').ItemGroup) => void;
  /** Another screen's Add item: open the add form once Home is ready. */
  addRequested?: boolean;
  onAddRequestHandled?: () => void;
  homeNotice?: HomeNotice | null;
  onDismissNotice?: () => void;
  onContinuePending?: () => void;
}) {
  const { t } = useTranslation();
  const household = useHouseholdData();
  if (!household) throw new Error('HomeScreen must render inside the HouseholdData provider');

  return (
    <Layout actions={<AccountActions userId={session.userId} login={session.login} photoVersion={session.photoVersion} onSignedOut={onSignedOut} />}>
      {homeNotice && onDismissNotice ? <HomeNoticeLine notice={homeNotice} onDismiss={onDismissNotice} /> : null}
      {household.data.kind === 'loading' ? <LoadingScreen message={t('home.loading')} /> : null}
      {household.data.kind === 'error' ? <ErrorScreen onRetry={household.retry} /> : null}
      {household.data.kind === 'none' ? (
        <NoHouseholdScreen onSignedOut={onSignedOut} onDiscarded={onContinuePending ?? onSignedOut} />
      ) : null}
      {household.data.kind === 'ready' ? (
        <section className="settle">
          <ItemsScreen
            key={`${session.userId}:${household.data.household.id}`}
            userId={session.userId}
            householdId={household.data.household.id}
            onOpenPeople={onOpenPeople}
            onOpenItem={onOpenItem}
            onOpenAllItems={onOpenAllItems}
            addRequested={addRequested}
            onAddRequestHandled={onAddRequestHandled}
            onSignedOut={onSignedOut}
          />
        </section>
      ) : null}
    </Layout>
  );
}
