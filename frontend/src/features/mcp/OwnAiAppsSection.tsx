import { useState } from 'react';
import { useHouseholdData } from '../../app/HouseholdData';
import { LoadError } from '../../components/ui/load-error';
import { LoadingLine } from '../../components/ui/loading-line';
import { Notice } from '../../components/ui/notice';
import type { Translate, PlainKey } from '../../i18n';
import { useTranslation } from 'react-i18next';
import type { PersonalPermissions } from '../installation/aiAppsApi';
import { PermissionsForm, type Permission, type PermissionValue } from '../installation/AiAppsFields';
import { isOwnAiAppsRelevant, useOwnAiApps } from './useOwnAiApps';

const HEADING_ID = 'account-ai-apps-heading';
const OWN_HINT: Record<Exclude<PermissionValue, 'inherit'>, PlainKey> = {
  allow: 'ownAiApps.hint.allow', deny: 'ownAiApps.hint.deny',
};

/**
 * The person's own AI apps on Account, before their connected apps: per permission their choice for all households,
 * and what applies in the selected one. Where AI apps cannot be used and the person has no own value, nothing shows,
 * so instances that never use MCP see no change; once shown, the section stays for the visit, so a save never takes
 * it away from under the reader.
 */
export function OwnAiAppsSection({ viewerId, householdId, onSignedOut }: {
  viewerId: string;
  /** The selected household. The shell remounts the signed-in screens on a switch, so one mount reads one household. */
  householdId: string | null;
  onSignedOut: () => void;
}) {
  const { t } = useTranslation();
  const own = useOwnAiApps({ viewerId, householdId, onSignedOut });
  const household = useHouseholdData()?.data;
  const [shown, setShown] = useState(false);
  const relevant = own.state === 'error' || own.state === 'refused'
    || (own.state === 'ready' && own.value !== null && isOwnAiAppsRelevant(own.value));
  // Adjusted while rendering, not in an effect, so the section never flickers out for one frame.
  if (relevant && !shown) setShown(true);
  if (!shown && !relevant) return null;

  return <section aria-labelledby={HEADING_ID} className="mt-6 max-w-3xl border-t border-line pt-6 sm:mt-8">
    <h2 id={HEADING_ID} className="text-h2 text-ink">{t('ownAiApps.title')}</h2>
    <p className="mt-1 max-w-prose text-small text-muted">{t('ownAiApps.body')}</p>
    {householdId !== null && household?.kind === 'ready'
      ? <p className="mt-2 max-w-prose break-words text-small text-ink">{t('ownAiApps.household', { household: household.household.name })}</p>
      : null}
    <OwnBody own={own} t={t} />
  </section>;
}

function OwnBody({ own, t }: { own: ReturnType<typeof useOwnAiApps>; t: Translate }) {
  if (own.state === 'error') {
    return <LoadError className="mt-4" message={t('ownAiApps.error.load')} retryLabel={t('app.error.retry')} onRetry={own.retry} />;
  }
  if (own.state === 'refused') return <Notice tone="error" className="mt-4">{t('ownAiApps.error.loadRejected')}</Notice>;
  // Only after a retry: the first read shows nothing until it knows the section applies.
  if (own.state === 'loading') return <LoadingLine className="mt-4">{t('ownAiApps.loading')}</LoadingLine>;
  return own.value ? <>
    {own.value.available ? null : <Notice role={null} className="mt-4">{t('ownAiApps.unavailable')}</Notice>}
    <OwnForm own={own} permissions={own.value} t={t} />
  </> : null;
}

function OwnForm({ own, permissions, t }: {
  own: ReturnType<typeof useOwnAiApps>;
  permissions: PersonalPermissions;
  t: Translate;
}) {
  /**
   * What Inherit gives in the selected household: its own value when it has one, else the default for this account
   * (the installation default, unless an administrator set this account differently).
   */
  function hint(permission: Permission, value: PermissionValue): string {
    if (value !== 'inherit') return t(OWN_HINT[value]);
    const { household, instance } = permissions[permission];
    const inherited = household === 'inherit' ? instance : household;
    if (permissions.householdId === null) {
      return t(inherited === 'allow' ? 'ownAiApps.hint.inheritDefault.allow' : 'ownAiApps.hint.inheritDefault.deny');
    }
    return t(inherited === 'allow' ? 'ownAiApps.hint.inherit.allow' : 'ownAiApps.hint.inherit.deny');
  }
  return <PermissionsForm labelledBy={HEADING_ID} form={own} now={(permission) => permissions[permission]} choiceHint={hint}
    instanceSource="ownAiApps.source.instance" t={t} />;
}
