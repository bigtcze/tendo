import { useState, useEffect, type ReactNode } from 'react';
import i18next, { type i18n as I18n, type TFunction } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import cs from './locales/cs.json' with { type: 'json' };
import en from './locales/en.json' with { type: 'json' };

export type Locale = 'en' | 'cs';
/** i18next's plural suffixes; a raw suffixed key is a catalog entry, never a key a caller names. */
type PluralSuffix = '_zero' | '_one' | '_two' | '_few' | '_many' | '_other';
/** Every translation key a caller can name. Plural families are named by their base key, e.g. `items.group.count`. */
export type MessageKey = Exclude<keyof typeof en, `${string}${PluralSuffix}`>;

export const LOCALE_STORAGE_KEY = 'tendo.locale';

export const localeNames: Record<Locale, string> = { en: 'English', cs: 'Čeština' };

/** The translation function `useTranslation` returns, for helpers that receive `t` from a component. */
export type Translate = TFunction;

// Typed keys: a `t` call must name a key of the English catalog (a plural family by its base key).
declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: { translation: typeof en };
    keySeparator: false;
    nsSeparator: false;
  }
}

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
 * Translates a key chosen at runtime, such as a notice's key from its record. The typed `t` overloads cannot accept a
 * union of every catalog key together with a params record, so this helper narrows the signature once. Callers stay
 * typed: the key must be a MessageKey, which tsc checks against the English catalog.
 */
export function translateKey(t: Translate, key: MessageKey, params?: Record<string, string>): string {
  const translate = t as unknown as (key: MessageKey, options?: Record<string, string>) => string;
  return translate(key, params);
}
