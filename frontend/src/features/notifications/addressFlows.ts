import type { KeyedMessage, PlainKey } from '../../i18n';
import { emailLanguageOf, type EmailData, type EmailNotice } from './emailModel';
import { confirmEmailAddress, sendTestEmail, startEmailVerification } from './notificationsApi';
import type { EmailSettingsState } from './useEmailSettings';
import type { WriteAction } from './useWriteGate';

/** A problem the person can fix in place, shown next to the field it concerns. */
export type FieldError = { field: 'address' | 'code'; message: PlainKey };
/** Where a code was asked for: the pending step, or the address step. A rate limit is shown where the person is. */
export type SendOrigin = 'address' | 'pending';

/** Everything an address flow reads and writes; the hook builds it once from its state. */
export type AddressContext = {
  settings: EmailSettingsState;
  /** Runs one request under the section's gate; `settle` finishes while the gate is held. */
  run: <T>(action: WriteAction, call: () => Promise<T>, settle: (result: T) => Promise<void>) => Promise<void>;
  /** The interface language now, which the code request sends as the email language. */
  language: string;
  onSignedOut: () => void;
  setNotice: (notice: EmailNotice | null) => void;
  setFieldError: (error: FieldError | null) => void;
  setCode: (value: string) => void;
  setAddress: (value: string) => void;
  enterAddressStep: (prefill?: string) => void;
  leaveAddressStep: () => void;
  /** Moves focus to the code field once it is on screen. */
  focusCode: () => void;
  /** Moves focus to the section's destination heading, where focus goes after the step closes. */
  focusDestination: () => void;
};

/**
 * Sends a code to `target`. The current destination stays in use until a code is confirmed. A refused address is answered
 * on the address field, and a rate limit from the pending step is said there. Any other failure reads the settings again,
 * because the server may already have replaced or removed the pending code; the address step then opens with the address
 * filled in and the error shown.
 */
export async function sendCode(ctx: AddressContext, target: string, origin: SendOrigin): Promise<void> {
  const typed = target.trim();
  ctx.setFieldError(null);
  ctx.setNotice(null);
  await ctx.run('send', () => startEmailVerification(typed, emailLanguageOf(ctx.language)), async (result) => {
    if (result.kind === 'ok') {
      ctx.settings.adopt({ settings: result.settings, version: result.version });
      ctx.setAddress(typed);
      ctx.setCode('');
      // A code sent from the pending step is a new code for the same step; say so and keep the focus on the code field.
      if (origin === 'pending') {
        const message: KeyedMessage = { key: 'email.code.sent', params: { address: typed } };
        ctx.setNotice({ message, tone: 'success' });
        ctx.focusCode();
        return;
      }
      ctx.leaveAddressStep();
      ctx.focusCode();
      return;
    }
    if (result.kind === 'unauthenticated') { ctx.onSignedOut(); return; }
    if (result.kind === 'invalidAddress') {
      ctx.setFieldError({ field: 'address', message: 'email.error.invalidAddress' });
      return;
    }
    if (result.kind === 'rateLimited') {
      const message: PlainKey = 'email.error.sendRateLimited';
      if (origin === 'pending') ctx.setNotice({ message, tone: 'error' });
      else ctx.setFieldError({ field: 'address', message });
      return;
    }
    await settleUnknownSend(ctx, typed, result.kind);
  });
}

/** After a send that failed or never answered: re-read, then say what the stored state now is. */
async function settleUnknownSend(ctx: AddressContext, typed: string, kind: string): Promise<void> {
  const fresh = await ctx.settings.reread();
  if (kind === 'emailUnavailable') {
    ctx.setNotice({ message: 'email.unavailable', tone: 'error' });
    return;
  }
  ctx.setAddress(typed);
  ctx.setCode('');
  if (fresh?.settings.pendingVerification) {
    // The earlier code is still the one in use, so the pending step stays and says what happened.
    ctx.leaveAddressStep();
    ctx.setNotice({ message: 'email.error.sendUnknown', tone: 'error' });
    return;
  }
  ctx.enterAddressStep(typed);
  ctx.setFieldError({ field: 'address', message: kind === 'deliveryFailed' ? 'email.error.delivery' : 'email.error.sendUnknown' });
}

