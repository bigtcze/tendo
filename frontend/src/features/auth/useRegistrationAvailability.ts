import { useEffect, useState } from 'react';
import type { PlainKey } from '../../i18n';
import { fetchRegistrationEnabled, type RegistrationAvailability } from './sessionApi';

/**
 * This installation's availability; `undefined` until the read answers. Read once per sign-in screen. `unknown` (a failed
 * read) never blocks sign-in and is not the same as `disabled`.
 */
function useRegistrationAvailability(): RegistrationAvailability | undefined {
  const [availability, setAvailability] = useState<RegistrationAvailability>();
  useEffect(() => {
    let cancelled = false;
    void fetchRegistrationEnabled().then((value) => {
      if (!cancelled) setAvailability(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return availability;
}

/** Why the direct address shows sign-in instead of the form: only the server's "disabled" answer says closed. */
function directNoticeFor(availability: RegistrationAvailability | undefined): PlainKey | undefined {
  if (availability === 'disabled') return 'registration.closed.notice';
  if (availability === 'unknown') return 'registration.unknown.notice';
  return undefined;
}

/**
 * The sign-in screen's create-account mode. `direct` is the /register address, whose form is the screen once the read
 * says registration is open. `refuse` records the server's "registration disabled" answer to a submit: the form keeps
 * its message in place, but the entry on the sign-in screen is not offered again. No refs here.
 */
export function useCreateAccountMode(direct: boolean) {
  const availability = useRegistrationAvailability();
  const [open, setOpen] = useState(direct);
  const [returning, setReturning] = useState(false);
  const [refused, setRefused] = useState(false);
  return {
    /** The read has not answered yet, so a direct link shows nothing rather than a guess. */
    loading: availability === undefined,
    /** A closed or unknown installation never shows the form, whatever address was opened. */
    open: open && availability === 'enabled',
    /** Why the direct address shows sign-in instead of the form: only the server's "disabled" answer says closed. */
    directNotice: directNoticeFor(availability),
    enabled: availability === 'enabled' && !refused,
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
