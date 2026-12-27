import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { completeRegistrationHousehold, fetchSession, type Session } from './sessionApi';
import { detectTimezone, errorTarget, fieldIds, timezoneOptions, type FormError } from './onboardingModel';

/**
 * The household step of a self-registered account. Completion keeps the route the person opened, so an invitation link
 * they followed while pending is still there to accept afterwards.
 */
export function useRegistrationHouseholdForm({ onCompleted, onSessionEnded }: {
  onCompleted: (session: Session) => void;
  onSessionEnded: () => void;
}) {
  const [detected] = useState(detectTimezone);
  const zones = useMemo(() => timezoneOptions(detected), [detected]);
  const [householdName, setHouseholdName] = useState('');
  const [timezone, setTimezone] = useState(detected);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<FormError | null>(null);
  const submitting = useRef(false);
  const mountedRef = useRef(false);
  const callbacks = useRef({ onCompleted, onSessionEnded });

  useEffect(() => { callbacks.current = { onCompleted, onSessionEnded }; });
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  function fail(next: FormError) {
    submitting.current = false;
    setPending(false);
    setError(next);
    const field = errorTarget(next);
    if (field) document.getElementById(fieldIds[field])?.focus();
  }

  /** 409 onboarding_complete: the household already exists, so a fresh session decides where the app continues. */
  async function continueWithFreshSession() {
    const refreshed = await fetchSession();
    if (!mountedRef.current) return;
    if (refreshed.kind === 'signedIn' && !refreshed.session.onboardingRequired) {
      callbacks.current.onCompleted(refreshed.session);
      return;
    }
    if (refreshed.kind === 'signedOut') {
      callbacks.current.onSessionEnded();
      return;
    }
    fail({ kind: 'unavailable' });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current) return;
    if (!householdName.trim()) { fail({ kind: 'empty', field: 'householdName' }); return; }
    submitting.current = true;
    setPending(true);
    setError(null);
    const result = await completeRegistrationHousehold(householdName, timezone);
    if (!mountedRef.current) return;
    if (result.kind === 'ok') { callbacks.current.onCompleted(result.session); return; }
    if (result.kind === 'invalidField') { fail({ kind: 'field', field: result.field }); return; }
    if (result.kind === 'alreadyComplete') { await continueWithFreshSession(); return; }
    if (result.kind === 'unauthenticated') { callbacks.current.onSessionEnded(); return; }
    fail({ kind: 'unavailable' });
  }

  return {
    householdName, setHouseholdName, timezone, setTimezone, zones, pending, error, submit,
  };
}
