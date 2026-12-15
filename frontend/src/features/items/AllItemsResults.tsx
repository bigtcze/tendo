import type { ReactNode, RefObject } from 'react';
import { useLocation } from 'react-router';
import { NavLink } from '../../app/NavLink';
import { Button } from '../../components/ui/button';
import { EmptyState } from '../../components/ui/empty-state';
import { type Translate } from '../../i18n';
import { useTranslation } from 'react-i18next';
import type { Member } from '../members/membersApi';
import type { Subject } from '../subjects/subjectsApi';
import { formatDate, formatRelativeAttention } from './formatDate';
import { ItemRowMeta } from './ItemRowMeta';
import { ItemStateIcon, itemState, itemStateLabel, itemStateTone } from './itemStateTone';
import type { Item } from './itemsApi';
import type { PageState } from './allItemsPageState';
import { countFor, hasFilters, type Context } from './allItemsUrl';
import type { AllItemsActions } from './useAllItems';

// The title link is its own 44 px pointer target, with no negative margin or vertical padding, so the row box always
// encloses it and no target spills into a neighbouring row. Below lg the row has 8 px top and bottom padding around
// the stacked title and metadata. From lg the row is one line: the 44 px target with 4 px of air above and below,
// and the title and metadata centred on it. The focus outline is drawn inside the target box (-2px offset) so it
// never paints over the row divider.
const titleLink = 'relative z-10 flex min-h-11 max-w-full items-center rounded-lg [overflow-wrap:anywhere] '
  + 'text-row-title font-semibold text-ink hover:text-accent '
  + 'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus lg:min-w-0 lg:flex-1';

export type ResultsView = 'hidden' | 'none' | 'noMatch' | 'rows';

/** Which settled result to show; nothing while loading, after an error, or while rows belong to another context. */
export function resultsView(context: Context, page: PageState, query: string): ResultsView {
  if (page.loading || page.error || page.loadedQuery !== query || !page.summary) return 'hidden';
  if (page.items.length) return 'rows';
  return page.summary.total === 0 && !hasFilters(context) ? 'none' : 'noMatch';
}

/** "Items 26–50 of 80" when the page position is known; after a reload on a later page the earlier cursors are gone, so only the count. */
export function rangeLabel(context: Context, stack: string[], page: PageState, t: Translate): string {
  const count = page.summary ? countFor(context.status, page.summary) : 0;
  if (context.cursor && stack[0] !== '') return t('items.group.count', { count });
  const offset = context.cursor ? stack.length * 25 : 0;
  return t('allItems.range', { from: String(offset + 1), to: String(offset + page.items.length), total: String(count) });
}

/** WCAG 4.1.3: one persistent polite region reports each settled outcome while focus stays on the control. */
export function outcomeText(view: ResultsView, context: Context, stack: string[], page: PageState, t: Translate): string {
  if (page.error) return t('app.error.body');
  if (view === 'none') return t('allItems.none');
  if (view === 'noMatch') return t('allItems.noMatch');
  return view === 'rows' ? rangeLabel(context, stack, page, t) : '';
}

/**
 * The state-and-date fact of an All items row, always led by its state icon so colour never carries the state alone.
 * An open upcoming item says only its relative date: its calendar icon and tone already name it as upcoming. Every
 * other live state names itself before the relative date. Done and archived rows keep the state wording with the
 * medium attention date. Returns null when there is neither a state word nor a date to show.
 */
function stateFact(item: Item, evaluatedOn: string, locale: string, t: Translate): ReactNode {
  const state = itemState(item);
  const finished = item.done || item.archived;
  const date = item.attentionOn
    ? finished ? t('items.rowAttentionDate', { date: formatDate(item.attentionOn, locale) }) : formatRelativeAttention(item.attentionOn, evaluatedOn, locale, t, state === 'needs')
    : null;
  const label = state === 'upcoming' ? null : t(itemStateLabel(item));
  const text = [label, date].filter(Boolean).join(' · ');
  if (!text) return null;
  return <span data-item-state data-item-state-kind={state}
    className={`inline-flex min-w-0 items-center gap-1.5 font-semibold ${itemStateTone[state].text}`}>
    <ItemStateIcon state={state} className="size-4 shrink-0" />
    <span className="[overflow-wrap:anywhere]">{text}</span>
  </span>;
}

