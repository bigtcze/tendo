import { createContext, useContext, useId, useRef, useState } from 'react';
import type { PlainKey } from '../i18n';
import { useTranslation } from 'react-i18next';
import { NavIcon, type NavIconRoute } from './NavIcons';
import { NavLink } from './NavLink';
import type { ItemOrigin } from './useAppNavigation';
import { useDismiss } from './useDismiss';

/** `admin` is the installation Admin center's highlight; `/admin` itself is only an address that lands elsewhere. */
export type HouseholdRoute = 'home' | 'allItems' | 'people' | 'members' | 'account' | 'admin' | 'item';
export type NavigationActions = {
  home: () => void;
  allItems: (subjectId?: string) => void;
  archive: () => void;
  people: () => void;
  members: () => void;
  account: () => void;
  /** The installation-wide household list of the Admin center, the only Admin center there is. */
  adminHouseholds: () => void;
  /** Every account of the installation, the other installation-wide section of the Admin center. */
  adminAccounts: () => void;
  /** The installation's AI app settings, the third installation-wide section. */
  adminAiApps: () => void;
};
/**
 * `archivedView` and `itemOrigin` are what the active highlight needs beyond the route itself: the archived
 * filter lives in the All items address, and a detail page belongs to the list or the screen it was opened from.
 * `instanceAdmin` is the session's installation-wide grant: a navigation hint only, never an authorization input.
 */
export const HouseholdNavigationContext = createContext<{
  route: HouseholdRoute;
  actions: NavigationActions;
  household: boolean;
  instanceAdmin: boolean;
  archivedView: boolean;
  itemOrigin: ItemOrigin;
} | null>(null);

type DestinationKey = Exclude<HouseholdRoute, 'item'> | 'archive';
type LinkSpec = {
  key: DestinationKey;
  /** The action a plain click runs; the highlight follows `key` instead. */
  run: keyof NavigationActions;
  href: string;
  icon: NavIconRoute;
  label: PlainKey;
  compactLabel?: PlainKey;
  /** Accessible name; always the full destination, never the compact phone label alone (WCAG 2.5.3). */
  name: PlainKey;
};

const HOME: LinkSpec = { key: 'home', run: 'home', href: '/', icon: 'home', label: 'nav.home', name: 'nav.home' };
const ALL_ITEMS: LinkSpec = { key: 'allItems', run: 'allItems', href: '/items', icon: 'allItems', label: 'nav.allItems', compactLabel: 'nav.compact.allItems', name: 'home.allItems' };
/** Archive is the All items list with the archived filter on; it keeps its own entry so it is never buried. */
const ARCHIVE: LinkSpec = { key: 'archive', run: 'archive', href: '/items?status=archived', icon: 'archive', label: 'nav.archive', name: 'nav.archive' };
const PEOPLE: LinkSpec = { key: 'people', run: 'people', href: '/people', icon: 'people', label: 'nav.people', compactLabel: 'nav.compact.people', name: 'home.people' };
const MEMBERS: LinkSpec = { key: 'members', run: 'members', href: '/members', icon: 'members', label: 'nav.members', name: 'home.members' };
const ACCOUNT: LinkSpec = { key: 'account', run: 'account', href: '/account', icon: 'account', label: 'nav.account', name: 'home.account' };
/**
 * The Admin center is installation-wide only: the household's own accounts are managed on Members, by its
 * administrators, so this entry exists for the installation grant alone and always opens the household list.
 */
const ADMIN_HOUSEHOLDS: LinkSpec = {
  key: 'admin', run: 'adminHouseholds', href: '/admin/households', icon: 'admin',
  label: 'nav.adminInstallation', name: 'nav.adminInstallation',
};

function adminEntry(instanceAdmin: boolean): LinkSpec[] {
  return instanceAdmin ? [ADMIN_HOUSEHOLDS] : [];
}

type NavContext = NonNullable<React.ContextType<typeof HouseholdNavigationContext>>;

/** The route of origin wins over the route kind: an item opened from Home still belongs to Home. */
function activeKey({ route, archivedView, itemOrigin }: NavContext): DestinationKey | null {
  if (route === 'item') {
    if (itemOrigin === 'home' || itemOrigin === 'archive') return itemOrigin;
    return 'allItems';
  }
  if (route === 'allItems') return archivedView ? 'archive' : 'allItems';
  return route;
}

function navigate(spec: LinkSpec, { actions }: NavContext) {
  actions[spec.run]();
}

