import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Member } from '../members/membersApi';
import { SubjectTypeIcon } from '../subjects/SubjectTypeIcon';
import type { Subject } from '../subjects/subjectsApi';
import { RepeatIcon } from './HomeIcons';
import type { Item } from './itemsApi';
import { responsibilityText } from './rowResponsibility';

// The metadata line Home and All items share: one unit per fact, each led by a decorative middle dot in a fixed box,
// so a unit wraps as a whole and no dot is left dangling. The line shifts left by one dot box into a clipped parent,
// which hides whichever dot would start a wrapped line. From lg it sits beside the title, aligned to the end.
const META = 'mt-0.5 flex flex-wrap items-center gap-y-1 text-meta leading-snug lg:mt-0 lg:justify-end';

function MetaUnit({ children }: { children: ReactNode }) {
  // The space after each unit is the word boundary a copy or a screen reader needs ("Anna · Since Jan 2"). The
  // line is flex, which drops whitespace-only text between items, so the space sits inside the unit, after its
  // content; a trailing space in a flex item adds no visible width. The dot stays hidden from assistive technology.
  return <span data-item-meta-unit className="inline-flex min-w-0 max-w-full items-center">
    <span aria-hidden="true" data-item-separator className="w-4 shrink-0 select-none text-center text-muted">·</span>
    {children}{' '}
  </span>;
}

/**
 * The one metadata line of a Home or All items row, in the order a person reads it: the date or state first, then
 * the subject, who looks after it. A repeating item's glyph is never a unit of its own: it sits inside the date unit
 * right after the date, or inside the subject unit when the row has no date, so it cannot wrap onto a line alone.
 */
export function ItemRowMeta({ item, subject, subjectName, members, membersLoaded, userId, date }: {
  item: Item; subject: Subject | undefined; subjectName: string; members: Member[]; membersLoaded: boolean; userId: string;
  /** The date or state fact, already rendered by the caller (Home and All items word it differently), or null. */
  date: ReactNode | null;
}) {
  const { t } = useTranslation();
  const responsible = responsibilityText({ item, subject, members, membersLoaded, userId, t });
  const kind = subject?.type ?? 'custom';
  // The glyph carries its own gap, so it sits one step after the fact it belongs to inside the same unit.
  const repeat = item.recurrence ? <span data-item-repeat role="img" aria-label={t('itemDetail.fact.repeat')}
    title={t('itemDetail.fact.repeat')} className="ml-1 inline-flex shrink-0 text-muted">
    <RepeatIcon className="size-3.5" />
  </span> : null;
  // The icon is the SVG itself (hidden from assistive technology by its frame): one element fewer per row.
  const subjectFact = <span data-subject-pill className="inline-flex min-w-0 max-w-full items-center gap-1 font-medium text-ink [overflow-wrap:anywhere]">
    <SubjectTypeIcon type={kind} data-subject-icon={kind} className="size-3.5 shrink-0 text-muted" />
    {subjectName}
  </span>;
  return <div className="min-w-0 overflow-hidden lg:max-w-[60%] lg:shrink-0">
    <div data-item-meta className={`-ml-4 ${META}`}>
      {date ? <MetaUnit>{date}{repeat}</MetaUnit> : null}
      <MetaUnit>{subjectFact}{date ? null : repeat}</MetaUnit>
      {responsible ? <MetaUnit><span data-item-responsible className="min-w-0 text-muted [overflow-wrap:anywhere]">{responsible}</span></MetaUnit> : null}
    </div>
  </div>;
}
