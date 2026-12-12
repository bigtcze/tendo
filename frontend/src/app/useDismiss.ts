import { useEffect, type RefObject } from 'react';

/**
 * Closes a small popover on Escape, on a pointer press outside it, or when focus moves out of it. Escape returns
 * focus to the trigger so keyboard users are never dropped back at the top of the document; tabbing past the last
 * control closes the popover without stealing the focus the user is moving. A press on the popover's own text or
 * padding keeps it open — that press is inside it, even though it hands focus back to the document.
 */
export function useDismiss(open: boolean, close: () => void, root: RefObject<HTMLElement | null>, trigger: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    // Set by a pointer press inside the popover. Such a press moves focus off the popover's own control onto the
    // document body, which on its own looks exactly like focus leaving; one press explains one focusout.
    let pressedInside = false;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        if (event.key === 'Tab') pressedInside = false;
        return;
      }
      close();
      trigger.current?.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      pressedInside = Boolean(root.current?.contains(event.target as Node));
      if (!pressedInside) close();
    };
    // Checks run in this order and the first that decides wins: (1) a focusout caused by a press inside the popover
    // keeps it open, whatever focus lands on; (2) a focusout naming a destination inside the popover keeps it open,
    // and one naming a destination outside closes it; (3) a focusout with no destination whose target the page has
    // removed is ignored; (4) any other focusout closes it. Tab or Shift+Tab leaving the popover therefore closes it
    // and focus continues to wherever the user sent it.
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget as Node | null;
      // A press on the popover's own padding moves focus to the nearest focusable ancestor (the page's <main>, for a
      // panel with no focusable content). That press is inside the popover, so it keeps it open however focus lands.
      if (pressedInside) {
        pressedInside = false;
        return;
      }
      if (next) {
        if (!root.current?.contains(next)) close();
        return;
      }
      // A control the page itself removed from a popover (the last "more" row, once its page arrived) sends focus
      // nowhere. The page is about to hand focus to the reader's next place, so this is not the reader leaving.
      if (!(event.target as Node | null)?.isConnected) return;
      close();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, [open, close, root, trigger]);
}