function NavItem({ spec, className, context, onSelect }: {
  spec: LinkSpec; className: string; context: NavContext; onSelect?: () => void;
}) {
  const { t } = useTranslation();
  const active = activeKey(context) === spec.key;
  return <NavLink
    href={spec.href}
    onNavigate={() => { onSelect?.(); navigate(spec, context); }}
    aria-label={t(spec.name)}
    aria-current={active ? 'page' : undefined}
    className={`${className} ${active ? SELECTED : QUIET}`}
  >
    <NavIcon route={spec.icon} className="size-5 shrink-0 lg:size-[1.125rem]" />
    {spec.compactLabel ? <>
      <span className="max-w-full lg:hidden">{t(spec.compactLabel)}</span>
      <span className="hidden max-w-full lg:inline">{t(spec.label)}</span>
    </> : <span className="max-w-full">{t(spec.label)}</span>}
  </NavLink>;
}

/**
 * `current` marks More as the current group (`aria-current="true"`, never "page") while the open screen lives in its
 * sheet, so a phone always shows where it is; the sheet's own link carries `aria-current="page"`.
 */
function MoreButton({ open, current, panelId, onToggle, buttonRef }: {
  open: boolean; current: boolean; panelId: string; onToggle: () => void; buttonRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const { t } = useTranslation();
  return <button
    ref={buttonRef}
    type="button"
    data-nav-more
    aria-expanded={open}
    aria-controls={panelId}
    aria-current={current ? 'true' : undefined}
    onClick={onToggle}
    // A button sizes to its content even as a flex box; w-full gives it the whole tab cell, as the links have.
    className={`${BAR_LINK} w-full ${current ? SELECTED : open ? 'font-medium text-ink' : QUIET}`}
  >
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.75" strokeLinecap="round" className="size-5 shrink-0 lg:size-[1.125rem]">
      <circle cx="5" cy="12" r="1.4" /><circle cx="12" cy="12" r="1.4" /><circle cx="19" cy="12" r="1.4" />
    </svg>
    <span>{t('nav.more')}</span>
  </button>;
}

/**
 * One navigation landmark with one set of destinations. It is a fixed bottom bar on phones (put in flow and relative on
 * short viewports, so 200–400% zoom never covers content and the More sheet still opens above it) and a quiet left
 * column from `lg`.
 * The phone bar holds Home, Items, People, Archive and More; Account, Members and the Admin center live in the More
 * sheet. Every tab, row and sheet link is a full 44 px target.
 * The installation grant alone decides whether the Admin center entry is offered; every admin request is
 * re-authorized.
 */
export function HouseholdNavigation({ rail }: { rail: boolean }) {
  const navigation = useContext(HouseholdNavigationContext);
  const { t } = useTranslation();
  const [moreOpen, setMoreOpen] = useState(false);
  const panelId = useId();
  const rootRef = useRef<HTMLElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  useDismiss(moreOpen, () => setMoreOpen(false), rootRef, moreButtonRef);
  if (!navigation) return null;
  const admin = adminEntry(navigation.instanceAdmin);

  if (!navigation.household) {
    return <nav aria-label={t('nav.label')} className={NAV_BAR}>
      <ul className={LIST_INLINE}>
        {[HOME, ACCOUNT, ...admin].map((spec) => <li key={spec.run} className="min-w-0 flex-1 sm:flex-none">
          <NavItem spec={spec} className={INLINE_LINK} context={navigation} />
        </li>)}
      </ul>
    </nav>;
  }
  const sheet = [ACCOUNT, MEMBERS, ...admin];
  return <nav ref={rootRef} aria-label={t('nav.label')} className={rail ? NAV_RAIL : NAV_BAR}>
    {/* Archive is the third rail row but the fourth phone tab, so each width renders its own entry in its own place.
        The hidden one leaves the focus order and the accessibility tree, so DOM order is visual order at every width. */}
    <ul className={LIST_PRIMARY}>
      <li className="min-w-0 flex-1 lg:flex-none"><NavItem spec={HOME} className={BAR_LINK} context={navigation} /></li>
      <li className="min-w-0 flex-1 lg:flex-none"><NavItem spec={ALL_ITEMS} className={BAR_LINK} context={navigation} /></li>
      <li className="hidden min-w-0 flex-1 lg:flex lg:flex-none"><NavItem spec={ARCHIVE} className={BAR_LINK} context={navigation} /></li>
      <li className="min-w-0 flex-1 lg:mt-4 lg:flex-none lg:border-t lg:border-line lg:pt-4"><NavItem spec={PEOPLE} className={BAR_LINK} context={navigation} /></li>
      <li className="min-w-0 flex-1 lg:hidden"><NavItem spec={ARCHIVE} className={BAR_LINK} context={navigation} /></li>
      <li className="hidden min-w-0 flex-1 lg:flex lg:flex-none"><NavItem spec={MEMBERS} className={BAR_LINK} context={navigation} /></li>
      {/* Desktop rail only: on phones Account is the first row of the More sheet. */}
      <li className="hidden min-w-0 flex-1 lg:mt-4 lg:flex lg:flex-none lg:border-t lg:border-line lg:pt-4"><NavItem spec={ACCOUNT} className={BAR_LINK} context={navigation} /></li>
      <li className="min-w-0 flex-1 lg:hidden">
        <MoreButton open={moreOpen} current={sheet.some((spec) => spec.key === activeKey(navigation))} panelId={panelId} buttonRef={moreButtonRef} onToggle={() => setMoreOpen(!moreOpen)} />
      </li>
    </ul>
    <div className={SHEET_CLIP}>
      <div id={panelId} inert={!moreOpen} aria-hidden={!moreOpen} className={`${SHEET} ${moreOpen ? SHEET_OPEN : SHEET_CLOSED}`}>
        <ul className="mx-auto max-w-md">
          {sheet.map((spec) => <li key={spec.key}>
            <NavItem spec={spec} className={SHEET_LINK} context={navigation} onSelect={() => setMoreOpen(false)} />
          </li>)}
        </ul>
      </div>
    </div>
    {admin.length ? <ul className={LIST_SECONDARY}>
      {admin.map((spec) => <li key={spec.key}><NavItem spec={spec} className={BAR_LINK} context={navigation} /></li>)}
    </ul> : null}
  </nav>;
}

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';
const SELECTED = 'bg-nav-selected font-medium text-ink';
const QUIET = 'font-medium text-muted hover:bg-sand/70 hover:text-ink';
// One link style, two presentations: a phone tab and a sidebar row. Both are at least 44 px in each direction.
const BAR_LINK = [
  'flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg px-1 text-center text-micro leading-tight transition-colors',
  'lg:min-h-11 lg:w-full lg:flex-row lg:justify-start lg:gap-3 lg:px-3 lg:text-left lg:text-body',
  FOCUS,
].join(' ');
const SHEET_LINK = `flex min-h-12 items-center gap-3 rounded-lg px-3 text-body text-ink transition-colors hover:bg-sand ${FOCUS}`;
const INLINE_LINK = `flex min-h-11 min-w-0 items-center gap-2 rounded-lg px-3 text-small transition-colors ${FOCUS}`;

const NAV_RAIL = [
  'fixed inset-x-0 bottom-0 z-20 border-t border-line bg-raised pb-[env(safe-area-inset-bottom)]',
  'short:relative short:pb-0',
  'lg:sticky lg:top-0 lg:col-start-1 lg:row-start-1 lg:self-start lg:h-[100dvh]',
  'lg:overflow-y-auto lg:border-t-0 lg:border-r lg:border-line lg:bg-transparent lg:px-3 lg:py-6',
].join(' ');
// On short viewports the bar is put in flow (relative, no insets) but keeps its positioning context, so the More sheet
// opens upward from the bar rather than from the page's initial containing block.
const NAV_BAR = 'fixed inset-x-0 bottom-0 z-20 border-t border-line bg-raised pb-[env(safe-area-inset-bottom)] short:relative short:pb-0';
// The clip sits on the bar's top edge, so a closed or sliding panel never paints over the bar. overflow-clip, not
// overflow-hidden: it adds no scroll container, so the translated panel cannot make the wrapper scrollable. pt-14 keeps
// the open panel's upward shadow inside the clip.
const SHEET_CLIP = 'pointer-events-none absolute inset-x-0 bottom-full overflow-clip pt-14 lg:hidden';
// Opening transitions only the slide, so the panel is focusable at once; closing also transitions visibility, so it
// stays visible while sliding down. The closed offset is 100% + 3.5rem: the shadow reaches about 56 px above the panel
// in Chromium and WebKit (about 49 px in Firefox), so this parks it behind the bar. inert removes the closed sheet from focus and the accessibility tree;
// aria-hidden mirrors it for engines and tests that ignore inert.
const SHEET_OPEN = 'visible translate-y-0 transition-[translate]';
const SHEET_CLOSED = 'invisible translate-y-[calc(100%+3.5rem)] transition-[translate,visibility]';
const SHEET = [
  'pointer-events-auto rounded-t-2xl border-t border-line bg-raised px-3 pb-2 pt-2.5',
  'shadow-[0_-24px_48px_-24px_rgb(15_23_33/0.5)] duration-200 ease-out',
].join(' ');
const LIST_PRIMARY = 'mx-auto flex max-w-xl gap-1 px-2 py-1 lg:mx-0 lg:max-w-none lg:flex-col lg:gap-0.5 lg:px-0 lg:py-0';
const LIST_SECONDARY = 'hidden lg:mt-4 lg:flex lg:flex-col lg:gap-0.5 lg:border-t lg:border-line lg:pt-4';
const LIST_INLINE = 'mx-0 flex w-full gap-1 px-4 py-2 sm:px-6';
