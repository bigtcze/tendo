import { useState, useEffect, type ReactNode } from 'react';
import i18next, { type i18n as I18n, type TFunction } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import cs from './locales/cs.json' with { type: 'json' };
import en from './locales/en.json' with { type: 'json' };
import type Resources from './resources';

export type Locale = 'en' | 'cs';
/** i18next's plural suffixes; a raw suffixed key is a catalog entry, never a key a caller names. */
type PluralSuffix = '_zero' | '_one' | '_two' | '_few' | '_many' | '_other';
/** Every translation key a caller can name. Plural families are named by their base key, e.g. `items.group.count`. */
export type MessageKey = Exclude<keyof Resources['en'], `${string}${PluralSuffix}`>;
/** The English text of a key, as the generated literal type holds it (`'{{login}} was removed.'`). A plural family is
 * named by its base key, so its text is its `_other` form: every form names the same variables, which the Vitest sync
 * test already requires. */
type EnglishText<K extends MessageKey> = K extends keyof Resources['en'] ? Resources['en'][K] : Resources['en'][`${K}_other` & keyof Resources['en']];
type Placeholders<S> = S extends `${string}{{${infer Name}}}${infer Rest}` ? Name | Placeholders<Rest> : never;
/**
 * The keys whose English text has no `{{…}}` placeholder, so a caller may name them with no params. A label, status or
 * failure map holds only these; a key with values is typed through `KeyedMessage` or a narrower union instead.
 */
export type PlainKey = { [K in MessageKey]: [Placeholders<EnglishText<K>>] extends [never] ? K : never }[MessageKey];
/** The values a key's placeholders need, by name. Exported for `Fill`, which takes a key and its values together. */
export type ValuesFor<K extends MessageKey> = { [P in Placeholders<EnglishText<K>>]: string };
/**
 * One message a caller can show: a catalog key and its values, checked per key. A key with placeholders requires them by
 * name; a key without placeholders takes none. Every notice record and `Fill` value uses this type.
 */
export type KeyedMessage = {
  [K in MessageKey]: [Placeholders<EnglishText<K>>] extends [never] ? { key: K; params?: undefined } : { key: K; params: ValuesFor<K> };
}[MessageKey];

export const LOCALE_STORAGE_KEY = 'tendo.locale';

export const localeNames: Record<Locale, string> = { en: 'English', cs: 'Čeština' };

/** The translation function `useTranslation` returns, for helpers that receive `t` from a component. */
export type Translate = TFunction;

export function detectLocale(): Locale {
  try {
    const stored = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (stored === 'en' || stored === 'cs') return stored;
  } catch {
    // Storage may be unavailable; fall back to browser languages.
  }
  const languages = navigator.languages?.length ? navigator.languages : [navigator.language];
  return languages.some((l) => l?.toLowerCase().startsWith('cs')) ? 'cs' : 'en';
}

/**
 * A fresh instance per provider, so each test and the app start from their own detected locale. Resources are bundled and
 * loaded synchronously, so the first render already has text. Keys are flat and not split on `.` or `:`, and React escapes
 * interpolated values, so i18next does not escape them a second time.
 */
export function createI18n(locale: Locale = detectLocale()): I18n {
  const instance = i18next.createInstance();
  void instance.use(initReactI18next).init({
    lng: locale,
    fallbackLng: 'en',
    supportedLngs: ['en', 'cs'],
    resources: { en: { translation: en }, cs: { translation: cs } },
    keySeparator: false,
    nsSeparator: false,
    interpolation: { escapeValue: false },
    initAsync: false,
  });
  return instance;
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [instance] = useState(() => createI18n());
  useEffect(() => {
    document.documentElement.lang = instance.language;
    const onChange = (language: string) => {
      document.documentElement.lang = language;
      try {
        localStorage.setItem(LOCALE_STORAGE_KEY, language);
      } catch {
        // Preference simply won't persist.
      }
    };
    instance.on('languageChanged', onChange);
    return () => { instance.off('languageChanged', onChange); };
  }, [instance]);
  return <I18nextProvider i18n={instance}>{children}</I18nextProvider>;
}

/**
 * The one place `t` is called with a key that is only a union at runtime. `t`'s overloads cannot take a union of keys, so
 * the cast is here, and each caller's key and values are checked by its own parameter type.
 */
function callT(t: Translate, key: string, options?: Record<string, string>): string {
  // Justified cast: `t`'s overloads cannot accept a runtime key union; the callers' parameter types check key and values.
  const translate = t as unknown as (key: string, options?: Record<string, string>) => string;
  return translate(key, options);
}

/** Translates a message chosen at runtime: a plain key, or a key with its params (checked per key by `KeyedMessage`). */
export function translateKey(t: Translate, message: KeyedMessage | PlainKey): string {
  return typeof message === 'string' ? callT(t, message) : callT(t, message.key, message.params);
}

/** Translates a key with its values as markers, for `Fill`. `Fill`'s signature checks the key and its values. */
export function translateMarked<K extends MessageKey>(t: Translate, key: K, values: Record<string, string>): string {
  return callT(t, key, values);
}
