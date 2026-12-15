import { useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { routeForPath } from './routes';

/**
 * The current screen is the address: derived from the router location, so there is no route state to keep in step
 * with history. `transitioned` is true once the user has moved between screens (the new screen's heading then takes
 * focus) and stays false on the first load; the navigation hook sets it for every move, Back and Forward included.
 * `allItemsVisit` counts pushes to All items, so each fresh visit mounts a fresh list; Back and Forward do not count.
 */
export function useAppRoute() {
  const { pathname } = useLocation();
  const route = routeForPath(pathname);
  const transitioned = useRef(false);
  const [allItemsVisit, setAllItemsVisit] = useState(0);
  return { route, transitioned, allItemsVisit, setAllItemsVisit };
}