/**
 * Confirms the typed code. A wrong code is answered on the code field. When nothing is pending any more, the address step
 * opens with the address that was pending before the re-read, so a reload still fills it in. An unknown outcome (503 or
 * no answer) is checked by reading the settings again, and success is shown only when the new address is confirmed.
 */
export async function confirmCode(ctx: AddressContext, code: string): Promise<void> {
  const pendingAddress = ctx.settings.latest()?.settings.pendingVerification?.address ?? '';
  ctx.setFieldError(null);
  ctx.setNotice(null);
  await ctx.run('confirm', () => confirmEmailAddress(code), async (result) => {
    if (result.kind === 'ok') {
      ctx.settings.adopt({ settings: result.settings, version: result.version });
      ctx.setCode('');
      ctx.setAddress('');
      ctx.leaveAddressStep();
      ctx.setNotice({ message: 'email.address.confirmed', tone: 'success' });
      ctx.focusDestination();
      return;
    }
    if (result.kind === 'unauthenticated') { ctx.onSignedOut(); return; }
    if (result.kind === 'rateLimited') {
      ctx.setFieldError({ field: 'code', message: 'email.error.confirmRateLimited' });
      return;
    }
    const fresh = await ctx.settings.reread();
    if (result.kind === 'invalidCode') {
      settleWrongCode(ctx, fresh, pendingAddress);
      return;
    }
    settleUnknownConfirm(ctx, fresh, pendingAddress);
  });
}

/** Keeps the code step on screen with the error on its field, and puts focus back in the field to correct it. */
function codeStepError(ctx: AddressContext, message: PlainKey): void {
  ctx.setFieldError({ field: 'code', message });
  ctx.focusCode();
}

/** The pending code is gone: the address step opens with the address filled in and says why. */
function settleCodeGone(ctx: AddressContext, pendingAddress: string): void {
  ctx.setCode('');
  ctx.enterAddressStep(pendingAddress);
  ctx.setFieldError({ field: 'address', message: 'email.error.noPending' });
}

function settleWrongCode(ctx: AddressContext, fresh: EmailData | null, pendingAddress: string): void {
  if (!fresh) {
    codeStepError(ctx, 'email.error.confirmFailed');
    return;
  }
  if (fresh.settings.pendingVerification) {
    codeStepError(ctx, 'email.error.invalidCode');
    return;
  }
  settleCodeGone(ctx, pendingAddress);
}

function settleUnknownConfirm(ctx: AddressContext, fresh: EmailData | null, pendingAddress: string): void {
  const confirmed = fresh !== null && pendingAddress !== '' && !fresh.settings.pendingVerification
    && fresh.settings.destination?.address === pendingAddress;
  if (confirmed) {
    ctx.setCode('');
    ctx.setAddress('');
    ctx.leaveAddressStep();
    ctx.setNotice({ message: 'email.address.confirmed', tone: 'success' });
    ctx.focusDestination();
    return;
  }
  if (fresh && !fresh.settings.pendingVerification) {
    settleCodeGone(ctx, pendingAddress);
    return;
  }
  codeStepError(ctx, 'email.error.confirmFailed');
}

/** Sends one test email to the verified destination; the message names the address it went to. */
export async function sendTest(ctx: AddressContext): Promise<void> {
  const destination = ctx.settings.data?.settings.destination?.address ?? '';
  ctx.setFieldError(null);
  ctx.setNotice(null);
  await ctx.run('test', () => sendTestEmail(), async (result) => {
    if (result.kind === 'sent') {
      const message: KeyedMessage = { key: 'email.test.sent', params: { address: destination } };
      ctx.setNotice({ message, tone: 'success' });
      return;
    }
    if (result.kind === 'unauthenticated') { ctx.onSignedOut(); return; }
    if (result.kind === 'noVerifiedAddress' || result.kind === 'emailUnavailable') {
      await ctx.settings.reread();
      ctx.setNotice({
        message: result.kind === 'noVerifiedAddress' ? 'email.error.noDestination' : 'email.unavailable',
        tone: 'error',
      });
      return;
    }
    ctx.setNotice({
      message: result.kind === 'rateLimited' ? 'email.error.testRateLimited' : 'email.test.failed',
      tone: 'error',
    });
  });
}
