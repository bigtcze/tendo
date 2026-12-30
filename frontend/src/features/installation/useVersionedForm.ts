import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlainKey } from '../../i18n';
import { answerUnlessCancelled, useScopedReads } from '../../app/useScopedReads';
import type { VersionedRead, VersionedSave } from './aiAppsApi';

/** `error` is worth a retry; `refused` is an answer a retry would only repeat; `notFound` is a target that is gone. */
export type VersionedFormState = 'loading' | 'ready' | 'forbidden' | 'notFound' | 'error' | 'refused';
/** What the last save said; `error` outcomes go to the alert host, the others to the polite one. */
export type VersionedOutcome = { key: PlainKey; tone: 'success' | 'neutral' | 'error' } | null;
/** `saved` and `stale` both mean the stored settings changed since they were read: by this save, or by someone else's. */
export type SaveResult = 'saved' | 'stale' | 'invalid' | 'other';

export type VersionedFormOptions<T, D> = {
  /** The scope the reads belong to, e.g. `['account', viewerId, 'installation', 'aiApps']`; a read is cancelled with it. */
  scope: readonly unknown[];
  /** Reads the settings; the signal is aborted when a newer read starts, the form unmounts or its scope ends. */
  read: (signal: AbortSignal) => Promise<VersionedRead<T>>;
  write: (draft: D, version: string) => Promise<VersionedSave<T>>;
  draftOf: (value: T) => D;
  /** A draft the server must refuse: it is answered on the field instead of by a request that must fail. */
  refusedLocally: (draft: D) => boolean;
  /** `rateLimited` is said when a save was refused for coming too often; without it, the refusal says `rejected`. */
  messages: { saved: PlainKey; stale: PlainKey; rejected: PlainKey; failed: PlainKey; rateLimited?: PlainKey };
  onSignedOut: () => void;
  /** `duringSave` says the refusal took a form the reader was using, so focus has somewhere to go. */
  onForbidden: (duringSave: boolean) => void;
  /**
   * For a screen with its own live notice host: it speaks what a save changed, and the form keeps only the errors.
   * Each save first clears it with `null`, so the same sentence is announced again.
   */
  announce?: (notice: { key: PlainKey; tone: 'success' | 'neutral' } | null) => void;
};

/** What a save refused outright says: too often, refused as such, or not answered. */
function refusalKey(kind: 'rejected' | 'rateLimited' | 'error', messages: VersionedFormOptions<unknown, unknown>['messages']): PlainKey {
  if (kind === 'rateLimited') return messages.rateLimited ?? messages.rejected;
  return kind === 'rejected' ? messages.rejected : messages.failed;
}

/**
 * One server-held settings form: one read, an editable copy, and a save that names the version it was read at.
 * Nothing changes on screen before the server agrees; a save someone else overtook reads the settings again, and
 * only the newest read may change the screen. The options are read when they are used, so callers need not keep
 * them stable; a screen for another target mounts a new form.
 */
