import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useTranslation } from 'react-i18next';
import { createI18n, detectLocale, I18nProvider, LOCALE_STORAGE_KEY } from './index';

function setLanguages(languages: readonly string[]) {
  Object.defineProperty(navigator, 'languages', { configurable: true, value: languages });
  Object.defineProperty(navigator, 'language', { configurable: true, value: languages[0] });
}

describe('locale detection', () => {
  const originalLanguages = navigator.languages;
  const originalLanguage = navigator.language;

  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'languages', { configurable: true, value: originalLanguages });
    Object.defineProperty(navigator, 'language', { configurable: true, value: originalLanguage });
    localStorage.clear();
  });

  it('prefers a stored choice over the browser languages', () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'en');
    setLanguages(['cs-CZ']);
    expect(detectLocale()).toBe('en');
  });

  it('ignores a stored value that is not a supported locale', () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
    setLanguages(['cs-CZ']);
    expect(detectLocale()).toBe('cs');
  });

  it('uses Czech when the first browser language is Czech', () => {
    setLanguages(['cs-CZ', 'en-US']);
    expect(detectLocale()).toBe('cs');
  });

  it('uses Czech when a Czech language appears among the browser languages', () => {
    setLanguages(['de-DE', 'cs']);
    expect(detectLocale()).toBe('cs');
  });

  it('falls back to English for other browser languages', () => {
    setLanguages(['de-DE', 'fr-FR']);
    expect(detectLocale()).toBe('en');
  });
});

describe('language changes', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.lang = '';
  });

  afterEach(() => {
    localStorage.clear();
    document.documentElement.lang = '';
  });

  function Probe() {
    const { t, i18n } = useTranslation();
    return <p>{`${i18n.language}: ${t('header.menu', { login: 'anna' })}`}</p>;
  }

  it('sets html lang on the first render', () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'cs');
    render(<I18nProvider><Probe /></I18nProvider>);
    expect(document.documentElement.lang).toBe('cs');
  });

  it('updates html lang and the stored choice when the language changes through i18n', async () => {
    render(<I18nProvider><Switcher /></I18nProvider>);
    expect(document.documentElement.lang).toBe(detectLocale());

    await act(async () => { screen.getByRole('button', { name: 'to cs' }).click(); });
    expect(document.documentElement.lang).toBe('cs');
    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('cs');
  });
});

function Switcher() {
  const { i18n } = useTranslation();
  return <button type="button" onClick={() => void i18n.changeLanguage('cs')}>to cs</button>;
}

describe('plural output through t', () => {
  it.each([
    { locale: 'en', count: 1, expected: '1 item' },
    { locale: 'en', count: 2, expected: '2 items' },
    { locale: 'en', count: 5, expected: '5 items' },
    { locale: 'cs', count: 1, expected: '1 položka' },
    { locale: 'cs', count: 2, expected: '2 položky' },
    { locale: 'cs', count: 5, expected: '5 položek' },
  ] as const)('$locale renders the form for count $count', ({ locale, count, expected }) => {
    const instance = createI18n(locale);
    expect(instance.t('items.group.count', { count })).toBe(expected);
  });

  it('returns the key itself for an unknown key, so a missing translation is visible rather than blank', () => {
    const instance = createI18n('en');
    // An unknown key is a type error, so the runtime fallback is reached through the untyped entry point on purpose.
    const untyped = instance.t as unknown as (key: string) => string;
    expect(untyped('no.such.key')).toBe('no.such.key');
  });
});
