import { useTranslation } from 'react-i18next';
import { SegmentedGroup, SegmentedOption } from '../components/ui/segmented';
import { localeNames, type Locale } from '../i18n';

/** `stacked` is for the Account settings row on phones; the signed-out footer keeps the inline form. */
export function LanguageSwitch({ stacked = false }: { stacked?: boolean }) {
  const { t, i18n } = useTranslation();
  return (
    <SegmentedGroup label={t('language.label')} stacked={stacked}>
      {(Object.keys(localeNames) as Locale[]).map((code) => (
        <SegmentedOption key={code} lang={code} stacked={stacked} selected={i18n.language === code} onClick={() => void i18n.changeLanguage(code)}>
          {localeNames[code]}
        </SegmentedOption>
      ))}
    </SegmentedGroup>
  );
}
