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
  // Read by Heading's layout effect at commit, never during render: the ref keeps the actions' moves and the render
  // state adds the history moves, so both are seen by the screen that the move shows. A screen's own link marks its
  // move through the same object (`current = true`) before it navigates, so the screen it opens takes focus too.
  // `movedByHistory` latches on the first Back or Forward, so a heading that stays mounted is refocused by that first
  // history move only; later Back and Forward moves do not refocus it (the effect's deps no longer change).
  const screenTransitions = useMemo(() => ({
    get current() { return transitioned.current || movedByHistory; },
    set current(value: boolean) { transitioned.current = value; },
  }), [movedByHistory]);
  return { route, transitioned, screenTransitions, allItemsVisit, setAllItemsVisit };
}
