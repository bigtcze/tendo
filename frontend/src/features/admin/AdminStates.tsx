import type { Translate } from '../../i18n';
import type { Household, useHouseholdOnOpen } from '../../app/HouseholdData';
import { ListSkeleton } from '../../components/ui/list-skeleton';
import { LoadError } from '../../components/ui/load-error';
/** The household record once the shell has read it; nothing while it loads or has failed. */
export function readyHouseholdRecord(household: ReturnType<typeof useHouseholdOnOpen>): Household | null {
  return household?.data.kind === 'ready' ? household.data.household : null;
}

/** Reset expiries use the household's locale and name both the day and the time. */
export function formatResetExpiry(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

/** Flat placeholder rows in the list's own rhythm hold its place while roles load, so the screen never jumps empty. */
export function AdminListSkeleton({ label }: { label: string }) {
  return <ListSkeleton label={label} actions />;
}

export function AdminLoadError({ notice, onRetry, t }: { notice: string; onRetry: () => void; t: Translate }) {
  return <LoadError className="mt-8" message={notice} retryLabel={t('app.error.retry')} onRetry={onRetry} />;
}
