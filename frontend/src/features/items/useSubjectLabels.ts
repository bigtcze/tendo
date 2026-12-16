import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isCancelledError } from '@tanstack/react-query';
import { useScopedReads, type ScopedRead } from '../../app/useScopedReads';
import { listSubjectsByIDs, type Subject } from './itemsApi';

type SubjectsAnswer = Awaited<ReturnType<typeof listSubjectsByIDs>>;

/**
 * Both streams of one batch, or `null` when a scope change or unmount cancelled the batch: a cancelled batch has no
 * answer and must not reach the shared bookkeeping. Any other throw propagates as before.
 */
async function readBatch(
  read: ScopedRead,
  householdId: string,
  batch: string[],
): Promise<[SubjectsAnswer, SubjectsAnswer] | null> {
  try {
    return await Promise.all([
      read('batch', (signal) => listSubjectsByIDs(householdId, batch, false, signal)),
      read('batch', (signal) => listSubjectsByIDs(householdId, batch, true, signal)),
    ]);
  } catch (failure) {
    if (isCancelledError(failure)) return null;
    throw failure;
  }
}

type LabelState = { kind: 'queued' | 'loading' | 'missing' | 'failed' } | { kind: 'found'; subject: Subject };
type Controller = {
  scope: string;
  states: Map<string, LabelState>;
  queue: string[];
  running: boolean;
};

function classifyBatch(
  active: Awaited<ReturnType<typeof listSubjectsByIDs>>,
  archived: Awaited<ReturnType<typeof listSubjectsByIDs>>,
  batch: string[],
): Map<string, LabelState> {
  const activeItems = active.kind === 'ok' ? active.subjects : [];
  const archivedItems = archived.kind === 'ok' ? archived.subjects : [];
  const returned = new Map<string, Subject>();
  for (const subject of [...activeItems, ...archivedItems]) returned.set(subject.id, subject);
  const states = new Map<string, LabelState>();
  for (const id of batch) {
    const found = returned.get(id);
    if (found) states.set(id, { kind: 'found', subject: found });
    else states.set(id, { kind: active.kind === 'ok' && archived.kind === 'ok' ? 'missing' : 'failed' });
  }
  return states;
}

function makeController(scope: string): Controller {
  return { scope, states: new Map(), queue: [], running: false };
}

/** Per-screen, household-scoped ID label requests. */
export function useSubjectLabels(userId: string, householdId: string, visibleIDs: string[], onSignedOut: () => void) {
  const scope = `${userId}:${householdId}`;
  const controller = useMemo(() => makeController(scope), [scope]);
  const current = useRef<Controller | null>(null);
  const [, setRevision] = useState(0);
  const visibleKey = useMemo(() => [...new Set(visibleIDs)].sort().join('\u0000'), [visibleIDs]);
  const { read, cancel } = useScopedReads(['account', userId, 'household', householdId, 'items', 'labels']);

  // Leaving the screen or changing scope cancels the label batches still on their way.
  useEffect(() => {
    current.current = controller;
    return () => { if (current.current === controller) current.current = null; void cancel('batch'); };
  }, [controller, cancel]);

  const publish = useCallback((target: Controller) => {
    if (current.current === target) setRevision((revision) => revision + 1);
  }, []);

  const run = useCallback(async (target: Controller) => {
    if (current.current !== target || target.running) return;
    target.running = true;
    while (current.current === target) {
      if (!target.queue.length) break;
      const batch = target.queue.splice(0, Math.min(100, target.queue.length));
      for (const id of batch) target.states.set(id, { kind: 'loading' });
      publish(target);
      const answers = await readBatch(read, householdId, batch);
      // A batch cancelled by a scope change or unmount has no answer; it must not reach the shared bookkeeping.
      if (!answers || current.current !== target) return;
      const [active, archived] = answers;
      if (active.kind === 'unauthenticated' || archived.kind === 'unauthenticated') {
        target.running = false;
        onSignedOut();
        return;
      }
      for (const [id, state] of classifyBatch(active, archived, batch)) target.states.set(id, state);
      // Publish every batch; IDs appended while requests are in flight run next.
      publish(target);
    }
    if (current.current === target) target.running = false;
  }, [householdId, onSignedOut, publish, read]);

  useEffect(() => {
    if (current.current !== controller) return;
    for (const id of visibleKey ? visibleKey.split('\u0000') : []) {
      if (controller.states.has(id)) continue;
      controller.states.set(id, { kind: 'queued' });
      controller.queue.push(id);
    }
    if (controller.queue.length && !controller.running) void run(controller);
  }, [controller, visibleKey, run]);

  const retry = useCallback(() => {
    if (current.current !== controller) return;
    const visible = new Set(visibleKey ? visibleKey.split('\u0000') : []);
    for (const id of visible) {
      const state = controller.states.get(id);
      if (state?.kind !== 'failed' && state?.kind !== 'missing') continue;
      controller.states.set(id, { kind: 'queued' });
      controller.queue.push(id);
    }
    publish(controller);
    if (controller.queue.length && !controller.running) void run(controller);
  }, [controller, publish, run, visibleKey]);

  const names = new Map<string, string>();
  const subjects = new Map<string, Subject>();
  let loading = false;
  let hasFailures = false;
  const visible = new Set(visibleKey ? visibleKey.split('\u0000') : []);
  // A visible ID is queued from its first render: the queueing effect runs after that render commits, and an ID
  // without a state would otherwise read as unknown for one frame.
  const visibleState = (id: string): LabelState['kind'] | undefined => {
    if (!visible.has(id) || controller.scope !== scope) return undefined;
    return controller.states.get(id)?.kind ?? 'queued';
  };
  for (const id of visible) {
    const state = controller.scope === scope ? controller.states.get(id) : undefined;
    if (state?.kind === 'found') {
      names.set(id, state.subject.name);
      subjects.set(id, state.subject);
    }
    const kind = visibleState(id);
    if (kind === 'queued' || kind === 'loading') loading = true;
    if (kind === 'failed' || kind === 'missing') hasFailures = true;
  }
  const stateFor = visibleState;
  return { names, subjects, loading, hasFailures, retry, stateFor };
}
