import { useMemo, useRef, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router';
import { routeForPath } from './routes';

/**
 * The current screen is the address: derived from the router location, so there is no route state to keep in step
 * with history. `transitioned` is true once the user has moved between screens (the new screen's heading then takes
 * focus) and stays false on the first load. The navigation hooks set it for every move they make; a Back or Forward
 * move, which no hook makes, is folded in during render, so the new screen's heading already sees it at its first
 * commit. `allItemsVisit` counts pushes to All items, so each fresh visit mounts a fresh list; Back and Forward do not.
 */
export function useAppRoute() {
  const { pathname, key } = useLocation();
  const navigationType = useNavigationType();
  const route = routeForPath(pathname);
  const transitioned = useRef(false);
  const [allItemsVisit, setAllItemsVisit] = useState(0);
  const [seenKey, setSeenKey] = useState(key);
  const [movedByHistory, setMovedByHistory] = useState(false);
  if (seenKey !== key) {
    setSeenKey(key);
    if (navigationType === 'POP') setMovedByHistory(true);
  }
  // The identity changes once, at the first Back or Forward move, so a heading mounted after that move reads it. This is
  // harmless to a heading that stays mounted: Heading decides focus once, at its own mount, so the change does not
  // refocus it (base never did; its object was stable). Later history moves do not change the identity again.
  const screenTransitions = useMemo(() => ({
    get current() { return transitioned.current || movedByHistory; },
    set current(value: boolean) { transitioned.current = value; },
  }), [movedByHistory]);
  return { route, transitioned, screenTransitions, allItemsVisit, setAllItemsVisit };
}
