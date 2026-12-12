import type { Translate } from '../../i18n';

function dateParts(value: string): { year: number; month: number; day: number } {
  const [year, month, day] = value.split('-').map(Number);
  return { year, month, day };
}

function dateValue({ year, month, day }: ReturnType<typeof dateParts>): Date {
  return new Date(Date.UTC(year, month - 1, day));
}

const MS_PER_DAY = 86_400_000;
/** Within this many calendar days either side of the business day, a date reads as today, tomorrow, 3 days ago… */
const RELATIVE_DAYS = 6;

/**
 * Joins the parts of a formatted date with U+00A0 so the date can never break across two lines inside a
 * sentence or a list row ("14 May 2026", "14. 5. 2026", "May 10"). The words around it still wrap normally,
 * and assistive technology reads the same text: the no-break space is whitespace, not punctuation.
 */
export function nonBreaking(value: string): string {
  return value.replace(/\s/g, '\u00a0');
}

export function formatDate(value: string, locale: string): string {
  return nonBreaking(new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(dateValue(dateParts(value))));
}

/** Omits a redundant year only when both dates fall in the same calendar year. */
export function formatAttentionDate(value: string, evaluatedOn: string, locale: string): string {
  const date = dateParts(value);
  const reference = dateParts(evaluatedOn);
  const options: Intl.DateTimeFormatOptions = date.year === reference.year
    ? { month: 'short', day: 'numeric' }
    : { dateStyle: 'medium' };
  return nonBreaking(new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(dateValue(date)));
}

/** Calendar days from the server's business day to the attention date; both are UTC dates, so no clock or zone moves it. */
function dayDifference(value: string, evaluatedOn: string): number {
  return Math.round((dateValue(dateParts(value)).getTime() - dateValue(dateParts(evaluatedOn)).getTime()) / MS_PER_DAY);
}

/**
 * The attention date as a person says it. Within six days either side of the business day it is a natural phrase
 * ("Today", "Tomorrow", "In 3 days", "2 days ago"), capitalised because it may start a row. An older date reads
 * "Since {date}" and a later one is the bare date, which the calendar icon already marks as a date.
 */
export function formatRelativeAttention(value: string, evaluatedOn: string, locale: string, t: Translate): string {
  const days = dayDifference(value, evaluatedOn);
  if (Math.abs(days) <= RELATIVE_DAYS) {
    const phrase = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(days, 'day');
    return nonBreaking(phrase.charAt(0).toLocaleUpperCase(locale) + phrase.slice(1));
  }
  if (days > RELATIVE_DAYS) return formatAttentionDate(value, evaluatedOn, locale);
  return nonBreaking(t('items.needsSinceCompact', { date: formatAttentionDate(value, evaluatedOn, locale) }));
}
