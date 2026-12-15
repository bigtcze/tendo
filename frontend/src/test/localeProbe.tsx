import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { Locale } from '../i18n';

export type LocaleSetter = (locale: Locale) => void;
export type LocaleSetterRef = { current: LocaleSetter | null };

/**
 * Test-only bridge to the real language switch. It calls the same `i18n.changeLanguage` the language switch uses, so a
 * test can prove that an in-place locale change preserves screen state. It adds no product control.
 */
export function LocaleProbe({ setterRef }: { setterRef: LocaleSetterRef }) {
  const { i18n } = useTranslation();
  useEffect(() => {
    setterRef.current = (locale) => { void i18n.changeLanguage(locale); };
  }, [i18n, setterRef]);
  return null;
}
