import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { RESET_PASSWORD_PATH } from './routes';

function tokenOf(pathname: string, hash: string): string | null {
  if (pathname !== RESET_PASSWORD_PATH) return null;
  return hash.startsWith('#') ? hash.slice(1) || null : null;
}

/**
 * The reset token lives in the fragment so it never reaches the server, a proxy or another site's address.
 * It is read once at start, kept in memory only and immediately removed from the address bar; a reload
 * therefore shows the missing-link state instead of retrying a secret that has already been used. A fragment that
 * arrives on the page later (a pasted link) is taken the same way, on the entry it arrives at.
 */
export function usePasswordResetVisit(): string | null {
  const { pathname, hash } = useLocation();
  const navigate = useNavigate();
  const [token, setToken] = useState(() => tokenOf(pathname, hash));
  // A fragment on the page is taken during render, as the state the screen shows, whatever entry it arrived on; the
  // scrub follows in an effect. A repeated paste of the same token changes nothing here, and the effect still scrubs it.
  const incoming = tokenOf(pathname, hash);
  if (incoming !== null && incoming !== token) setToken(incoming);

  useEffect(() => {
    if (incoming) navigate(RESET_PASSWORD_PATH, { replace: true });
  }, [incoming, navigate]);

  return token;
}
