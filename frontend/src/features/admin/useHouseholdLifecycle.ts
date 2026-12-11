import { useEffect, useRef, useState } from 'react';
import type { MessageKey } from '../../i18n';
import type { NoticeSpec } from './useRoleChange';

/**
 * A household as the lifecycle needs it: its id and name, and the advisory `deletable` and `adminCount`, which the server
 * sends only to administrators.
 */
export type HouseholdSummary = { id: string; name: string; deletable?: boolean; adminCount?: number };

type Refusal = 'unauthenticated' | 'forbidden' | 'notFound' | 'rejected' | 'error';
type ReadResult<H> = { kind: 'ok'; household: H; etag: string } | { kind: Refusal };
type RenameResult<H> =
  | { kind: 'ok'; household: H }
  | { kind: 'invalid'; code: 'invalid_length' | 'invalid_characters' }
  | { kind: 'stale' | Refusal };
type DeleteResult = { kind: 'ok' } | { kind: 'lastHousehold' | 'stale' | Refusal };
type Fresh<T> = { refused: Refusal } | { answer: T };

const RENAME_MESSAGES: Record<'invalid_length' | 'invalid_characters', MessageKey> = {
  invalid_length: 'household.rename.error.length',
  invalid_characters: 'household.rename.error.characters',
};

type Outcomes<H extends HouseholdSummary> = {
  householdId: string;
  onSignedOut: () => void;
  onNotice: (notice: NoticeSpec) => void;
  /** Read the household again; the server decides what it holds now. */
  onReload: () => void;
  /** The viewer lost the household-admin or installation grant: the caller re-reads the session. */
  onForbidden: () => void;
  /** The household now has the new name; the shell updates its heading, switcher and installation list. */
  onRenamed: (household: H) => void;
  /** The household is gone: the caller decides where the viewer lands (session re-read or the list). */
  onDeleted: () => void;
  read: (householdId: string) => Promise<ReadResult<H>>;
  rename: (householdId: string, name: string, etag: string) => Promise<RenameResult<H>>;
  remove: (householdId: string, etag: string) => Promise<DeleteResult>;
};

/** Reads the household for its current version right before a write; a refused read means nothing was written. */
async function withFreshEtag<H extends HouseholdSummary, T>(out: Outcomes<H>, write: (etag: string) => Promise<T>): Promise<Fresh<T>> {
  const read = await out.read(out.householdId);
  if (read.kind !== 'ok') return { refused: read.kind };
  return { answer: await write(read.etag) };
}

/** Shared answers for a refusal that changed nothing; each caller adds only its own success and field handling. */
function speakRefusal<H extends HouseholdSummary>(out: Outcomes<H>, kind: string): void {
  if (kind === 'unauthenticated') out.onSignedOut();
  else if (kind === 'forbidden') out.onForbidden();
  else if (kind === 'notFound') { out.onNotice({ key: 'household.error.gone', tone: 'neutral' }); out.onReload(); }
  else if (kind === 'stale') { out.onNotice({ key: 'household.error.changed', tone: 'neutral' }); out.onReload(); }
  else out.onNotice({ key: 'admin.error.action', tone: 'neutral' });
}

/**
 * Rename and permanent deletion of one household, shared by the household Admin center and the installation screen.
 * Both actions read the household for a fresh version right before the write, quote that exact tag, and change
 * nothing on screen until the server answers. Routes are injected so each screen supplies its own API.
 */
export function useHouseholdLifecycle<H extends HouseholdSummary>(outcomes: Outcomes<H>) {
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameError, setRenameError] = useState<MessageKey | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const triggerRef = useRef<HTMLElement | null>(null);
  const busyRef = useRef(false);
  const outcomesRef = useRef(outcomes);
  const mountedRef = useRef(false);

  useEffect(() => { outcomesRef.current = outcomes; });
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  /** Opening and closing wait for an in-flight request, so the dialog never loses its outcome. */
  const whenIdle = (change: () => void) => { if (!busyRef.current) change(); };

  /** One request at a time; the dialog stays busy until the outcome is known. */
  async function run<T>(work: () => Promise<T>): Promise<T | null> {
    if (busyRef.current) return null;
    busyRef.current = true;
    setBusy(true);
    try {
      return await work();
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }

  /** The server's rules decide the name; a field refusal keeps the dialog open with the typed name still in it. */
  async function submitRename(name: string): Promise<void> {
    const out = outcomesRef.current;
    const outcome = await run(() => withFreshEtag(out, (etag) => out.rename(out.householdId, name, etag)));
    if (outcome === null) return;
    if ('refused' in outcome) { setRenameOpen(false); speakRefusal(out, outcome.refused); return; }
    const answer = outcome.answer;
    if (answer.kind === 'invalid') { setRenameError(RENAME_MESSAGES[answer.code]); return; }
    setRenameOpen(false);
    setRenameError(null);
    if (answer.kind === 'ok') {
      out.onRenamed(answer.household);
      out.onNotice({ key: 'household.notice.renamed', params: { household: answer.household.name }, tone: 'success' });
      return;
    }
    speakRefusal(out, answer.kind);
  }

  /** Deletes after a fresh read; a last household is explained and the state is re-read. */
  async function confirmDelete(): Promise<void> {
    const out = outcomesRef.current;
    const outcome = await run(() => withFreshEtag(out, (etag) => out.remove(out.householdId, etag)));
    if (outcome === null) return;
    setDeleteOpen(false);
    if ('refused' in outcome) { speakRefusal(out, outcome.refused); return; }
    const answer = outcome.answer;
    if (answer.kind === 'ok') { out.onDeleted(); return; }
    if (answer.kind === 'lastHousehold') { out.onNotice({ key: 'household.delete.lastHousehold', tone: 'neutral' }); out.onReload(); return; }
    speakRefusal(out, answer.kind);
  }

  return {
    renameOpen,
    renameError,
    deleteOpen,
    busy,
    triggerRef,
    openRename: (trigger: HTMLElement) => whenIdle(() => { triggerRef.current = trigger; setRenameError(null); setRenameOpen(true); }),
    closeRename: () => whenIdle(() => { setRenameError(null); setRenameOpen(false); }),
    submitRename,
    openDelete: (trigger: HTMLElement) => whenIdle(() => { triggerRef.current = trigger; setDeleteOpen(true); }),
    closeDelete: () => whenIdle(() => setDeleteOpen(false)),
    confirmDelete,
  };
}

export type HouseholdLifecycle = ReturnType<typeof useHouseholdLifecycle<HouseholdSummary>>;
