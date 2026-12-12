import type { ReactNode } from 'react';
import type { Translate } from '../../i18n';
import type { Item } from './itemsApi';
import { formatDate } from './formatDate';
import { intervalWords } from './repeatSummary';

/**
 * One fact. Below lg it is a row with the term beside its value, separated by a hairline. From lg the short facts are
 * compact columns: the term sits above its value and carries no hairline of its own, so an odd count never leaves a
 * lone half-width rule.
 */
function Fact({ name, term, wide, children }: { name: string; term: string; wide?: boolean; children: ReactNode }) {
  return <div data-item-fact={name} className={`grid gap-x-4 gap-y-1 border-b border-line py-3 last:border-b-0 sm:grid-cols-[9rem_minmax(0,1fr)] ${wide ? 'lg:col-span-full lg:grid-cols-[9rem_minmax(0,1fr)] lg:border-t lg:pt-4' : 'lg:grid-cols-1 lg:border-b-0 lg:py-0'}`}>
    <dt className={`text-meta font-medium text-muted sm:pt-0.5 ${wide ? '' : 'lg:pt-0'}`}>{term}</dt>
    <dd className="min-w-0 break-words text-ink">{children}</dd>
  </div>;
}

/**
 * Read-only item facts in everyday language: a labelled list whose terms carry the labels, so the values stay bare.
 * The short facts share one row from lg as compact columns, and the notes sit full-width below them under a single
 * hairline. The next attention date sits in the header and the completion controls stay with the action band. An
 * item with none of these facts gets no list at all rather than an empty bordered sliver.
 */
export function ItemDetailReadView({ item, t, locale, responsible }: { item: Item; t: Translate; locale: string; responsible: string | null }) {
  const lastDone = item.lastCompletedOn ? formatDate(item.lastCompletedOn, locale) : null;
  const recurrence = item.recurrence;
  if (!lastDone && !recurrence && !responsible && !item.notes) return null;
  return <dl data-item-facts className="mt-6 grid border-t border-line lg:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] lg:gap-x-8 lg:border-t-0 lg:pt-0">
    {lastDone ? <Fact name="lastDone" term={t('itemDetail.fact.lastDone')}>{lastDone}</Fact> : null}
    {recurrence ? <Fact name="repeat" term={t('itemDetail.fact.repeat')}>
      <p>{intervalWords(t, recurrence, locale)}</p>
      <p className="mt-1 text-small text-muted">{t(recurrence.mode === 'after_completion' ? 'itemDetail.repeat.fluid' : 'itemDetail.repeat.fixed')}</p>
    </Fact> : null}
    {responsible ? <Fact name="responsible" term={t('itemDetail.fact.responsible')}>{responsible}</Fact> : null}
    {item.notes ? <Fact name="notes" term={t('items.notes')} wide>
      <p className="whitespace-pre-wrap break-words">{item.notes}</p>
    </Fact> : null}
  </dl>;
}
