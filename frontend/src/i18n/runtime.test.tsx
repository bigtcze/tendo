import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectLocale, LOCALE_STORAGE_KEY } from './index';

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

  // Unique coverage: no other test stores an unsupported value. Stored-choice precedence is covered by App.test.tsx
  // ("stored preference wins over browser language").
  it('ignores a stored value that is not a supported locale', () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
    setLanguages(['cs-CZ']);
    expect(detectLocale()).toBe('cs');
  });
});
