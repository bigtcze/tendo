import { useCallback } from 'react';
import { useCursorList } from '../../app/useCursorList';
import { listAccounts, type Account } from './adminApi';

/**
 * The account list is the screen's only authorization probe: a member's `403 admin_required` ends the admin view
 * (`onForbidden` hands over to the member view) and no account data is kept. Paging, a quiet reload and a paging retry that keeps the
 * current page all come from the shared cursor list. A missing household is the same authoritative not-found outcome the
 * Members discovery reads, so the caller shows the household-not-available state. `onForbidden` runs after an
 * authoritative refusal so the caller can correct the stale viewerRole hint.
 */
export function useAccountList(householdId: string, onSignedOut: () => void, onForbidden?: () => void) {
  const load = useCallback((cursor?: string) => listAccounts(householdId, cursor), [householdId]);
  const list = useCursorList<Account>({
    load, onSignedOut, onForbidden, notFound: 'authoritative', dropFocusOnPageFailure: true, keyOf: (account) => account.userId,
  });
  return { ...list, accounts: list.items };
}
