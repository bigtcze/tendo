// True while focus is still where an asynchronous action left it: on body (its control unmounted), on the
// control that started it, or inside the notice area. Late focus moves must not steal focus the user moved.
export function focusUnclaimed(origin: Element | null): boolean {
  const active = document.activeElement;
  return (
    !active ||
    active === document.body ||
    active === origin ||
    Boolean(active.closest('[data-items-notice]'))
  );
}
