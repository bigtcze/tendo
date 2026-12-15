import type { Translate } from '../../i18n';
import type { Recurrence } from './itemsApi';

/** "2 weeks" / "5 let": the count with its plural-aware unit word, chosen by i18next from the `count`. */
export function intervalWords(t: Translate, recurrence: Recurrence): string {
  return `${recurrence.intervalValue} ${unitWord(t, recurrence.intervalValue, recurrence.intervalUnit)}`;
}

/** The interval and the sentence that explains how the next date is chosen, for readers who need both parts. */
export function repeatLabel(recurrence: Recurrence, t: Translate) {
  return {
    interval: intervalWords(t, recurrence),
    mode: t(recurrence.mode === 'after_completion' ? 'itemDetail.repeat.fluid' : 'itemDetail.repeat.fixed'),
  };
}

/**
 * The unit word that agrees with a count ("1 rok", "2 roky", "5 let"). i18next selects the plural form for the locale.
 * Each unit has its own literal call, so i18next-cli lint can check its `count` param against the catalog.
 */
export function unitWord(t: Translate, count: number, unit: Recurrence['intervalUnit']): string {
  switch (unit) {
    case 'day': return t('items.unitWord.day', { count });
    case 'week': return t('items.unitWord.week', { count });
    case 'month': return t('items.unitWord.month', { count });
    case 'year': return t('items.unitWord.year', { count });
  }
}