export function useVersionedForm<T, D>(options: VersionedFormOptions<T, D>) {
  const [state, setState] = useState<VersionedFormState>('loading');
  const [value, setValue] = useState<T | null>(null);
  const [draft, setDraft] = useState<D | null>(null);
  const draftRef = useRef<D | null>(null);
  const [fieldInvalid, setFieldInvalid] = useState(false);
  const [saving, setSaving] = useState(false);
  const [outcome, setOutcome] = useState<VersionedOutcome>(null);
  const versionRef = useRef<string | null>(null);
  // The guard lives in a ref: two submits before the next render must still send one save.
  const savingRef = useRef(false);
  const optionsRef = useRef(options);
  useEffect(() => { optionsRef.current = options; });

  const adopt = useCallback((next: T, version: string) => {
    versionRef.current = version;
    draftRef.current = optionsRef.current.draftOf(next);
    setValue(next); setDraft(draftRef.current); setFieldInvalid(false); setState('ready');
  }, []);

  const drop = useCallback((next: VersionedFormState) => {
    versionRef.current = null; draftRef.current = null;
    setValue(null); setDraft(null); setState(next);
  }, []);

  const { load, generation } = useVersionedRead<T, D>({ scope: options.scope, optionsRef, setState, adopt, drop });

  const retry = useCallback(() => { setOutcome(null); void load(false); }, [load]);
  /** Every edit drops what the last save said, which no longer describes the form. */
  const edit = useCallback((change: (current: D) => D) => {
    // The ref, not the rendered draft: two edits before the next render must both land.
    if (draftRef.current === null) return;
    const next = change(draftRef.current);
    draftRef.current = next;
    setOutcome(null);
    if (!optionsRef.current.refusedLocally(next)) setFieldInvalid(false);
    setDraft(next);
  }, []);

  /** Settles one save. A save someone else overtook keeps the form disabled until the settings are read again. */
  const settleSave = useCallback(async (result: VersionedSave<T>): Promise<SaveResult> => {
    const { messages, announce } = optionsRef.current;
    const report = announce ?? setOutcome;
    if (result.kind === 'ok') { adopt(result.value, result.version); report({ key: messages.saved, tone: 'success' }); return 'saved'; }
    if (result.kind === 'unauthenticated') optionsRef.current.onSignedOut();
    else if (result.kind === 'forbidden') { drop('forbidden'); optionsRef.current.onForbidden(true); }
    else if (result.kind === 'notFound') drop('notFound');
    else if (result.kind === 'invalidAccess') { setFieldInvalid(true); return 'invalid'; }
    // Both read again; a failed re-read leaves the screen's own load error, which already offers the retry.
    else if (result.kind === 'stale' || result.kind === 'savedUnversioned') {
      const stale = result.kind === 'stale';
      if (await load(true)) report(stale ? { key: messages.stale, tone: 'neutral' } : { key: messages.saved, tone: 'success' });
      return stale ? 'stale' : 'saved';
    } else setOutcome({ key: refusalKey(result.kind, messages), tone: 'error' });
    return 'other';
  }, [adopt, drop, load]);

  const save = useCallback(async (): Promise<SaveResult> => {
    if (!draft || !versionRef.current || savingRef.current) return 'other';
    if (optionsRef.current.refusedLocally(draft)) { setFieldInvalid(true); setOutcome(null); return 'invalid'; }
    savingRef.current = true;
    setSaving(true); setOutcome(null);
    optionsRef.current.announce?.(null);
    const token = generation();
    try {
      const result = await optionsRef.current.write(draft, versionRef.current);
      return token === generation() ? await settleSave(result) : 'other';
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [draft, settleSave, generation]);

  return { state, value, draft, saving, outcome, fieldInvalid, retry, edit, save };
}

/**
 * The read side of a versioned form: the first read, and any read after a save. Newest read wins. A read in flight is
 * cancelled by the scoped read; the generation also drops a read that already resolved whose continuation runs after a
 * newer read started, which cancellation cannot reach. A save reads `generation` only to see whether a read started
 * while it was on its way. Reads keep the screen on the settings they were asked for, and leave save untouched.
 */
function useVersionedRead<T, D>({ scope, optionsRef, setState, adopt, drop }: {
  scope: readonly unknown[];
  optionsRef: { current: VersionedFormOptions<T, D> };
  setState: (state: VersionedFormState) => void;
  adopt: (next: T, version: string) => void;
  drop: (next: VersionedFormState) => void;
}) {
  const { read, cancel } = useScopedReads(scope);
  const generationRef = useRef(0);

  /** Settles one read; only the newest read may change the screen. */
  const settle = useCallback((token: number, result: VersionedRead<T>, duringSave: boolean) => {
    if (token !== generationRef.current) return false;
    if (result.kind === 'ok') { adopt(result.value, result.version); return true; }
    if (result.kind === 'unauthenticated') optionsRef.current.onSignedOut();
    else if (result.kind === 'forbidden') { drop('forbidden'); optionsRef.current.onForbidden(duringSave); }
    else if (result.kind === 'notFound') drop('notFound');
    else setState(result.kind === 'rejected' ? 'refused' : 'error');
    return false;
  }, [adopt, drop, optionsRef, setState]);

  /** One read under the scope: a cancel (newer read, or leaving the screen) yields `undefined`, which owns nothing. */
  const readSettings = useCallback(() => answerUnlessCancelled(read('read', (signal) => optionsRef.current.read(signal))), [read, optionsRef]);

  /** Reads again; `duringSave` keeps the current form on screen while the read is on its way. */
  const load = useCallback(async (duringSave: boolean) => {
    const token = ++generationRef.current;
    void cancel('read');
    if (!duringSave) setState('loading');
    const result = await readSettings();
    return result !== undefined && settle(token, result, duringSave);
  }, [cancel, readSettings, settle, setState]);

  // The first read: the state already starts as loading, so nothing is set before the answer arrives. Leaving the
  // screen cancels it, so its answer never reaches a screen that is gone.
  useEffect(() => {
    const token = ++generationRef.current;
    void readSettings().then((result) => {
      if (result !== undefined) settle(token, result, false);
    });
    return () => { generationRef.current += 1; void cancel('read'); };
  }, [cancel, readSettings, settle]);

  const generation = useCallback(() => generationRef.current, []);
  return { load, generation };
}

export type VersionedForm<T, D> = ReturnType<typeof useVersionedForm<T, D>>;
