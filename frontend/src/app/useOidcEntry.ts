import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { MessageKey } from '../i18n';
import { isOidcContinueFragment, oidcNoticeFromFragment } from './oidcEntry';

/** Entry state the OIDC callback leaves in the URL; it is consumed once and then removed from the address bar. */
export type OidcEntry = {
  /** The provider sign-in still needs a decision (existing account or a new one). */
  continueRequested: boolean;
  /** One-time calm notice for the signed-in Home screen. */
  notice: MessageKey | null;
};

export type OidcEntryActions = {
  clearContinue: () => void;
  requestContinue: () => void;
  clearNotice: () => void;
  showNotice: (notice: MessageKey | null) => void;
};

export function useOidcEntry(): OidcEntry & OidcEntryActions {
  const { pathname, hash, state } = useLocation();
  const navigate = useNavigate();
  const [initial] = useState(() => ({
    continueRequested: isOidcContinueFragment(pathname, hash),
    notice: oidcNoticeFromFragment(pathname, hash),
  }));
  const [continueRequested, setContinueRequested] = useState(initial.continueRequested);
  const [notice, setNotice] = useState<MessageKey | null>(initial.notice);

  // The notice fragment is consumed by the scrub that removes it from the address, so it is gated on that fragment
  // still being there: a later move (the navigate identity and `state` change with every move) is never bounced back.
  const pendingNotice = initial.notice !== null && oidcNoticeFromFragment(pathname, hash) !== null;
  useEffect(() => {
    if (pendingNotice) navigate('/', { replace: true, state });
  }, [navigate, pendingNotice, state]);

  const clearContinue = useCallback(() => setContinueRequested(false), []);
  const requestContinue = useCallback(() => {
    setContinueRequested(true);
    setNotice(null);
  }, []);
  const clearNotice = useCallback(() => setNotice(null), []);
  const showNotice = useCallback((next: MessageKey | null) => setNotice(next), []);

  return { continueRequested, notice, clearContinue, requestContinue, clearNotice, showNotice };
}
