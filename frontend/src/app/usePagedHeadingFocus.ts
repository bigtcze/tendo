import { useEffect, type RefObject } from 'react';

/**
 * After a pager click the list heading receives focus once the new page settles, unless the user already
 * moved focus somewhere else (for example to the pager itself, which is replaced by the new page).
 * `yieldsToOtherPager` drops the claim without focusing when another pager on the screen owns focus.
 */
export function usePagedHeadingFocus(pageFocusRef: RefObject<HTMLElement | null>, headingRef: RefObject<HTMLElement | null>, items: unknown, busy: boolean, yieldsToOtherPager = false) {
  useEffect(() => {
    if (!pageFocusRef.current || busy) return;
    if (yieldsToOtherPager) {
      pageFocusRef.current = null;
      return;
    }
    const active = document.activeElement;
    if (active === pageFocusRef.current || active === document.body || active === null) headingRef.current?.focus();
    pageFocusRef.current = null;
  }, [items, busy, yieldsToOtherPager, pageFocusRef, headingRef]);
}
