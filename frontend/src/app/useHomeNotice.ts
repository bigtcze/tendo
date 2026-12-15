import { useCallback } from 'react';
import type { PlainKey } from '../i18n';
import type { NoticeMessage } from './notices';

type LeftNoticeSource = { householdLeftNotice: NoticeMessage | null; dismissHouseholdLeft: () => void };
type EntryNoticeSource = { notice: PlainKey | null; clearNotice: () => void };
/**
 * Home's one notice: a left-household message with its values, or a sign-in entry key with none. Two variants, not a union of
 * every key with the other, so the type checker can check each one.
 */
export type HomeNotice = { message: NoticeMessage } | { entry: PlainKey };

/**
 * One calm line above Home. Leaving a household wins over the sign-in entry notice because it is the fresher event,
 * and dismissing either clears whichever of the two is showing.
 */
export function useHomeNotice(left: LeftNoticeSource, entry: EntryNoticeSource): [HomeNotice | null, () => void] {
  const { householdLeftNotice, dismissHouseholdLeft } = left;
  const { notice: entryNotice, clearNotice } = entry;
  // Left-household notices win: they are the fresher event.
  const notice: HomeNotice | null = householdLeftNotice ? { message: householdLeftNotice } : entryNotice ? { entry: entryNotice } : null;
  const dismiss = useCallback(() => {
    dismissHouseholdLeft();
    clearNotice();
  }, [clearNotice, dismissHouseholdLeft]);
  return [notice, dismiss];
}
