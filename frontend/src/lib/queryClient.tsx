import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';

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
 * - `networkMode: 'always'` for queries and mutations. TanStack's default (`'online'`) pauses a request while the
 *   browser reports offline, so the read never starts and the screen waits with no error and no "Try again". Here a
 *   request is attempted at once and a network failure is an ordinary failed read, which the screens already report
 *   with their own Try again. Nothing is queued or replayed when the connection returns.
 */
function createSignedInQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: 0,
        gcTime: 0,
        networkMode: 'always',
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
      },
      mutations: {
        retry: false,
        networkMode: 'always',
      },
    },
  });
}

/**
 * Spread into an infinite query that is refetched as a whole. A refetch otherwise reads every page the query holds
 * again; a list that only re-reads its first page caps the pages with this. The React options type does not declare
 * `pages`, but the query core reads it, so it is spread in rather than written as a property.
 */
export const FIRST_PAGE_ONLY = { pages: 1 } as const;

/**
 * Thrown by a query function when the server refuses the session (401). The query keeps its last good data, and the
 * owning hook reacts once by ending the session, so the data is never blanked before the sign-out.
 */
export class SignedOutError extends Error {}

/**
 * Ends the session once for each refusal a query reports. The owning hook passes its query's `error`; each new
 * `SignedOutError` object runs `onSignedOut` once, and the latest callback is the one that runs, so a caller's
 * handler can change without re-firing for an error already seen.
 */
export function useSignedOutOnError(error: unknown, onSignedOut: () => void): void {
  const onSignedOutRef = useRef(onSignedOut);
  useEffect(() => { onSignedOutRef.current = onSignedOut; }, [onSignedOut]);
  useEffect(() => { if (error instanceof SignedOutError) onSignedOutRef.current(); }, [error]);
}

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
