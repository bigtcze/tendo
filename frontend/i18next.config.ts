import { defineConfig } from 'i18next-cli';

export default defineConfig({
  locales: ['en', 'cs'],
  extract: {
    input: ['src/**/*.{ts,tsx}'],
    ignore: ['src/**/*.test.{ts,tsx}', 'src/test/**'],
    output: 'src/i18n/locales/{{language}}.json',
    outputFormat: 'json',
    primaryLanguage: 'en',
    secondaryLanguages: ['cs'],
    keySeparator: false,
    nsSeparator: false,
    removeUnusedKeys: false,
    sort: false,
    functions: ['t'],
  },
  lint: {
    // Cross-locale placeholder check: every catalog value must use the same {{variables}} as English, per plural group.
    checkTranslationPlaceholders: 'error',
    // Code-side check: each t() call's params must match the placeholders of the key it reads.
    checkInterpolationParams: true,
  },
});
