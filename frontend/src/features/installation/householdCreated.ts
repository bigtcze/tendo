/**
 * A household's creation day as the installation screens show it. The list's date column and the household page's
 * "Created …" line both use this one formatter, so the day reads the same wherever it appears.
 */
export function formatHouseholdCreated(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso));
}
