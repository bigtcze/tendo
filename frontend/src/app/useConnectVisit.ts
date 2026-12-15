import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { CONNECT_PATH } from './routes';
import {
  clearConnectEntry, parseConnectFragment, readConnectEntry, saveConnectHandle,
  type ConnectOutcome,
} from '../features/mcp/connectEntry';

export type { ConnectOutcome };

export type ConnectVisit = { visit: number; outcome: ConnectOutcome };

/** The meaning of the fragment on the consent page; no side effects, so it is safe during render. */
function fragmentOutcome(pathname: string, hash: string): ConnectOutcome | null {
  if (pathname !== CONNECT_PATH || !hash) return null;
  const fragment = parseConnectFragment(hash);
  if (fragment?.kind === 'request') return { kind: 'request', handle: fragment.handle };
  if (fragment?.kind === 'error') return { kind: 'error', code: fragment.code };
  return { kind: 'invalid' };
}

/** Without a fragment, a fresh stored handle survives a reload or the provider round trip. */
function storedOutcome(): ConnectOutcome {
  const entry = readConnectEntry();
  return entry ? { kind: 'request', handle: entry.handle } : { kind: 'none' };
}

/**
 * Stores the outcome and removes the fragment from the address bar, like the password-reset link. A valid request
 * is kept in the short-lived store; anything else clears it so a stale handle cannot be retried.
 */
function consumeFragment(outcome: ConnectOutcome): void {
  if (outcome.kind === 'request') saveConnectHandle(outcome.handle);
  else clearConnectEntry();
}

export function useConnectVisit(): ConnectVisit {
  const { pathname, hash } = useLocation();
  const navigate = useNavigate();
  const [visit, setVisit] = useState<ConnectVisit>(() => ({ visit: 0, outcome: fragmentOutcome(pathname, hash) ?? storedOutcome() }));
  // Keyed on the fragment text, not the parsed object, so a re-render never counts as a new visit.
  const fragment = pathname === CONNECT_PATH ? hash : '';
  const seenFragment = useRef(fragment);

  // The fragment the screen opened with is consumed once without a new visit; a fragment that arrives later is a new
  // visit, consumed and scrubbed here, and the consent screen remounts for it.
  useEffect(() => {
    const incoming = fragmentOutcome(CONNECT_PATH, fragment);
    const arrived = fragment !== seenFragment.current;
    seenFragment.current = fragment;
    if (!incoming) return;
    consumeFragment(incoming);
    navigate(CONNECT_PATH, { replace: true });
    if (arrived) setVisit((current) => ({ visit: current.visit + 1, outcome: incoming }));
  }, [fragment, navigate]);

  return visit;
}
