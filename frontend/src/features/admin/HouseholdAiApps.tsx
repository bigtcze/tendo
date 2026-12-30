import { LoadError } from '../../components/ui/load-error';
import { LoadingLine } from '../../components/ui/loading-line';
import { Notice } from '../../components/ui/notice';
import { useTranslation } from 'react-i18next';
import {
  type readHouseholdPermissions,
  type saveHouseholdPermissions,
  type HouseholdPermissions,
  type PermissionsUpdate,
} from '../installation/aiAppsApi';
import { PermissionsForm, type Permission, type PermissionValue } from '../installation/AiAppsFields';
import { useVersionedForm } from '../installation/useVersionedForm';
import type { NoticeSpec } from './useRoleChange';

const HEADING_ID = 'admin-household-ai-apps-heading';

/**
 * What members' AI apps may do in this household, for its administrator on Members and for the instance administrator
 * on the household's installation page; the caller passes the routes that match its authority. It mounts only after an
 * account list has confirmed that authority, so a member never reaches its controls. A person's own value
 * still takes priority. Inherit follows each member's own default, which the installation default sets unless an
 * administrator overrides it for that account; the Inherit line states the installation default only, never a
 * particular member's value.
 */
export function HouseholdAiApps({
  viewerId,
  household,
  read: readPermissions,
  save: savePermissions,
  onSignedOut,
  onNotice,
  onForbidden,
}: {
  viewerId: string;
  household: { id: string; name: string };
  read: typeof readHouseholdPermissions;
  save: typeof saveHouseholdPermissions;
  onSignedOut: () => void;
  /**
   * The page's one notice host, which speaks what a save changed. Without it the form says so itself, beside its
   * button: a page whose host is far above this section would answer out of sight.
   */
  onNotice?: (notice: NoticeSpec | null) => void;
  onForbidden: () => void;
}) {
  const { t } = useTranslation();
  const form = useVersionedForm<HouseholdPermissions, PermissionsUpdate>({
    scope: ['account', viewerId, 'household', household.id, 'aiApps'],
    read: (signal) => readPermissions(household.id, signal),
    write: (draft, version) => savePermissions(household.id, draft, version),
    draftOf: ({ read, write }) => ({ read: read.value, write: write.value }),
    refusedLocally: () => false,
    messages: {
      saved: 'householdAiApps.notice.saved',
      stale: 'householdAiApps.notice.stale',
      rejected: 'aiApps.error.rejected',
      failed: 'aiApps.error.save',
      rateLimited: 'aiApps.error.rateLimited',
    },
    onSignedOut,
    onForbidden,
    announce: onNotice,
  });
  const permissions = form.value;

  function hint(permission: Permission, value: PermissionValue): string | undefined {
    if (value !== 'inherit' || !permissions) return undefined;
    return t(permissions[permission].instance === 'allow' ? 'householdAiApps.inherit.allow' : 'householdAiApps.inherit.deny');
  }

  return (
    <section aria-labelledby={HEADING_ID} className="mt-6 border-t border-line pt-6 sm:mt-8">
      <h2 id={HEADING_ID} className="text-h2 text-ink">
        {t('aiApps.title')}
      </h2>
      <p className="mt-1 max-w-prose break-words text-small text-muted">{t('householdAiApps.body', { household: household.name })}</p>
      {form.state === 'loading' ? <LoadingLine className="mt-4">{t('householdAiApps.loading')}</LoadingLine> : null}
      {form.state === 'error' ? (
        <LoadError className="mt-4" message={t('householdAiApps.error.load')} retryLabel={t('app.error.retry')} onRetry={form.retry} />
      ) : null}
      {form.state === 'refused' ? (
        <Notice tone="error" className="mt-4">
          {t('householdAiApps.error.loadRejected')}
        </Notice>
      ) : null}
      {form.state === 'ready' && permissions ? (
        <PermissionsForm
          labelledBy={HEADING_ID}
          form={form}
          now={(permission) => ({
            effective: permissions[permission].effective,
            source: permissions[permission].value === 'inherit' ? 'instance' : 'household',
          })}
          choiceHint={hint}
          errorsOnly={onNotice !== undefined}
          t={t}
        />
      ) : null}
    </section>
  );
}
