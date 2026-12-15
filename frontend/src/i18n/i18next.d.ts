// The single source of i18next's CustomTypeOptions. Hand-maintained: `i18next-cli types` writes only `resources.d.ts`
// (checked by `i18next-cli types --ci`) and creates this file only when it is missing. Its `resources` is the namespace
// map i18next reads, so the English catalog sits under `translation`.
import type Resources from './resources';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: { translation: Resources['en'] };
    keySeparator: false;
    nsSeparator: false;
  }
}
