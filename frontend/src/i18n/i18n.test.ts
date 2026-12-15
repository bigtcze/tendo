import { describe, expect, it } from 'vitest';
import cs from './locales/cs.json' with { type: 'json' };
import en from './locales/en.json' with { type: 'json' };

type Catalog = Record<string, string>;
const english: Catalog = en;
const czech: Catalog = cs;

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

/** Splits a key into its base and plural form, when it carries an i18next plural suffix. */
function splitPlural(key: string): { base: string; form: string | null } {
  const match = PLURAL_SUFFIX.exec(key);
  return match ? { base: key.slice(0, match.index), form: match[1] } : { base: key, form: null };
}

const baseKeys = (catalog: Catalog) => [...new Set(Object.keys(catalog).map((key) => splitPlural(key).base))].sort();

describe('locale catalogs', () => {
  it('Czech and English define the same base keys', () => {
    expect(baseKeys(czech)).toEqual(baseKeys(english));
  });

  it.each([
    { locale: 'en', catalog: english },
    { locale: 'cs', catalog: czech },
  ])('$locale has every plural form its CLDR categories require, and no others', ({ locale, catalog }) => {
    const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
    for (const base of baseKeys(english)) {
      const isPlural = Object.hasOwn(english, `${base}_one`);
      if (!isPlural) {
        expect(Object.hasOwn(catalog, base), base).toBe(true);
        continue;
      }
      for (const category of categories) {
        expect(Object.hasOwn(catalog, `${base}_${category}`), `${locale} ${base}_${category}`).toBe(true);
      }
      const forms = Object.keys(catalog).filter((key) => splitPlural(key).base === base).map((key) => splitPlural(key).form);
      expect(forms.sort(), `${locale} ${base}`).toEqual([...categories].sort());
    }
  });

  it('Czech has the few and many forms and English has no few form', () => {
    expect(new Intl.PluralRules('cs').resolvedOptions().pluralCategories).toEqual(expect.arrayContaining(['few', 'many']));
    expect(new Intl.PluralRules('en').resolvedOptions().pluralCategories).toEqual(['one', 'other']);
    expect(Object.keys(english).filter((key) => key.endsWith('_few'))).toEqual([]);
  });

  it.each([
    { locale: 'en', unit: 'month', count: 1, expected: 'month' },
    { locale: 'en', unit: 'month', count: 2, expected: 'months' },
    { locale: 'cs', unit: 'month', count: 1, expected: 'měsíc' },
    { locale: 'cs', unit: 'month', count: 2, expected: 'měsíce' },
    { locale: 'cs', unit: 'month', count: 5, expected: 'měsíců' },
  ])('plural forms give natural $locale unit words for $count $unit', ({ locale, unit, count, expected }) => {
    const category = new Intl.PluralRules(locale).select(count);
    const catalog = locale === 'cs' ? czech : english;
    expect(catalog[`items.unitWord.${unit}_${category}`]).toBe(expected);
  });

  it('uses warm, concrete examples and natural repeat copy', () => {
    expect(english['items.title.placeholder']).toContain('Check');
    expect(czech['items.title.placeholder']).toContain('Zkontrolovat');
    // Fixed cadence keeps the planned dates (a late finish moves to the next planned date, possibly several intervals on,
    // so it must not promise "one interval after the planned date"); after-completion counts one interval from the finish.
    expect(english['items.repeatExample.fixed']).toContain('planned dates');
    expect(english['items.repeatExample.fixed']).toContain('finish late, the next one is the next planned date');
    expect(czech['items.repeatExample.fixed']).toContain('plánovaných termínech');
    expect(czech['items.repeatExample.fixed']).toContain('dokončíte později, další bude v nejbližším plánovaném termínu');
    for (const catalog of [english, czech]) expect(catalog['items.repeatExample.fixed']).not.toContain('{{interval}}');
    expect(english['items.repeatExample.after']).toContain('{{interval}} after the day you finish');
    expect(czech['items.repeatExample.after']).toContain('za {{interval}} ode dne, kdy ji dokončíte');
  });

  it('keeps internal and technical vocabulary out of user-facing copy', () => {
    const jargon = /\b(etag|tenant|fluid|api|workflow|cursor|idempotenc\w*|recurrence|payload|http|uuid|sla)\b|overdue|po termínu|zpožděn/i;
    for (const [key, value] of [...Object.entries(english), ...Object.entries(czech)]) {
      expect(value, key).not.toMatch(jargon);
    }
  });

  it('never sends the person to server files or settings names', () => {
    // The person setting up a household may not run the server; server file and variable names belong in the admin
    // docs, never in the app (UX "Language": human wording only).
    const serverInternals = /(?<![\w.])\.env\b|\bTENDO_[A-Z_]+|\benvironment variable|proměnn\p{L}* prostředí/iu;
    for (const [key, value] of [...Object.entries(english), ...Object.entries(czech)]) {
      expect(value, key).not.toMatch(serverInternals);
    }
  });

  it('names the setup code in its errors the way its field label does', () => {
    // A second name for the same code ("instalační kód" next to the "Jednorázový kód …" label) reads as a different
    // code the person was never given.
    const keys = ['onboarding.error.setupCodeEmpty', 'onboarding.error.setupCode'];
    for (const key of keys) {
      expect(english[key], key).toMatch(/\bsetup code\b/i);
      expect(czech[key], key).toMatch(/(?<!\p{L})jednorázový kód(?!\p{L})/iu);
    }
    for (const [key, value] of Object.entries(czech)) expect(value, key).not.toMatch(/instalačn\p{L}*\s+kód/iu);
  });

  it('never blames the person’s connection for a failure Tendo cannot attribute to it', () => {
    // A failed request is as often a server error (5xx) as a lost network, and the client cannot tell which, so
    // failure copy asks to try again instead of sending the person to check a connection that may be fine.
    const blamesConnection = /check your connection|connection and try|zkontrolujte připojení/i;
    for (const [key, value] of [...Object.entries(english), ...Object.entries(czech)]) {
      expect(value, key).not.toMatch(blamesConnection);
    }
  });

  it('has no empty translations', () => {
    for (const [key, value] of [...Object.entries(english), ...Object.entries(czech)]) {
      expect(value.trim(), key).not.toBe('');
    }
  });

  it('keeps interpolation variables in sync between locales', () => {
    // i18next reads `{{name}}`; a variable one locale drops or renames breaks its sentence at runtime.
    const variables = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort();
    for (const key of Object.keys(en)) {
      const { base } = splitPlural(key);
      const czechKeys = Object.keys(cs).filter((k) => splitPlural(k).base === base);
      for (const czechKey of czechKeys) {
        expect(variables(czech[czechKey]), czechKey).toEqual(variables(english[key]));
      }
    }
  });
});
