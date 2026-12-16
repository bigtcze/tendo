import { useCallback, useEffect, useRef } from 'react';
import { isCancelledError, useQueryClient } from '@tanstack/react-query';

/**
 * The name of one read within its scope. A string names a flat part; an array names a part that also carries the
 * parameters it was read for (e.g. `['page', canonicalQuery]`). `cancel` matches a key by prefix, so `cancel(['page'])`
 * cancels every page read in the scope, whatever parameters each one carries.
 */
export type ReadPart = string | readonly unknown[];

/** The key segments a part occupies: a parameterised part is spread, so `cancel` by its name prefix still matches. */
const partKey = (part: ReadPart): readonly unknown[] => (typeof part === 'string' ? [part] : part);

/** The `read` a scope hands out: one cancellable request under `[...scope, ...part]`. */
export type ScopedRead = <R>(part: ReadPart, fn: (signal: AbortSignal) => Promise<R>) => Promise<R>;

/**
 * Resolves to the read's answer, or to `undefined` when a cancel (a newer read, a scope change, unmount) discarded it.
 * A failure other than a cancel is passed to `failed` when the caller maps it to an answer of its own, and otherwise
 * throws. A chain of reads that stops on `undefined` needs no further generation check: the only point where a chain
 * yields is a pending read, so a cancel always lands on that read.
 */
export async function answerUnlessCancelled<R>(pending: Promise<R>, failed?: (failure: unknown) => R): Promise<R | undefined> {
  try {
    return await pending;
  } catch (failure) {
    if (isCancelledError(failure)) return undefined;
    if (failed) return failed(failure);
    throw failure;
  }
}

/**
 * Reads that belong to one scope, each one cancellable on its own. This is the retained mechanism for imperative
 * multi-step flows: a read driven one step at a time from an event handler or a walk (a cursor stack, a discovery
 * walk, a directory search, a read inside a write flow), where each step's answer must be dropped on its own when a
 * newer step or a leave supersedes it. A read that is simply "the data for this screen" is a `useQuery` instead.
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
export function useScopedReads(scope: readonly unknown[]) {
  const client = useQueryClient();
  const scopeRef = useRef(scope);
  const seq = useRef(0);
  useEffect(() => { scopeRef.current = scope; });

  const cancel = useCallback((part: ReadPart) => client.cancelQueries({ queryKey: [...scopeRef.current, ...partKey(part)] }), [client]);
  const read = useCallback(<R,>(part: ReadPart, fn: (signal: AbortSignal) => Promise<R>) => client.fetchQuery({
    queryKey: [...scopeRef.current, ...partKey(part), ++seq.current],
    queryFn: ({ signal }) => fn(signal),
  }), [client]);
  return { read, cancel };
}
