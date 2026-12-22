import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { Session } from '../features/auth/sessionApi';
import { switchHousehold } from './householdsApi';
import type { Route } from './routes';

/** The parameter a reminder email puts on an item or Home address to name the household it belongs to. */
export const HOUSEHOLD_PARAM = 'household';

/**
 * `open`: the shell may render its household screens. `switching`: the named household is being adopted, so nothing
 * household-scoped may render or read yet. `failed`: the switch could not be reached; the retry repeats it.
 */
export type HouseholdGate = 'open' | 'switching' | 'failed';

type Options = {
  route: Route;
  session: Session;
  /** Adopts the session the server stored for the named household, without changing the address. */
  adopt: (session: Session) => void;
  onSignedOut: () => void;
};

/** Only Home and item addresses are household addresses; the parameter means nothing anywhere else. */
function appliesTo(route: Route): boolean {
  return route.kind === 'home' || route.kind === 'item' || route.kind === 'invalidItem';
}

/**
 * A reminder link may name a household the reader belongs to but is not using. Until the
 * named one is adopted the gate holds every household screen back. One switch is sent per visit, and the
 * parameter is replaced away so Back never returns to the parameterized address. A refusal keeps the current
 * household; the item screen then reports the item as gone, without revealing whether the household exists.
 */
export function useHouseholdAddress({ route, session, adopt, onSignedOut }: Options) {
  const navigate = useNavigate();
  const location = useLocation();
  // Server household ids are lower-case canonical UUIDs. A link typed or pasted in upper case names the same
  // household, so the parameter is lower-cased before it is compared with the current household.
  const raw = appliesTo(route) ? new URLSearchParams(location.search).get(HOUSEHOLD_PARAM) : null;
  const named = raw === null ? null : raw.toLowerCase();
  const current = session.defaultHouseholdId ?? null;
  const [attempt, setAttempt] = useState(0);
  const [failedFor, setFailedFor] = useState<string | null>(null);
  // A household the server refused is settled: the current household stays, so the gate opens on it at once.
  const [refusedFor, setRefusedFor] = useState<string | null>(null);
  // StrictMode runs effects twice on mount; the request for one attempt is recorded here so only one PATCH goes out.
  const requested = useRef<string | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const key = named === null ? null : `${attempt}:${named}`;
  const removeParam = useCallback(() => {
    const params = new URLSearchParams(location.search);
    params.delete(HOUSEHOLD_PARAM);
    const search = params.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : '', hash: location.hash }, { replace: true, state: location.state });
  }, [location.hash, location.pathname, location.search, location.state, navigate]);

  useEffect(() => {
    // The visit is over, so a later visit to the same address sends its own switch.
    if (named === null) { requested.current = null; return; }
    if (named === current) { removeParam(); return; }
    if (failedFor === named || refusedFor === named || requested.current === key) return;
    requested.current = key;
    void switchHousehold(named).then((outcome) => {
      if (!mounted.current) return;
      if (outcome.kind === 'ok') { adopt(outcome.session); return; }
      if (outcome.kind === 'unauthenticated') { onSignedOut(); return; }
      if (outcome.kind === 'gone') { setRefusedFor(named); removeParam(); return; }
      setFailedFor(named);
    });
  }, [adopt, current, failedFor, key, named, onSignedOut, refusedFor, removeParam]);

  const gate: HouseholdGate = named === null || named === current || named === refusedFor
    ? 'open'
    : failedFor === named ? 'failed' : 'switching';
  const retry = useCallback(() => {
    setFailedFor(null);
    setAttempt((n) => n + 1);
  }, []);
  return { gate, retry };
}
