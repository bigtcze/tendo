import { useEffect, useState, type MouseEvent, type RefObject } from 'react';
import { AccountActions } from '../../app/AccountActions';
import { Heading } from '../../app/Heading';
import { Layout } from '../../app/Layout';
import { NavLink } from '../../app/NavLink';
import { Button } from '../../components/ui/button';
import { CursorPager } from '../../components/ui/cursor-pager';
import { Glyph } from '../../components/ui/glyph';
import { ListSkeleton } from '../../components/ui/list-skeleton';
import { LoadError } from '../../components/ui/load-error';
import { Notice } from '../../components/ui/notice';
import type { NoticeSpec } from '../admin/useRoleChange';
import { type Translate, translateKey } from '../../i18n';
import { useTranslation } from 'react-i18next';
import { AdminSectionSwitcher } from '../admin/AdminSectionSwitcher';
import { CreateHouseholdDialog } from './CreateHouseholdDialog';
import { formatHouseholdCreated } from './householdCreated';
import type { AdminHousehold } from './instanceAdminApi';
import { InstallationOnlyAdmins } from './InstallationStates';
import { useHouseholdCreate } from './useHouseholdCreate';
import { useAdminHouseholdList } from './useInstanceAdminList';

// The whole row is the link: its padding is inside the box, so a click on the whitespace or the chevron opens the household.
const ROW_LINK = [
  'flex min-h-11 items-center gap-4 rounded-lg px-3 py-3 text-row-title font-semibold text-ink transition-colors hover:bg-sand active:bg-line',
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
].join(' ');

/**
 * The installation-wide household list: the Admin center of an account that holds the installation grant. It
 * shows only what a household is (its name and when it was created) and never its contents, so opening one is
 * a plain drill-down, not a household switch.
 */
