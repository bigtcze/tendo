import { useEffect, useRef, useState, type FormEvent } from 'react';
import { clearConnectEntry } from '../mcp/connectEntry';
import { registerAccount, type RegistrationResult, type Session } from './sessionApi';
import { errorTarget, fieldIds, type FormError } from './onboardingModel';

function registrationError(result: Exclude<RegistrationResult, { kind: 'ok' }>): FormError {
  if (result.kind === 'invalidField') return { kind: 'field', field: result.field };
  if (result.kind === 'loginTaken') return { kind: 'loginTaken' };
  if (result.kind === 'disabled') return { kind: 'registrationClosed' };
  if (result.kind === 'rateLimited') return { kind: 'rateLimited' };
  return { kind: 'unavailable' };
}

/**
 * The create-account form from the sign-in screen. Empty fields and server answers map to the same messages as first-run
 * setup; a success hands over the new session, which stays pending until its household exists.
 */
export function useRegisterActions({ onSignedIn, onRefused }: { onSignedIn: (session: Session) => void; onRefused: () => void }) {
  const [loginName, setLoginName] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<FormError | null>(null);
  const submitting = useRef(false);
  const mountedRef = useRef(false);
  const onSignedInRef = useRef(onSignedIn);
  const onRefusedRef = useRef(onRefused);

  useEffect(() => {
    onSignedInRef.current = onSignedIn;
    onRefusedRef.current = onRefused;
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

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current) return;
    if (!loginName) {
      fail({ kind: 'empty', field: 'login' });
      return;
    }
    if (!password) {
      fail({ kind: 'empty', field: 'password' });
      return;
    }
    submitting.current = true;
    // Creating an account is not a consent sign-in, so any pending consent is abandoned rather than returned to.
    clearConnectEntry();
    setPending(true);
    setError(null);
    const result = await registerAccount(loginName, password);
    if (!mountedRef.current) return;
    if (result.kind === 'ok') {
      onSignedInRef.current(result.session);
      return;
    }
    // Registration was switched off while the form was open: the message stays here, and the sign-in entry is not offered.
    if (result.kind === 'disabled') onRefusedRef.current();
    fail(registrationError(result));
  }

  return { loginName, setLoginName, password, setPassword, pending, error, submit };
}
