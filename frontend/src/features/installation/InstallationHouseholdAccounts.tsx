import type { MouseEvent, RefObject } from 'react';
import { Button } from '../../components/ui/button';
import { CursorPager } from '../../components/ui/cursor-pager';
import { LoadError } from '../../components/ui/load-error';
import type { Translate } from '../../i18n';
import { signInMethod } from '../admin/adminApi';
import { isSoleAdmin } from '../admin/soleAdmin';
import type { RemovalTarget } from '../admin/useAccountRemoval';
import type { AdminHouseholdAccount } from './instanceAdminApi';

/** The member list: the same flat divided rows and pager the household Admin center uses, with its three actions. */
export function InstallationHouseholdAccounts({
  accounts,
  viewerId,
  adminCount,
  stack,
  nextCursor,
  busy,
  addBusy,
  headingRef,
  onPrevious,
  onNext,
  onAdd,
  onChange,
  onRemove,
  pageFailure,
  onRetryPage,
  t,
}: {
  accounts: AdminHouseholdAccount[];
  viewerId: string;
  /** The household's advisory admin count from its record; unknown disables nothing. */
  adminCount: number | undefined;
  stack: string[];
  nextCursor: string | null;
  /** A row's action or the list itself is working: the rows wait for it. */
  busy: boolean;
  /**
   * The other two dialogs are working. The Add trigger waits only for them and never for the list's own reload: the
   * add dialog hands the focus back to it on success, and a control that is disabled at that instant drops the
   * reader on the document instead.
   */
  addBusy: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onPrevious: (event: MouseEvent<HTMLButtonElement>) => void;
  onNext: (event: MouseEvent<HTMLButtonElement>) => void;
  onAdd: (trigger: HTMLElement) => void;
  onChange: (account: AdminHouseholdAccount, trigger: HTMLElement) => void;
  onRemove: (target: RemovalTarget, trigger: HTMLElement) => void;
  pageFailure: boolean;
  onRetryPage: () => void;
  t: Translate;
}) {
  return (
    <>
      <section aria-labelledby="install-accounts-heading" className="mt-6 sm:mt-8">
        {/* One primary action, on the heading's line; a phone wraps it under the title rather than squeezing both. */}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 id="install-accounts-heading" ref={headingRef} tabIndex={-1} className="text-h2 text-ink outline-none">
            {t('admin.list.title')}
          </h2>
          <Button disabled={addBusy} onClick={(event) => onAdd(event.currentTarget)}>
            {t('install.add.action')}
          </Button>
        </div>
        <p className="mt-1 max-w-prose text-small text-muted">{t('install.household.explained')}</p>
        {accounts.length ? (
          <ul aria-labelledby="install-accounts-heading" className="mt-3 divide-y divide-line border-t border-line">
            {accounts.map((account) => (
              <AccountRow
                key={account.userId}
                account={account}
                self={account.userId === viewerId}
                adminCount={adminCount}
                busy={busy}
                onChange={onChange}
                onRemove={onRemove}
                t={t}
              />
            ))}
          </ul>
        ) : (
          <p className="mt-3 border-t border-line pt-3 text-body text-muted">{t('admin.list.empty')}</p>
        )}
        {stack.length > 0 || nextCursor ? (
          <CursorPager kind="account" stack={stack} cursor={nextCursor} busy={busy} onPrevious={onPrevious} onNext={onNext} t={t} />
        ) : null}
      </section>
      {pageFailure ? (
        <LoadError className="mt-8" message={t('install.error.accounts')} retryLabel={t('app.error.retry')} onRetry={onRetryPage} />
      ) : null}
    </>
  );
}

/**
 * One flat account row, like the household Admin center's: the login (with “(you)” on the viewer's own) over the
 * muted line that states the role and the sign-in method, then the two actions. Removal comes last, and the viewer's
 * own row asks about leaving instead.
 */
function AccountRow({
  account,
  self,
  adminCount,
  busy,
  onChange,
  onRemove,
  t,
}: {
  account: AdminHouseholdAccount;
  self: boolean;
  adminCount: number | undefined;
  busy: boolean;
  onChange: (account: AdminHouseholdAccount, trigger: HTMLElement) => void;
  onRemove: (target: RemovalTarget, trigger: HTMLElement) => void;
  t: Translate;
}) {
  const isAdmin = account.role === 'admin';
  // The only administrator: demoting and removing (or leaving) wait on a visible reason; the server stays the authority.
  const soleAdmin = isSoleAdmin(account.role, adminCount);
  const explanationId = `${account.userId}-install-last-admin`;
  return (
    <li data-install-account-id={account.userId} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
      <div className="min-w-0 flex-1 basis-40">
        <p className="min-w-0 break-words text-row-title font-semibold text-ink">
          <span data-install-login>{account.login}</span>
          {self ? <span className="font-normal text-muted"> ({t('members.you')})</span> : null}
        </p>
        <p data-install-meta className="mt-0.5 text-meta leading-snug text-muted">
          <span data-install-role>{t(isAdmin ? 'members.role.admin' : 'members.role.member')}</span>{' '}
          <span aria-hidden="true" className="select-none">
            ·
          </span>{' '}
          <span>{t(`admin.signIn.${signInMethod(account)}`)}</span>
        </p>
        {soleAdmin ? (
          <p id={explanationId} className="mt-1 max-w-prose text-small text-muted">
            {t('admin.error.lastAdmin')}
          </p>
        ) : null}
      </div>
      <div className="flex w-full flex-wrap gap-2 sm:w-auto sm:justify-end">
        <Button
          variant="secondary"
          size="small"
          disabled={busy || soleAdmin}
          aria-describedby={soleAdmin ? explanationId : undefined}
          aria-label={t(isAdmin ? 'admin.action.demoteLabel' : 'admin.action.promoteLabel', { login: account.login })}
          onClick={(event) => onChange(account, event.currentTarget)}
        >
          {t(isAdmin ? 'admin.action.demote' : 'admin.action.promote')}
        </Button>
        <Button
          variant="secondary"
          size="small"
          disabled={busy || soleAdmin}
          aria-describedby={soleAdmin ? explanationId : undefined}
          aria-label={t(self ? 'admin.action.leaveLabel' : 'admin.action.removeLabel', { login: account.login })}
          onClick={(event) => onRemove({ userId: account.userId, login: account.login, role: account.role }, event.currentTarget)}
        >
          {t(self ? 'admin.action.leave' : 'admin.action.remove')}
        </Button>
      </div>
    </li>
  );
}
