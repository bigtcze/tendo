import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlainKey } from '../../i18n';
import type { Notice } from './HomeOverview';
import { answerUnlessCancelled, type ScopedRead } from '../../app/useScopedReads';
import { getSubject } from '../subjects/subjectsApi';
import type { Member } from '../members/membersApi';
import { getItem, type Item } from './itemsApi';
import { collectMembers } from './collectMembers';
import type { Editing } from './itemEditModel';
import type { ItemDetailHistoryState } from './useItemDetailHistory';
import type { LoadGeneration } from './useLoadGeneration';

export type DetailLoadState = 'loading' | 'error' | 'gone' | 'ready';
const ITEM_ID = /^[0-9a-f-]{36}$/i;

/**
 * The detail screen's scoped reads, under `['account', userId, 'household', householdId, 'items', 'detail', itemId]`.
 * `discard` cancels every detail read still on its way; a reload, a change of item or household, or leaving the
 * screen calls it, so a late answer never lands.
 */
export type DetailReads = { read: ScopedRead; cancel: (part: string) => unknown; discard: () => void };

type Options = {
  householdId: string; itemId: string; onSignedOut: () => void;
  loads: LoadGeneration; history: Pick<ItemDetailHistoryState, 'load' | 'reset'>; reads: DetailReads;
};

/**
 * Item detail state: the item, its subject label, members for the assignee line, notices and the
 * edit session. `load()` reloads everything under the detail's scoped reads; the mount effect starts it.
 * `loads` remains only as the write-continuation gate (a write that outlived the item it was for).
 */
export function useItemDetail({ householdId, itemId, onSignedOut, loads, history, reads }: Options) {
  const [state, setState] = useState<DetailLoadState>('loading');
  const [item, setItem] = useState<Item | null>(null);
  const [subjectName, setSubjectName] = useState('');
  const [subjectOverride, setSubjectOverride] = useState<string | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [notice, setNotice] = useState<PlainKey | null>(null);
  const [completionNotice, setCompletionNotice] = useState<Notice | null>(null);
  const [stale, setStale] = useState(false);
  const [undoArchive, setUndoArchive] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [editLoading, setEditLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const focusAfterMutationRef = useRef(false);
  const { generationRef } = loads;
  const { load: loadHistory, reset: resetHistory } = history;
  const { read, discard } = reads;

  const loadMembers = useCallback(async () => {
    const collected = await answerUnlessCancelled(read('members', (signal) => collectMembers(householdId, signal)));
    if (!collected || collected.kind === 'stale') return;
    if (collected.kind === 'unauthenticated') { onSignedOut(); return; }
    setMembers(collected.kind === 'ok' ? collected.members : []);
  }, [householdId, onSignedOut, read]);

  /**
   * Reloads the item, its subject, members and history. Resolves `false` when a newer reload or leaving the screen
   * cancelled this one before its answer, so the caller can drop what it was about to show.
   */
  const load = useCallback(async (preserveArchiveNotice = false): Promise<boolean> => {
    // A write continuation (edit, Done/Undo, workflow) compares against this generation, so a reload supersedes it.
    generationRef.current++;
    discard();
    if (!ITEM_ID.test(itemId)) { setState('gone'); return true; }
    resetHistory();
    setState('loading'); setEditing(null); setEditLoading(false); setStale(false);
    if (!preserveArchiveNotice) { setNotice(null); setUndoArchive(false); setCompletionNotice(null); }
    const result = await answerUnlessCancelled(read('item', (signal) => getItem(householdId, itemId, signal)));
    if (!result) return false;
    if (result.kind === 'unauthenticated') { onSignedOut(); return true; }
    if (result.kind === 'notFound') { setState('gone'); return true; }
    if (result.kind !== 'ok') { setState('error'); return true; }
    setItem(result.item); setState('ready'); setSubjectOverride(null); setSubjectName(''); setMembers([]);
    const subject = await answerUnlessCancelled(read('subject', (signal) => getSubject(householdId, result.item.subjectId, signal)));
    if (!subject) return false;
    if (subject.kind === 'unauthenticated') { onSignedOut(); return true; }
    setSubjectName(subject.kind === 'ok' ? subject.subject.name : '');
    void loadMembers();
    void loadHistory();
    return true;
  }, [householdId, itemId, loadHistory, loadMembers, onSignedOut, read, resetHistory, discard, generationRef]);

  useEffect(() => {
    // Deferred, and dropped if this effect is torn down first, so a StrictMode double mount never starts a read.
    let live = true;
    const generation = generationRef;
    void Promise.resolve().then(() => { if (live) void load(); });
    return () => { live = false; generation.current++; discard(); };
  }, [load, attempt, generationRef, discard]);

  /** Shows a subject name that wins over the one loaded with the item, until the next load. */
  function showSubject(name: string) { setSubjectName(name); setSubjectOverride(name); }
  /** A notice that takes focus once it renders. */
  function announce(next: PlainKey) { setNotice(next); focusAfterMutationRef.current = true; }

  return {
    state, item, subjectName, subjectOverride, members, notice, completionNotice, stale, undoArchive, editing, editLoading, focusAfterMutationRef,
    setStale,
    load, retry: () => setAttempt((n) => n + 1), setState, setItem, setNotice, setCompletionNotice, announce,
    setUndoArchive, setEditing, setEditLoading, showSubject,
  };
}

export type ItemDetailState = ReturnType<typeof useItemDetail>;
