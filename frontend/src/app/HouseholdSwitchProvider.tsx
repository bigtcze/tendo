import type { ReactNode } from 'react';
import type { Session } from '../features/auth/sessionApi';
import { HouseholdSwitchContext } from './HouseholdSwitchContext';
import { useHouseholdList } from './useHouseholdList';
import { useHouseholdSwitch } from './useHouseholdSwitch';

/**
 * Owns both of the top bar's household requests above every screen. Each screen paints its own shell, so a menu
 * that unmounted mid-request would otherwise drop a switch the server had already stored.
 *
 * SignedInApp keys this provider by the session, so a switch starts again with an empty list and a late list
 * response from the session that was left behind can never land in the one that replaced it.
 */
export function HouseholdSwitchProvider({ userId, householdId, onAdopt, onSignedOut, children }: {
  userId: string;
  householdId: string | null;
  onAdopt: (session: Session, householdName: string) => void;
  onSignedOut: () => void;
  children: ReactNode;
}) {
  const list = useHouseholdList({ onSignedOut, userId, householdId });
  const chooser = useHouseholdSwitch({
    onAdopted: (session, household) => onAdopt(session, household.name),
    onSignedOut,
    onGone: list.reload,
  });

  return <HouseholdSwitchContext value={{
    list,
    openList: list.open,
    busy: chooser.busy,
    failure: chooser.failure,
    choose: chooser.choose,
    dismiss: chooser.dismiss,
    sessionEnded: onSignedOut,
  }}>
    {children}
  </HouseholdSwitchContext>;
}
