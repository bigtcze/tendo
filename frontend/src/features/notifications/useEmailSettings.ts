import { useEffect, useMemo, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSignedOutOnError } from '../../lib/queryClient';
import type { EmailData, NoticeSetter } from './emailModel';
import { readData, rereadInto } from './emailReads';
import { isLanguageOnly, sendSettingsAttempt, type SavePatch } from './saveSettingsFlow';
import { useOwedLanguage } from './useOwedLanguage';
import type { WriteGate } from './useWriteGate';

/**
 * The signed-in person's email preferences. Each switch is its own save naming the version it was read at.
 *
 * The server learns the interface language only from a save; opening Account never sends it. A language change is
 * owed to the server and goes out once the section holds no other write. A failed save waits for a real trigger
 * (another language change, a switch, or a retry). A save that loses a race (412) reads again; a language-only save
 * replays once on top, and a switch is never replayed. The write gate stays held through every re-read.
 */
export function useEmailSettings({ viewerId, onSignedOut, gate, setNotice }: {
  viewerId: string;
  onSignedOut: () => void;
  gate: WriteGate;
  setNotice: NoticeSetter;
}) {
  const { i18n } = useTranslation();
  const queryClient = useQueryClient();
  const key = useMemo(() => ['account', viewerId, 'notifications', 'email'] as const, [viewerId]);
  const latestRef = useRef<EmailData | null>(null);
  const signedOutRef = useRef(onSignedOut);
  const signedOutOnceRef = useRef(false);
  const pumpRef = useRef<() => Promise<void>>(async () => {});
  const { owedRef, blockedRef, changesRef, endedRef } = useOwedLanguage(pumpRef);

  /**
   * A refused session ends the section's requests for good: nothing is sent again, and the owner signs out once. A
   * refused read can be reported twice (by the query and by a re-read), so later reports are ignored.
   */
  const endSession = () => {
    endedRef.current = true;
    if (signedOutOnceRef.current) return;
    signedOutOnceRef.current = true;
    signedOutRef.current();
  };
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => readData(signal) });
  useSignedOutOnError(query.error, endSession);

  // A read already on its way could land after a write and put older settings back. Cancelling first (which reverts
  // to the last good data, synchronously) means an adopted answer is never overwritten, and a re-read starts a new
  // request rather than joining the old one.
  const adopt = (next: EmailData) => {
    void queryClient.cancelQueries({ queryKey: key });
    latestRef.current = next;
    queryClient.setQueryData(key, next);
  };
  const reread = async (): Promise<EmailData | null> => {
    void queryClient.cancelQueries({ queryKey: key });
    const fresh = await rereadInto(queryClient, key, endSession);
    if (fresh) adopt(fresh);
    return fresh;
  };

  /** One save under the section's gate. A language change owed underneath goes out only after the gate is released. */
  async function save(patch: SavePatch, announce: boolean): Promise<void> {
    if (endedRef.current || !gate.begin('save')) return;
    const changesAtStart = changesRef.current;
    const attempt = (replayAllowed: boolean) => sendSettingsAttempt({
      patch, announce, replayAllowed, latest: latestRef.current, owedRef, languageNow: i18n.language,
      deps: { adopt, reread, setNotice, onSignedOut: endSession,
        markBlocked: (blocked) => { blockedRef.current = blocked; },
        markApplied: () => { if (changesRef.current === changesAtStart) owedRef.current = false; } },
    });
    try {
      if (await attempt(isLanguageOnly(patch)) === 'replay') await attempt(false);
    } finally {
      gate.end();
    }
    await pumpRef.current();
  }

  /**
   * Sends an owed language change once, when no earlier save failed on it, the section is free, and the settings are
   * known. Without known settings nothing can be sent, so the change waits for the read; checking that here keeps a
   * pump from calling itself with nothing to do.
   */
  const pump = async (): Promise<void> => {
    if (!endedRef.current && owedRef.current && !blockedRef.current && latestRef.current) await save({}, false);
  };
  const userSave = (patch: SavePatch) => {
    blockedRef.current = false;
    setNotice(null);
    void save(patch, true);
  };

  useEffect(() => {
    pumpRef.current = pump;
    signedOutRef.current = onSignedOut;
  });
  // A settings change (a read or an adopted answer) is a point where an owed language can go out.
  useEffect(() => {
    if (!query.data) return;
    latestRef.current = query.data;
    void pumpRef.current();
  }, [query.data]);

  return {
    loading: query.isPending,
    failed: query.isError && !query.data,
    data: query.data ?? null,
    setEnabled: (enabled: boolean) => userSave({ enabled }),
    setAdvanceReminder: (advanceReminder: boolean) => userSave({ advanceReminder }),
    retry: () => { blockedRef.current = false; setNotice(null); void query.refetch(); },
    adopt,
    reread,
    endSession,
    latest: () => latestRef.current,
    pump,
  };
}

export type EmailSettingsState = ReturnType<typeof useEmailSettings>;
