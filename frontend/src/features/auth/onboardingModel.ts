import type { PlainKey } from '../../i18n';
import type { SetupField } from './sessionApi';

/** Fields that can be empty on submit. `timezone` always has a value (the detected or chosen zone), so it has no empty error. */
export type EmptyField = Exclude<SetupField, 'timezone'>;

export type FormError =
  | { kind: 'setupCode' }
  | { kind: 'field'; field: SetupField }
  | { kind: 'empty'; field: 'setupCode' | EmptyField }
  /** Self-registration only: the username is taken, so the login field is the one to change. */
  | { kind: 'loginTaken' }
  /** Self-registration only: the installation no longer accepts new accounts. */
  | { kind: 'registrationClosed' }
  | { kind: 'setupDisabled' | 'rateLimited' | 'unavailable' };

export type FocusTarget = 'setupCode' | SetupField;

export const fieldIds: Record<FocusTarget, string> = {
  setupCode: 'setup-code',
  householdName: 'household-name',
  login: 'onboarding-login',
  password: 'onboarding-password',
  timezone: 'onboarding-timezone',
};

const fieldErrorKeys: Record<SetupField, PlainKey> = {
  householdName: 'onboarding.error.householdName',
  login: 'onboarding.error.login',
  password: 'onboarding.error.password',
  timezone: 'onboarding.error.timezone',
};

const emptyFieldKeys: Record<EmptyField, PlainKey> = {
  householdName: 'onboarding.error.householdNameEmpty',
  login: 'onboarding.error.loginEmpty',
  password: 'onboarding.error.passwordEmpty',
};

export function errorKey(error: FormError): PlainKey {
  switch (error.kind) {
    case 'setupCode': return 'onboarding.error.setupCode';
    case 'field': return fieldErrorKeys[error.field];
    case 'empty':
      return error.field === 'setupCode' ? 'onboarding.error.setupCodeEmpty' : emptyFieldKeys[error.field];
    case 'loginTaken': return 'invite.error.loginTaken';
    case 'registrationClosed': return 'registration.error.closed';
    case 'setupDisabled': return 'onboarding.error.setupDisabled';
    case 'rateLimited': return 'onboarding.error.rateLimited';
    case 'unavailable': return 'onboarding.error.unavailable';
  }
}

export function errorTarget(error: FormError): FocusTarget | null {
  if (error.kind === 'setupCode') return 'setupCode';
  if (error.kind === 'field' || error.kind === 'empty') return error.field;
  if (error.kind === 'loginTaken') return 'login';
  return null;
}

export function firstEmptyField(
  setupCode: string,
  householdName: string,
  login: string,
  password: string,
): 'setupCode' | EmptyField | null {
  if (!setupCode.trim()) return 'setupCode';
  if (!householdName.trim()) return 'householdName';
  if (!login) return 'login';
  if (!password) return 'password';
  return null;
}

/**
 * Labels of the fixed platform zone list, per locale. The time-zone field relabels every option on each render of its
 * form, and building an `Intl.DateTimeFormat` per zone on every keystroke elsewhere in the form costs tens of
 * milliseconds. Callers pass only zones offered by `timezoneOptions` (or the detected zone), so the set is bounded by
 * the supported zones times the two app locales.
 */
const timezoneLabels = new Map<string, string>();

export function formatTimezoneLabel(timeZone: string, locale: string): string {
  const key = `${locale}\u0000${timeZone}`;
  let label = timezoneLabels.get(key);
  if (label === undefined) {
    label = buildTimezoneLabel(timeZone, locale);
    timezoneLabels.set(key, label);
  }
  return label;
}

function buildTimezoneLabel(timeZone: string, locale: string): string {
  const place = timeZone.split('/').at(-1)?.replaceAll('_', ' ') ?? timeZone;
  const city = place.replace(/\b\p{L}/gu, (letter) => letter.toLocaleUpperCase(locale));
  try {
    const zoneName = new Intl.DateTimeFormat(locale, {
      timeZone,
      timeZoneName: 'longGeneric',
    }).formatToParts(new Date('2026-01-15T12:00:00Z')).find((part) => part.type === 'timeZoneName')?.value;
    return zoneName ? `${city} · ${zoneName}` : city;
  } catch {
    return city;
  }
}

export function detectTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function supportedZones(): string[] {
  try {
    const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
    return intl.supportedValuesOf?.('timeZone') ?? [];
  } catch {
    return [];
  }
}

export function timezoneOptions(detected: string, supported = supportedZones()): string[] {
  return Array.from(new Set([...supported, 'UTC', detected])).sort((a, b) => a.localeCompare(b));
}
