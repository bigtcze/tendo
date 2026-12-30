import {
  readPersonalPermissions, savePersonalPermissions, type PermissionsUpdate, type PersonalPermissions,
} from '../installation/aiAppsApi';
import { useVersionedForm } from '../installation/useVersionedForm';

/**
 * Whether Account shows the section: AI apps can be used, or the person has an own value, which stays theirs to
 * change. A permission the installation or a household denies never hides it, because the person may allow it.
 */
export function isOwnAiAppsRelevant({ available, read, write }: PersonalPermissions): boolean {
  return available || read.personal !== 'inherit' || write.personal !== 'inherit';
}

/**
 * The signed-in person's own permissions, saved with the version they were read at, beside what applies in the
 * selected household, which only the server's answer ever changes.
 */
export function useOwnAiApps({ viewerId, householdId, onSignedOut }: {
  viewerId: string;
  householdId: string | null;
  onSignedOut: () => void;
}) {
  return useVersionedForm<PersonalPermissions, PermissionsUpdate>({
    scope: ['account', viewerId, 'ownAiApps', householdId],
    read: (signal) => readPersonalPermissions(householdId, signal),
    write: (draft, version) => savePersonalPermissions(householdId, draft, version),
    draftOf: ({ read, write }) => ({ read: read.personal, write: write.personal }),
    refusedLocally: () => false,
    messages: {
      saved: 'ownAiApps.notice.saved', stale: 'ownAiApps.notice.stale',
      rejected: 'aiApps.error.rejected', failed: 'aiApps.error.save', rateLimited: 'aiApps.error.rateLimited',
    },
    onSignedOut,
    // Nothing on this resource needs an administrator role; a 403 is a refusal like any other.
    onForbidden: () => {},
  });
}
