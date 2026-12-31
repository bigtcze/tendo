import { NavLink } from '../../app/NavLink';
import { type Translate } from '../../i18n';
import { useTranslation } from 'react-i18next';
import type { Member } from '../members/membersApi';
import type { Subject } from '../subjects/subjectsApi';
import { formatRelativeAttention } from './formatDate';
import { AlertIcon, CalendarIcon, CheckIcon } from './HomeIcons';
import { ItemRowMeta } from './ItemRowMeta';
import type { Item, ItemGroup } from './itemsApi';

// One reading line per row: the completion control in its own column (at least 44 px each way), then the title and
// a single quiet metadata line. Nothing is aligned into columns, so long Czech names and dates wrap instead of
// clipping and a 320 px screen keeps the same order as a wide one. From lg the metadata sits beside the title.
//
// The link's own box is the text block, but its stretched pseudo-element covers the whole row: the row — not a
// minimum height on the title — is the target, so a two-line row stays as short as its content honestly needs.
const ROW_LINK = 'block rounded text-row-title font-semibold text-ink transition-colors hover:text-accent '
  + 'after:absolute after:inset-0 after:rounded '
  + 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';
// Above the stretched row link, so the completion box keeps its own clicks and its own focus ring. The action is
// always named in words: below lg the check circle carries "Done" under it (a 56 px wide, 44 px+ tall column, like
// the phone tabs); from lg the row has the room for one outlined pill with the check and the word side by side.
const DONE = 'group relative z-10 flex w-14 min-h-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg text-muted '
  + 'transition-colors enabled:hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 '
  + 'focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-60 '
  + 'lg:w-auto lg:flex-row lg:gap-2 lg:rounded-full lg:border-[1.5px] lg:border-field lg:bg-raised lg:px-3 '
  + 'lg:enabled:hover:border-accent';
// The check's own outer <svg> draws the phone circle (border and padding apply to an outer svg box), so the row keeps
// its element count; from lg the pill's border takes over and the check is a plain 16 px glyph.
const DONE_MARK = 'size-9 rounded-full border-[1.5px] border-field bg-raised p-2.5 transition-colors '
  + 'group-enabled:group-hover:border-accent lg:size-4 lg:rounded-none lg:border-0 lg:bg-transparent lg:p-0';
const DONE_WORD = 'max-w-full text-micro font-medium [overflow-wrap:anywhere] max-lg:leading-tight lg:text-small';

type Props = {
  item: Item;
  group: ItemGroup;
  evaluatedOn: string;
  subject: Subject | undefined;
  subjectName: string;
  locale: string;
  userId: string;
  members: Member[];
  membersLoaded: boolean;
  busy: boolean;
  onDone: () => void;
  onOpenItem: (itemId: string) => void;
  rowRef?: (node: HTMLLIElement | null) => void;
};

/** One calm row: a completion box, the title, then the date, the subject, who looks after it and a repeat glyph. */
export function HomeItemRow(props: Props) {
  const { item, group, evaluatedOn, subject, subjectName, locale, userId, members, membersLoaded, busy, rowRef, onDone, onOpenItem } = props;
  const { t } = useTranslation();
  return (
    <li ref={rowRef} data-item-id={item.id} className="relative flex items-center gap-2 py-2 pr-1">
      <button
        type="button"
        data-action="done"
        aria-label={t('items.done.label', { title: item.title })}
        disabled={busy}
        onClick={onDone}
        className={DONE}
      >
        <CheckIcon className={DONE_MARK} />
        <span data-done-word className={DONE_WORD}>{t('items.done')}</span>
      </button>
      <div className="min-w-0 flex-1 py-0.5 lg:flex lg:items-baseline lg:gap-x-4">
        <NavLink
          href={`/items/${encodeURIComponent(item.id)}`}
          onNavigate={() => onOpenItem(item.id)}
          aria-label={t('itemDetail.open', { title: item.title })}
          data-item-title
          className={`${ROW_LINK} lg:min-w-0 lg:flex-1 [overflow-wrap:anywhere]`}
        >
          {item.title}
        </NavLink>
        <ItemRowMeta
          item={item}
          subject={subject}
          subjectName={subjectName}
          members={members}
          membersLoaded={membersLoaded}
          userId={userId}
          date={homeDateFact(item, group, evaluatedOn, locale, t)}
        />
      </div>
    </li>
  );
}

/**
 * The attention date for a Home row. Needs-attention rows carry the alert icon and tone; the other groups carry a
 * muted calendar icon, since the group heading already names the state.
 */
function homeDateFact(item: Item, group: ItemGroup, evaluatedOn: string, locale: string, t: Translate) {
  if (!item.attentionOn) return null;
  const attention = group === 'needs';
  const Icon = attention ? AlertIcon : CalendarIcon;
  // The text is a direct flex item: the needs-attention weight and colour sit on this box, and the icon keeps its own colour.
  const boxClass = attention
    ? 'inline-flex max-w-full items-center gap-1 font-semibold text-needs-attention [overflow-wrap:anywhere]'
    : 'inline-flex max-w-full items-center gap-1 [overflow-wrap:anywhere]';
  return <span data-item-fact="attention" className={boxClass}>
    <Icon className={`inline-block size-3.5 shrink-0 ${attention ? 'text-needs-attention' : 'text-muted'}`} />
    {formatRelativeAttention(item.attentionOn, evaluatedOn, locale, t, group === 'needs')}
  </span>;
}
