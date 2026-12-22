import type { components } from '../../../../api/generated/api';
import { api } from '../../lib/api';

export type EmailSettings = components['schemas']['EmailNotificationSettings'];
export type EmailSettingsUpdate = components['schemas']['EmailNotificationSettingsUpdate'];
export type EmailLanguage = components['schemas']['EmailNotificationLanguage'];

const path = '/api/v1/notifications/email';
const verificationPath = '/api/v1/notifications/email/verification';
const addressPath = '/api/v1/notifications/email/address';
const testPath = '/api/v1/notifications/email/test-messages';

/** The signed-in person's session ended; the app signs out once, as it does everywhere else. */
type SignedOut = { kind: 'unauthenticated' };

export type EmailRead =
  | { kind: 'ok'; settings: EmailSettings; version: string }
  | SignedOut
  | { kind: 'error' };

export type EmailSave =
  | { kind: 'ok'; settings: EmailSettings; version: string }
  /** Someone else changed the settings since they were read; nothing was saved, so the screen reads them again. */
  | { kind: 'stale' }
  | { kind: 'invalidLanguage' }
  | { kind: 'rateLimited' }
  /** Persistence is down, or the request never got an answer. */
  | { kind: 'unavailable' }
  | SignedOut
  | { kind: 'error' };

export type EmailVerificationStart =
  | { kind: 'ok'; settings: EmailSettings; version: string }
  | { kind: 'invalidAddress' }
  | { kind: 'emailUnavailable' }
  | { kind: 'deliveryFailed' }
  | { kind: 'rateLimited' }
  | { kind: 'unavailable' }
  | SignedOut
  | { kind: 'error' };

export type EmailAddressConfirmation =
  | { kind: 'ok'; settings: EmailSettings; version: string }
  | { kind: 'invalidCode' }
  | { kind: 'rateLimited' }
  | { kind: 'unavailable' }
  | SignedOut
  | { kind: 'error' };

export type EmailTestSend =
  | { kind: 'sent' }
  | { kind: 'emailUnavailable' }
  | { kind: 'noVerifiedAddress' }
  | { kind: 'deliveryFailed' }
  | { kind: 'rateLimited' }
  | { kind: 'unavailable' }
  | SignedOut
  | { kind: 'error' };

type Answer<T> = { data?: T; error?: unknown; response: Response };

/** The problem's machine code and field, when the server sent them; anything else reads as no code. */
function problemOf(error: unknown): { code?: string; field?: string } {
  return (error ?? {}) as { code?: string; field?: string };
}

/** Only a strong version is usable: the next save names it in If-Match. */
function versionOf(response: Response): string | null {
  return response.headers.get('ETag');
}

/**
 * A request that never got an answer is the same calm state as a server that cannot persist: the person can try again
 * later. Nothing is queued or replayed.
 */
async function answered<R>(call: () => Promise<R>, failed: R): Promise<R> {
  try {
    return await call();
  } catch {
    return failed;
  }
}

// Browsers set Origin themselves and ignore the value below; it only satisfies the generated type.
const originHeader = () => ({ Origin: window.location.origin });
// Only the preferences PUT takes If-Match; the verification, confirmation and test routes take the Origin alone.
const writeHeaders = (version: string) => ({ ...originHeader(), 'If-Match': version });

/** The settings, their version and the verified destination, with a pending address when one waits for its code. */
export function readEmailSettings(signal?: AbortSignal): Promise<EmailRead> {
  return answered(async (): Promise<EmailRead> => {
    const { data, response }: Answer<EmailSettings> = await api.GET(path, { signal });
    const version = versionOf(response);
    if (data && response.status === 200 && version) return { kind: 'ok', settings: data, version };
    if (response.status === 401) return { kind: 'unauthenticated' };
    return { kind: 'error' };
  }, { kind: 'error' });
}

/**
 * Replaces the preferences and the email language in one request, naming the version they were read at. Every save
 * sends the current interface language, so the server keeps the language the person is reading in.
 */
export function saveEmailSettings(update: EmailSettingsUpdate, version: string): Promise<EmailSave> {
  return answered(async (): Promise<EmailSave> => {
    const { data, error, response }: Answer<EmailSettings> = await api.PUT(path, {
      params: { header: writeHeaders(version) },
      body: update,
    });
    const newVersion = versionOf(response);
    if (data && response.status === 200 && newVersion) return { kind: 'ok', settings: data, version: newVersion };
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 412) return { kind: 'stale' };
    if (response.status === 422 && problemOf(error).field === 'language') return { kind: 'invalidLanguage' };
    if (response.status === 429) return { kind: 'rateLimited' };
    if (response.status === 503) return { kind: 'unavailable' };
    return { kind: 'error' };
  }, { kind: 'unavailable' });
}

/**
 * Sends a code to a new address. The current destination stays in use until the code is confirmed, and the response
 * never says whether another account uses the address.
 */
export function startEmailVerification(address: string, language: EmailLanguage): Promise<EmailVerificationStart> {
  return answered(async (): Promise<EmailVerificationStart> => {
    const { data, error, response }: Answer<EmailSettings> = await api.POST(verificationPath, {
      params: { header: originHeader() },
      body: { address, language },
    });
    const newVersion = versionOf(response);
    if (data && response.status === 202 && newVersion) return { kind: 'ok', settings: data, version: newVersion };
    const problem = problemOf(error);
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 409 && problem.code === 'email_unavailable') return { kind: 'emailUnavailable' };
    if (response.status === 422 && problem.field === 'address') return { kind: 'invalidAddress' };
    if (response.status === 429) return { kind: 'rateLimited' };
    if (response.status === 503) {
      return problem.code === 'email_delivery_failed' ? { kind: 'deliveryFailed' } : { kind: 'unavailable' };
    }
    return { kind: 'error' };
  }, { kind: 'unavailable' });
}

/** Confirms the pending address with the code the person typed; the code is never kept after the answer. */
export function confirmEmailAddress(code: string): Promise<EmailAddressConfirmation> {
  return answered(async (): Promise<EmailAddressConfirmation> => {
    const { data, error, response }: Answer<EmailSettings> = await api.POST(addressPath, {
      params: { header: originHeader() },
      body: { code },
    });
    const newVersion = versionOf(response);
    if (data && response.status === 200 && newVersion) return { kind: 'ok', settings: data, version: newVersion };
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 422 && problemOf(error).field === 'code') return { kind: 'invalidCode' };
    if (response.status === 429) return { kind: 'rateLimited' };
    if (response.status === 503) return { kind: 'unavailable' };
    return { kind: 'error' };
  }, { kind: 'unavailable' });
}

/** Sends one test message to the verified destination only; it takes no recipient and contains no household content. */
export function sendTestEmail(): Promise<EmailTestSend> {
  return answered(async (): Promise<EmailTestSend> => {
    const { error, response } = await api.POST(testPath, { params: { header: originHeader() } });
    if (response.status === 204) return { kind: 'sent' };
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 409) {
      const code = problemOf(error).code;
      if (code === 'email_unavailable') return { kind: 'emailUnavailable' };
      if (code === 'verified_address_required') return { kind: 'noVerifiedAddress' };
    }
    if (response.status === 429) return { kind: 'rateLimited' };
    if (response.status === 503) {
      return problemOf(error).code === 'email_delivery_failed' ? { kind: 'deliveryFailed' } : { kind: 'unavailable' };
    }
    return { kind: 'error' };
  }, { kind: 'unavailable' });
}
