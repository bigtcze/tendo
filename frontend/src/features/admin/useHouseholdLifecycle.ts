import { useEffect, useRef, useState } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { PlainKey } from '../../i18n';
import { formatTimezoneLabel } from '../auth/onboardingModel';
import type { NoticeSpec } from './useRoleChange';

/**
 * A household as the lifecycle needs it: its id, name and zone, and the advisory `deletable`, which the server sends
 * only to administrators.
 */
export type HouseholdSummary = { id: string; name: string; timezone: string; deletable?: boolean };

/** The settings a household admin can change; a request carries exactly one of them. */
export type HouseholdField = 'name' | 'timezone';
export type HouseholdChange = { name: string } | { timezone: string };

type Refusal = 'unauthenticated' | 'forbidden' | 'notFound' | 'rejected' | 'error';
type ReadResult<H> = { kind: 'ok'; household: H; etag: string } | { kind: Refusal };
type UpdateCode = 'invalid_length' | 'invalid_characters' | 'invalid_iana_timezone';
type UpdateResult<H> =
  | { kind: 'ok'; household: H }
  | { kind: 'invalid'; field: HouseholdField; code: UpdateCode }
  | { kind: 'stale' | Refusal };
type DeleteResult = { kind: 'ok' } | { kind: 'lastHousehold' | 'stale' | Refusal };
type Fresh<T> = { refused: Refusal } | { answer: T };

const UPDATE_MESSAGES: Record<UpdateCode, PlainKey> = {
  invalid_length: 'household.rename.error.length',
  invalid_characters: 'household.rename.error.characters',
  invalid_iana_timezone: 'household.timezone.error.invalid',
};

type Outcomes<H extends HouseholdSummary> = {
  householdId: string;
  onSignedOut: () => void;
  onNotice: (notice: NoticeSpec) => void;
  /** Read the household again; the server decides what it holds now. */
  onReload: () => void;
  /** The viewer lost the household-admin or installation grant: the caller re-reads the session. */
  onForbidden: () => void;
  /** The household has the new name or zone; the shell updates its heading, switcher and installation list. */
  onUpdated: (household: H, field: HouseholdField) => void;
  /** The household is gone: the caller decides where the viewer lands (session re-read or the list). */
  onDeleted: () => void;
  read: (householdId: string) => Promise<ReadResult<H>>;
  update: (householdId: string, change: HouseholdChange, etag: string) => Promise<UpdateResult<H>>;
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
 * A zone change moves the household-local day, so every cached item list and facet of this household reads again:
 * derived attention states depend on the zone, and the cache keys hold the household id at index 3 and `items` at 4.
 */
function rereadItems(queryClient: QueryClient, householdId: string): void {
  void queryClient.invalidateQueries({
    predicate: (query) => query.queryKey[2] === 'household' && query.queryKey[3] === householdId && query.queryKey[4] === 'items',
  });
}

/** The success notice names the new value, a zone in the same readable label the settings show, never the raw IANA name. */
function updatedNotice(field: HouseholdField, household: HouseholdSummary, locale: string): NoticeSpec {
  return field === 'name'
    ? { key: 'household.notice.renamed', params: { household: household.name }, tone: 'success' }
    : { key: 'household.notice.timezoneChanged', params: { timezone: formatTimezoneLabel(household.timezone, locale) }, tone: 'success' };
}

/**
 * Rename, time zone and permanent deletion of one household, shared by the household Admin center and the installation
 * screen. Each action reads the household for a fresh version right before the write, quotes that exact tag, and
 * changes nothing on screen until the server answers. Routes are injected so each screen supplies its own API.
 */
export function useHouseholdLifecycle<H extends HouseholdSummary>(outcomes: Outcomes<H>) {
  const queryClient = useQueryClient();
  const { i18n } = useTranslation();
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameError, setRenameError] = useState<PlainKey | null>(null);
  const [zoneOpen, setZoneOpen] = useState(false);
  const [zoneError, setZoneError] = useState<PlainKey | null>(null);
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

  /**
   * One write for either field. The server's rules decide the value; a field refusal keeps the dialog open with the
   * typed value still in it, and every other outcome closes it.
   */
  async function write(field: HouseholdField, change: HouseholdChange, close: () => void, setError: (key: PlainKey | null) => void): Promise<void> {
    const out = outcomesRef.current;
    const outcome = await run(() => withFreshEtag(out, (etag) => out.update(out.householdId, change, etag)));
    if (outcome === null) return;
    if ('refused' in outcome) { close(); speakRefusal(out, outcome.refused); return; }
    const answer = outcome.answer;
    if (answer.kind === 'invalid') { setError(UPDATE_MESSAGES[answer.code]); return; }
    close();
    setError(null);
    if (answer.kind === 'ok') {
      out.onUpdated(answer.household, field);
      if (field === 'timezone') rereadItems(queryClient, out.householdId);
      out.onNotice(updatedNotice(field, answer.household, i18n.language));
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
    zoneOpen,
    zoneError,
    deleteOpen,
    busy,
    triggerRef,
    openRename: (trigger: HTMLElement) => whenIdle(() => { triggerRef.current = trigger; setRenameError(null); setRenameOpen(true); }),
    closeRename: () => whenIdle(() => { setRenameError(null); setRenameOpen(false); }),
    submitRename: (name: string) => write('name', { name }, () => setRenameOpen(false), setRenameError),
    openZone: (trigger: HTMLElement) => whenIdle(() => { triggerRef.current = trigger; setZoneError(null); setZoneOpen(true); }),
    closeZone: () => whenIdle(() => { setZoneError(null); setZoneOpen(false); }),
    submitZone: (timezone: string) => write('timezone', { timezone }, () => setZoneOpen(false), setZoneError),
    openDelete: (trigger: HTMLElement) => whenIdle(() => { triggerRef.current = trigger; setDeleteOpen(true); }),
    closeDelete: () => whenIdle(() => setDeleteOpen(false)),
    confirmDelete,
  };
}

export type HouseholdLifecycle = ReturnType<typeof useHouseholdLifecycle<HouseholdSummary>>;