/** The title link and the shared metadata line; the line's order and wording are the same as Home's. */
function ItemRow({ item, subject, evaluatedOn, members, membersLoaded, userId, onOpenItem }: {
  item: Item; subject: Subject | undefined; evaluatedOn: string; members: Member[]; membersLoaded: boolean; userId: string;
  onOpenItem: (itemId: string, returnTo: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const { search } = useLocation();
  return <li data-item-id={item.id} className="px-4 py-2 lg:flex lg:items-center lg:gap-x-4 lg:py-1">
    <NavLink href={`/items/${encodeURIComponent(item.id)}`} onNavigate={() => onOpenItem(item.id, `/items${search}`)}
      className={titleLink}>{item.title}</NavLink>
    <ItemRowMeta item={item} subject={subject} subjectName={subject?.name ?? t('items.subject.unknown')} members={members}
      membersLoaded={membersLoaded} userId={userId} date={stateFact(item, evaluatedOn, locale, t)} />
  </li>;
}

type PagerProps = { context: Context; cursors: string[]; nextCursor: string | null; goToCursor: AllItemsActions['goToCursor'] };

function Pager({ context, cursors, nextCursor, goToCursor }: PagerProps) {
  const { t } = useTranslation();
  const previous = () => {
    const prior = [...cursors];
    const cursor = prior.pop();
    goToCursor(cursor || undefined, prior);
  };
  // '' marks the first page (no cursor) so Previous and the range line stay truthful from page 2 on.
  const next = () => goToCursor(nextCursor ?? undefined, [...cursors, context.cursor ?? '']);
  return <nav aria-label={t('allItems.pages')} className="flex flex-wrap items-center justify-between gap-2">
    {context.cursor ? <Button data-all-items-page type="button" variant="quiet" onClick={previous}>
      {cursors.length ? t('allItems.previous') : t('allItems.first')}
    </Button> : null}
    {nextCursor ? <Button data-all-items-page type="button" variant="quiet" onClick={next}>{t('allItems.next')}</Button> : null}
  </nav>;
}

export function AllItemsResults({ view, context, cursors, page, subjects, members, membersLoaded, userId, actions, resultRef, onOpenItem }: {
  view: ResultsView; context: Context; cursors: string[]; page: PageState; subjects: Map<string, Subject>;
  members: Member[]; membersLoaded: boolean; userId: string; actions: AllItemsActions;
  resultRef: RefObject<HTMLElement | null>; onOpenItem: (itemId: string, returnTo: string) => void;
}) {
  const { t } = useTranslation();
  // Add item sits on the title line above; the empty list points at it, like the empty Home.
  if (view === 'none') return <EmptyState title={t('allItems.none')}>{t('home.empty.addHint')}</EmptyState>;
  if (view === 'noMatch') return <EmptyState title={t('allItems.noMatch')} action={
    // Secondary, like Retry under a failed load: its edge lines up with the message above, where a quiet button's
    // padded label would float inset with no visible edge.
    (hasFilters(context) || context.status !== 'active') ? <Button data-all-items-clear type="button" variant="secondary"
      onClick={actions.clearFilters}>{t('allItems.clear')}</Button> : null
  } />;
  // Rows only exist with a settled summary (resultsView), and its evaluatedOn is the server's business day for them.
  if (view !== 'rows' || !page.summary) return null;
  const { evaluatedOn } = page.summary;
  const range = rangeLabel(context, cursors, page, t);
  return <section ref={resultRef} tabIndex={-1} aria-label={t('allItems.results')} className="min-w-0 space-y-3 outline-none">
    <h2 className="text-row-title font-semibold text-ink">{range}</h2>
    <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-raised">
      {page.items.map((item) =>
        <ItemRow key={item.id} item={item} subject={subjects.get(item.subjectId)}
          evaluatedOn={evaluatedOn} members={members} membersLoaded={membersLoaded} userId={userId} onOpenItem={onOpenItem} />)}
    </ul>
    <Pager context={context} cursors={cursors} nextCursor={page.nextCursor} goToCursor={actions.goToCursor} />
  </section>;
}
