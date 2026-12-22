import { emailLanguageOf, type EmailData, type NoticeSetter } from './emailModel';
import { saveEmailSettings, type EmailSave } from './notificationsApi';

export type SavePatch = { enabled?: boolean; advanceReminder?: boolean };
export type AttemptOutcome = 'applied' | 'replay' | 'stopped';

/** What a save reports to: the settings it adopts, the re-read, the notice, the session, and the two flags it sets. */
export type SaveDeps = {
  adopt: (next: EmailData) => void;
  reread: () => Promise<EmailData | null>;
  setNotice: NoticeSetter;
  onSignedOut: () => void;
  markBlocked: (blocked: boolean) => void;
  /** Called once a save is applied; clears the owed language unless a new change happened meanwhile. */
  markApplied: () => void;
};

/** A save that only sends the language. Only this kind may replay after a race; a switch is never replayed. */
export const isLanguageOnly = (patch: SavePatch): boolean => patch.enabled === undefined && patch.advanceReminder === undefined;

/**
 * Settles one save answer. A language-only save that lost a race reads again and may replay once (`replay`); anything
 * else stops and says so. An unknown outcome (503 or no answer) reads the settings again first.
 */
export async function settleSave(result: EmailSave, deps: SaveDeps, announce: boolean, replayAllowed: boolean): Promise<AttemptOutcome> {
  if (result.kind === 'ok') {
    deps.adopt({ settings: result.settings, version: result.version });
    deps.markBlocked(false);
    deps.markApplied();
    if (announce) deps.setNotice({ message: 'email.notice.saved', tone: 'success' });
    return 'applied';
  }
  if (result.kind === 'unauthenticated') {
    // Blocked as well as signed out, so no owed language is sent again in this session.
    deps.markBlocked(true);
    deps.onSignedOut();
    return 'stopped';
  }
  deps.markBlocked(true);
  if (result.kind === 'stale') {
    const fresh = await deps.reread();
    if (replayAllowed && fresh) {
      deps.markBlocked(false);
      return 'replay';
    }
    deps.setNotice({ message: 'email.notice.stale', tone: 'error' });
    return 'stopped';
  }
  if (result.kind === 'unavailable' || result.kind === 'error') await deps.reread();
  deps.setNotice({
    message: result.kind === 'rateLimited' ? 'email.error.preferenceRateLimited' : 'email.error.save',
    tone: 'error',
  });
  return 'stopped';
}

/**
 * One attempt at a save, naming the newest settings it was read at. A language-only save with nothing owed underneath
 * clears the owed flag without a request.
 */
export async function sendSettingsAttempt({ patch, announce, replayAllowed, deps, languageNow, latest, owedRef }: {
  patch: SavePatch;
  announce: boolean;
  replayAllowed: boolean;
  deps: SaveDeps;
  languageNow: string;
  latest: EmailData | null;
  owedRef: { current: boolean };
}): Promise<AttemptOutcome> {
  if (!latest) return 'stopped';
  if (isLanguageOnly(patch) && latest.settings.language === emailLanguageOf(languageNow)) {
    owedRef.current = false;
    return 'applied';
  }
  const result = await saveEmailSettings({
    enabled: patch.enabled ?? latest.settings.enabled,
    advanceReminder: patch.advanceReminder ?? latest.settings.advanceReminder,
    language: emailLanguageOf(languageNow),
  }, latest.version);
  return settleSave(result, deps, announce, replayAllowed);
}
