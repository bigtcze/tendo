import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';

/**
 * The server-state cache for one signed-in account and default household. It is created by SignedInApp and
 * dropped when the account or household changes or the session ends, so no cached response outlives the scope it
 * was read for. Nothing is persisted.
 *
 * Defaults keep today's request behaviour; each screen still shows its own explicit error and "Try again" instead
 * of a silent replay:
 * - `retry: false` for queries and mutations. A failed read is reported, not replayed; a mutation is never retried
 *   automatically, because the server may already have applied it (idempotency keys and ETags stay the guard).
 * - `staleTime: 0` and `refetchOnWindowFocus` / `refetchOnReconnect: false`. A read happens when a screen or panel
 *   asks for it, as it always has, not whenever the tab regains focus or the network returns.
 * - `gcTime: 0` for queries. Data is dropped when its last observer unmounts, so a remount is a cold read as it
 *   always was, and data read under a permission that has since been lost is not kept around for the next screen.
 */
function createSignedInQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: 0,
        gcTime: 0,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
      },
      mutations: {
        retry: false,
      },
    },
  });
}

/**
 * Thrown by a query function when the server refuses the session (401). The query keeps its last good data, and the
 * owning hook reacts once by ending the session, so the data is never blanked before the sign-out.
 */
export class SignedOutError extends Error {}

/**
 * Provides a client owned by one signed-in scope. The caller keys this component by the scope, so a different
 * account or household mounts a fresh client. When the scope ends the old client is cleared: `clear()` removes every
 * query, and removal silently cancels its in-flight fetch, which aborts the request's signal (query-core
 * `Query.destroy` → `cancel({ silent: true })`). A late response therefore never lands in the next scope.
 */
export function SignedInQueryProvider({ children }: { children: ReactNode }) {
  const [client] = useState(createSignedInQueryClient);
  useEffect(() => () => client.clear(), [client]);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
