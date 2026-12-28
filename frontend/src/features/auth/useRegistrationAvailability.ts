import { useEffect, useState } from 'react';
import { fetchRegistrationEnabled } from './sessionApi';

/**
 * Whether this installation offers account creation. Read once per sign-in screen; a failed read reads as closed, so
 * the sign-in screen itself never depends on it.
 */
export function useRegistrationAvailability(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void fetchRegistrationEnabled().then((value) => {
      if (!cancelled) setEnabled(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return enabled;
}

/**
 * The sign-in screen's create-account mode: whether the form is open, whether the entry is offered, and whether the
 * entry should take focus back after the form closes. No refs here; the entry component owns its button.
 */
export function useCreateAccountMode() {
  const enabled = useRegistrationAvailability();
  const [open, setOpen] = useState(false);
  const [returning, setReturning] = useState(false);
  return {
    enabled,
    open,
    returning,
    openForm: () => {
      setReturning(false);
      setOpen(true);
    },
    close: () => {
      setReturning(true);
      setOpen(false);
    },
  };
}
