import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { completeRegistrationHousehold, fetchSession, type HouseholdResult, type Session } from './sessionApi';
import { detectTimezone, errorTarget, fieldIds, timezoneOptions, type FormError } from './onboardingModel';

type Callbacks = {
  onCompleted: (session: Session) => void;
  onSessionEnded: () => void;
};

/**
 * 409 onboarding_complete: the household already exists, so a fresh session decides where the app continues. Returns
 * the error to show when the session still does not allow the app.
 */
async function continueWithFreshSession(callbacks: Callbacks): Promise<FormError | null> {
  const refreshed = await fetchSession();
  if (refreshed.kind === 'signedIn' && !refreshed.session.onboardingRequired) {
    callbacks.onCompleted(refreshed.session);
    return null;
  }
  if (refreshed.kind === 'signedOut') {
    callbacks.onSessionEnded();
    return null;
  }
  return { kind: 'unavailable' };
}

/**
 * The household step of a self-registered account. Completion keeps the route the person opened, so an invitation link
 * they followed while pending is still there to accept afterwards.
 */
export function useRegistrationHouseholdForm({ onCompleted, onSessionEnded }: Callbacks) {
  const [detected] = useState(detectTimezone);
  const zones = useMemo(() => timezoneOptions(detected), [detected]);
  const [householdName, setHouseholdName] = useState('');
  const [timezone, setTimezone] = useState(detected);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<FormError | null>(null);
  const submitting = useRef(false);
  const mountedRef = useRef(false);
  const callbacks = useRef<Callbacks>({ onCompleted, onSessionEnded });

  useEffect(() => {
    callbacks.current = { onCompleted, onSessionEnded };
  });
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  function fail(next: FormError) {
    submitting.current = false;
    setPending(false);
    setError(next);
    const field = errorTarget(next);
    if (field) document.getElementById(fieldIds[field])?.focus();
  }

  /** Maps the household answer to the next step: the app, a field to fix, or an error to show. */
  async function settle(result: HouseholdResult): Promise<FormError | null> {
    if (result.kind === 'ok') {
      callbacks.current.onCompleted(result.session);
      return null;
    }
    if (result.kind === 'invalidField') return { kind: 'field', field: result.field };
    if (result.kind === 'alreadyComplete') return continueWithFreshSession(callbacks.current);
    if (result.kind === 'unauthenticated') {
      callbacks.current.onSessionEnded();
      return null;
    }
    return { kind: 'unavailable' };
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current) return;
    if (!householdName.trim()) {
      fail({ kind: 'empty', field: 'householdName' });
      return;
    }
    submitting.current = true;
    setPending(true);
    setError(null);
    const result = await completeRegistrationHousehold(householdName, timezone);
    if (!mountedRef.current) return;
    const next = await settle(result);
    if (!mountedRef.current) return;
    if (next) fail(next);
  }

  return {
    householdName,
    setHouseholdName,
    timezone,
    setTimezone,
    zones,
    pending,
    error,
    submit,
  };
}
