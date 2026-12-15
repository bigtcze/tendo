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
  const location = useLocation();
  const navigationType = useNavigationType();
  const route = routeForPath(location.pathname);
  const transitioned = useRef(false);
  const [allItemsVisit, setAllItemsVisit] = useState(0);
  // The router rebuilds the location object whenever its address, state or key changes, so a move is a new object. The
  // key alone would miss an entry without one (a browser fragment entry), whose address still differs.
  const [seenLocation, setSeenLocation] = useState(location);
  const [movedByHistory, setMovedByHistory] = useState(false);
  if (seenLocation !== location) {
    setSeenLocation(location);
    if (navigationType === 'POP') setMovedByHistory(true);
  }
  // The one focus-transition object every screen reads (through ScreenTransitionContext or a prop). `current` is true once
  // the user has moved: the ref (set by actions, and by a screen's own link through the setter) or a history move that
  // this render has seen. The identity changes once, at the first Back or Forward, so a heading mounted after that move
  // reads it; Heading decides focus once at its own mount, so a mounted heading is not refocused by the change.
  const screenTransitions = useMemo(() => ({
    get current() { return transitioned.current || movedByHistory; },
    set current(value: boolean) { transitioned.current = value; },
  }), [movedByHistory]);
  return { route, transitioned, screenTransitions, allItemsVisit, setAllItemsVisit };
}
