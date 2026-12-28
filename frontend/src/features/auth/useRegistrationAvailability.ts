import { useEffect, useState } from 'react';
import { fetchRegistrationEnabled } from './sessionApi';

/**
 * Whether this installation offers account creation; `undefined` until the read answers. Read once per sign-in screen;
 * a failed read reads as closed, so the sign-in screen itself never depends on it.
 */
function useRegistrationAvailability(): boolean | undefined {
  const [enabled, setEnabled] = useState<boolean>();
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
 * The sign-in screen's create-account mode. `direct` is the /register address, whose form is the screen once the read
 * says registration is open. `refuse` records the server's "registration disabled" answer to a submit: the form keeps
 * its message in place, but the entry on the sign-in screen is not offered again. No refs here.
 */
export function useCreateAccountMode(direct: boolean) {
  const available = useRegistrationAvailability();
  const [open, setOpen] = useState(direct);
  const [returning, setReturning] = useState(false);
  const [refused, setRefused] = useState(false);
  return {
    /** The read has not answered yet, so a direct link shows nothing rather than a guess. */
    loading: available === undefined,
    /** A closed installation never shows the form, whatever address was opened. */
    open: open && available === true,
    closed: available === false,
    enabled: available === true && !refused,
    returning,
    openForm: () => {
      setReturning(false);
      setOpen(true);
    },
    close: () => {
      setReturning(true);
      setOpen(false);
    },
    refuse: () => setRefused(true),
  };
}