export function InstallationHouseholdsScreen({ login, photoVersion, viewerId, notice, onNoticeDone, onSignedOut, onForbidden, onOpenHousehold, onCreated }: {
  login: string;
  photoVersion?: string;
  viewerId: string;
  /** A notice the shell hands over from an action that ended here, such as a household deleted from its own screen. */
  notice: NoticeSpec | null;
  /** The notice has been taken onto this screen; the shell drops its copy so it is spoken once. */
  onNoticeDone: () => void;
  onSignedOut: () => void;
  onForbidden: () => void;
  onOpenHousehold: (householdId: string, name: string) => void;
  /** The household exists now: the shell says so and opens it, naming the viewer's own first membership honestly. */
  onCreated: (household: AdminHousehold, asSelf: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const list = useAdminHouseholdList(viewerId, { onSignedOut, onForbidden });
  // The handed-over notice is taken on mount and then owned here, so the shell's copy is dropped and it is spoken once.
  const [shown] = useState<NoticeSpec | null>(notice);
  useEffect(() => { if (notice) onNoticeDone(); }, [notice, onNoticeDone]);
  const create = useHouseholdCreate({
    viewerId,
    onSignedOut,
    // An authoritative refusal says the grant hint is stale: drop the rows and let the shell re-read the session.
    onForbidden: () => { list.markForbidden(); onForbidden(); },
    onCreated,
  });

  return <Layout actions={<AccountActions userId={viewerId} login={login} photoVersion={photoVersion} onSignedOut={onSignedOut} />}>
    <section className="settle">
      <Heading className="text-h1 font-semibold text-ink">{t('install.page.title')}</Heading>
      <AdminSectionSwitcher current="households" />
      <div role="status" aria-atomic="true" className="mt-6 empty:mt-0">
        {shown ? <Notice tone={shown.tone === 'success' ? 'success' : 'neutral'} role={null}>{translateKey(t, shown)}</Notice> : null}
      </div>
      {list.state === 'loading' ? <ListSkeleton label={t('install.loading')} /> : null}
      {/* A household list is never missing; an unexpected 404 still gets the message that can be retried. */}
      {list.state === 'error' || list.state === 'notFound'
        ? <LoadError className="mt-8" message={t('install.error.households')} retryLabel={t('app.error.retry')} onRetry={list.retry} />
        : null}
      {list.state === 'forbidden' ? <InstallationOnlyAdmins t={t} /> : null}
      {list.state === 'ready' ? <Households
        households={list.items}
        locale={locale}
        stack={list.stack}
        nextCursor={list.nextCursor}
        busy={list.busy}
        headingRef={list.headingRef}
        onPrevious={list.previous}
        onNext={list.next}
        pageFailure={list.pageFailure !== null}
        onRetryPage={list.retryPage}
        onOpen={onOpenHousehold}
        onCreate={create.start}
        createBusy={create.busy}
        t={t}
      /> : null}
      <CreateHouseholdDialog create={create} />
    </section>
  </Layout>;
}

function Households({ households, locale, stack, nextCursor, busy, headingRef, onPrevious, onNext, pageFailure, onRetryPage, onOpen, onCreate, createBusy, t }: {
  households: AdminHousehold[];
  locale: string;
  stack: string[];
  nextCursor: string | null;
  busy: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onPrevious: (event: MouseEvent<HTMLButtonElement>) => void;
  onNext: (event: MouseEvent<HTMLButtonElement>) => void;
  pageFailure: boolean;
  onRetryPage: () => void;
  onOpen: (householdId: string, name: string) => void;
  onCreate: (trigger: HTMLElement) => void;
  /** The create dialog's own work: the trigger never waits for the list reloading behind it. */
  createBusy: boolean;
  t: Translate;
}) {
  return <>
    <section aria-labelledby="install-households-heading" className="mt-6 sm:mt-8">
      {/* One primary action, on the heading's line; a phone wraps it under the title rather than squeezing both. */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 id="install-households-heading" ref={headingRef} tabIndex={-1} className="text-h2 text-ink outline-none">
          {t('install.title')}
        </h2>
        <Button disabled={createBusy} onClick={(event) => onCreate(event.currentTarget)}>{t('install.create.action')}</Button>
      </div>
      <p className="mt-1 max-w-prose text-small text-muted">{t('install.explained')}</p>
      {households.length
        ? <ul aria-labelledby="install-households-heading" className="mt-3 divide-y divide-line border-t border-line">
          {households.map((household) => (
            <HouseholdRow key={household.id} household={household} locale={locale} onOpen={onOpen} />
          ))}
        </ul>
        : <p className="mt-3 border-t border-line pt-3 text-body text-muted">{t('install.empty')}</p>}
      {stack.length > 0 || nextCursor
        ? <CursorPager kind="household" stack={stack} cursor={nextCursor} busy={busy} onPrevious={onPrevious} onNext={onNext} t={t} />
        : null}
    </section>
    {pageFailure
      ? <LoadError className="mt-8" message={t('install.error.households')} retryLabel={t('app.error.retry')} onRetry={onRetryPage} />
      : null}
  </>;
}

/**
 * One household row, and the whole row is the link to its administration page. From `sm` the creation day sits in an
 * aligned column beside the name; below it the day is on the household page instead, so no phone loses it.
 */
function HouseholdRow({ household, locale, onOpen }: {
  household: AdminHousehold;
  locale: string;
  onOpen: (householdId: string, name: string) => void;
}) {
  return <li data-install-household-id={household.id}>
    <NavLink href={`/admin/households/${household.id}`} onNavigate={() => onOpen(household.id, household.name)} className={ROW_LINK}>
      {/* An unbroken 100-character name must wrap: the flex item may shrink (`min-w-0`) and break anywhere (#680). */}
      <span data-install-household-name className="min-w-0 flex-1 [overflow-wrap:anywhere]">{household.name}</span>
      {' '}<span data-install-household-created className="hidden w-36 shrink-0 text-right text-meta text-muted tabular-nums sm:block">
        {formatHouseholdCreated(household.createdAt, locale)}
      </span>{' '}
      <Glyph className="size-5 shrink-0 text-ink"><path d="m9 6 6 6-6 6" /></Glyph>
    </NavLink>
  </li>;
}
