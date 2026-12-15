import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { parseOidcFragment, type OidcErrorCode } from '../features/auth/oidcApi';
import { ACCOUNT_PATH, LOGIN_PATH } from './routes';

export function useOidcOutcome() {
  const { pathname, hash, state } = useLocation();
  const navigate = useNavigate();
  const [oidcOutcome, setOidcOutcome] = useState<OidcErrorCode | null>(() =>
    pathname === LOGIN_PATH ? parseOidcFragment(hash) : null,
  );

  useEffect(() => {
    // /account also scrubs the retired linking fragment so a legacy API client never leaves a stale hash.
    if ((pathname === LOGIN_PATH || pathname === ACCOUNT_PATH) && hash) {
      navigate(pathname, { replace: true, state });
    }
  }, [hash, navigate, pathname, state]);

  return [oidcOutcome, setOidcOutcome] as const;
}
