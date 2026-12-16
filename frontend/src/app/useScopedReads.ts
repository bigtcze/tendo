import { useCallback, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';

/**
 * Reads that belong to one list scope, each one cancellable on its own.
 *
 * `read` runs a request under the scope and returns its answer. Every read takes its own sequence number in the key,
 * because reads that shared a key would share one in-flight fetch: a second read would join the first one's request
 * instead of starting its own, and cancelling a query that already holds data resolves with that old data rather than
 * rejecting. So a read cancelled here always rejects, and a read started after it is always a new request.
 *
 * `cancel` targets `[...scope, part]` only, never the bare scope. Installation scopes nest (a list of households sits
 * beside the accounts of one household under the same account key), so a cancel of the bare scope would take the
 * sibling list's reads with it.
 *
 * The scope is read when used, so callers need not keep the key stable.
 */
/** The `read` a scope hands out: one cancellable request under `[...scope, part]`. */
export type ScopedRead = <R>(part: string, fn: (signal: AbortSignal) => Promise<R>) => Promise<R>;

export function useScopedReads(scope: readonly unknown[]) {
  const client = useQueryClient();
  const scopeRef = useRef(scope);
  const seq = useRef(0);
  useEffect(() => { scopeRef.current = scope; });

  const cancel = useCallback((part: string) => client.cancelQueries({ queryKey: [...scopeRef.current, part] }), [client]);
  const read = useCallback(<R,>(part: string, fn: (signal: AbortSignal) => Promise<R>) => client.fetchQuery({
    queryKey: [...scopeRef.current, part, ++seq.current],
    queryFn: ({ signal }) => fn(signal),
  }), [client]);
  return { read, cancel };
}
