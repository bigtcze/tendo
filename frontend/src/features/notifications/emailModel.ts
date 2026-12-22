import type { KeyedMessage, PlainKey } from '../../i18n';
import type { EmailLanguage, EmailSettings } from './notificationsApi';

/** The settings as the server last stored them, with the version a save has to name. */
export type EmailData = { settings: EmailSettings; version: string };

/** What the section says after an action: a plain key, or a key with its values; a success or a refusal to act on. */
export type EmailNotice = { message: KeyedMessage | PlainKey; tone: 'success' | 'error' };
/** The section owns one notice, so a settings message and an address message never show together. */
export type NoticeSetter = (notice: EmailNotice | null) => void;

/**
 * Emails follow the interface language. The server learns it only from a save, so this is what a save sends and what
 * the interface compares the stored language with.
 */
export function emailLanguageOf(locale: string): EmailLanguage {
  return locale === 'cs' ? 'cs' : 'en';
}

const LANGUAGE_LINE: Record<EmailLanguage, PlainKey> = { en: 'email.language.en', cs: 'email.language.cs' };

/** The one line that says which language emails use, read from the stored value and never from the interface. */
export function languageLine(language: EmailLanguage): PlainKey {
  return LANGUAGE_LINE[language];
}

/** The time a code stops working, in the device's own zone, written the way people read a clock. */
export function formatExpiry(value: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(new Date(value));
}
