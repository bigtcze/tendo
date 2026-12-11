import type { Dispatch, SetStateAction } from 'react';
import { deleteHousehold, readHouseholdEtag, renameHousehold } from './adminApi';
import { HouseholdSettingsSection } from './HouseholdSettingsSection';
import { useHouseholdLifecycle } from './useHouseholdLifecycle';
import type { NoticeSpec } from './useRoleChange';

type Household = Parameters<typeof HouseholdSettingsSection>[0]['household'];

/**
 * The household's settings inside the household Admin center. It mounts only after the account list has confirmed
 * administrator access, so a member never reaches its controls. Routes are the household's own (`adminApi`).
 */
export function AdminHouseholdSettings({ household, onSignedOut, onNotice, onForbidden, onRefresh, onDeleted }: {
  household: Household;
  onSignedOut: () => void;
  onNotice: Dispatch<SetStateAction<NoticeSpec | null>>;
  onForbidden: () => void;
  /** Re-read the household shell-wide: the heading, the switcher and the rail follow the server's name and role. */
  onRefresh: () => void;
  /** The household is gone: the shell re-reads the session and opens Home. */
  onDeleted: (name: string) => void;
}) {
  const lifecycle = useHouseholdLifecycle({
    householdId: household.id,
    onSignedOut,
    onNotice,
    onReload: onRefresh,
    onForbidden,
    onRenamed: onRefresh,
    onDeleted: () => onDeleted(household.name),
    read: readHouseholdEtag,
    rename: renameHousehold,
    remove: deleteHousehold,
  });
  return <HouseholdSettingsSection household={household} lifecycle={lifecycle} headingId="admin-household-settings-heading" />;
}
