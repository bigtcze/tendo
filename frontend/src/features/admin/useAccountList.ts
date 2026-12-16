import { useCallback } from 'react';
import { useCursorList, type FocusShare } from '../../app/useCursorList';
import { listAccounts, type Account } from './adminApi';

/**
 * The account list is the screen's only authorization probe: a member's `403 admin_required` ends the admin view
 * (`onForbidden` hands over to the member view) and no account data is kept. Paging, a quiet reload and a paging retry that keeps the
 * current page all come from the shared cursor list. A missing household is the same authoritative not-found outcome the
 * Members discovery reads, so the caller shows the household-not-available state. `onForbidden` runs after an
 * authoritative refusal so the caller can correct the stale viewerRole hint. Pages are keyed by the viewer's account and
 * the household, so another account's or household's rows never answer this list.
 */
export function useAccountList(viewerId: string, householdId: string, onSignedOut: () => void, onForbidden?: () => void, focusShare?: FocusShare) {
  const load = useCallback((cursor: string | undefined, signal: AbortSignal) => listAccounts(householdId, cursor, signal), [householdId]);
  const list = useCursorList<Account>({
    queryKey: ['account', viewerId, 'household', householdId, 'accounts'],
    load, onSignedOut, onForbidden, notFound: 'authoritative', dropFocusOnPageFailure: true, keyOf: (account) => account.userId, focusShare,
  });
  return { ...list, accounts: list.items };
}
