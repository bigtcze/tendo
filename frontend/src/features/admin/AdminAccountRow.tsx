import { useRef } from 'react';
import { ActionMenu, type ActionMenuAction } from '../../app/ActionMenu';
import type { Translate } from '../../i18n';
import { AccountAvatar } from '../members/AccountAvatar';
import { signInMethod, type Account } from './adminApi';
import { isSoleAdmin } from './soleAdmin';
import type { RemovalTarget } from './useAccountRemoval';

type RowHandlers = {
  onChange: (account: Account, trigger: HTMLElement) => void;
  onReset: (account: Account, trigger: HTMLElement) => void;
  onCancelReset: (account: Account) => void;
  /** Absent while the shell cannot name the household, so a destructive action never runs on an unknown one. */
  onRemove?: (target: RemovalTarget, trigger: HTMLElement) => void;
};

/**
 * The row's menu actions. Each runs with the trigger the menu hands it after closing, so a dialog returns focus to
 * the menu's own button and the row never reads a ref while rendering.
 */
function rowActions(account: Account, viewerId: string, soleAdmin: boolean, describedBy: string | undefined, handlers: RowHandlers, t: Translate): ActionMenuAction[] {
  const isAdmin = account.role === 'admin';
  const self = account.userId === viewerId;
  const reset = account.passwordReset;
  const actions: ActionMenuAction[] = [{
    key: 'role', label: t(isAdmin ? 'admin.action.demote' : 'admin.action.promote'), disabled: soleAdmin, describedBy,
    run: (trigger) => handlers.onChange(account, trigger),
  }];
  if (account.signInMethods.password && !self) {
    actions.push({
      key: 'reset', label: t(reset ? 'admin.reset.renew' : 'admin.reset.action'),
      run: (trigger) => handlers.onReset(account, trigger),
    });
    if (reset) actions.push({ key: 'cancel-reset', label: t('admin.reset.cancel'), run: () => handlers.onCancelReset(account) });
  }
  if (handlers.onRemove) {
    const { onRemove } = handlers;
    actions.push({
      key: 'remove', label: t(self ? 'admin.action.leave' : 'admin.action.remove'), disabled: soleAdmin, separated: true, describedBy,
      run: (trigger) => onRemove({ userId: account.userId, login: account.login, role: account.role }, trigger),
    });
  }
  return actions;
}

/**
 * One household member as a flat row: a decorative initial, the login with "you" on the viewer's own row, and one
 * muted line for the role and sign-in method. Every action sits in one `ActionMenu` labelled with the login. Password
 * reset appears only for a local password that is not the viewer's own; single sign-on accounts keep a short
 * explanation. Removal (or leaving, on the viewer's own row) is the last, separated row. When the household's advisory
 * admin count says this is its only administrator, demoting and removing are disabled with a visible reason.
 */
export function AdminAccountRow({ account, viewerId, adminCount, busy, formatExpiry, t, ...handlers }: RowHandlers & {
  account: Account;
  viewerId: string;
  /** The household's admin count as last read; unknown (absent) disables nothing. */
  adminCount: number | undefined;
  busy: boolean;
  formatExpiry: (iso: string) => string;
  t: Translate;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const self = account.userId === viewerId;
  const reset = account.passwordReset;
  const soleAdmin = isSoleAdmin(account.role, adminCount);
  const explanationId = `${account.userId}-last-admin`;
  const actions = rowActions(account, viewerId, soleAdmin, soleAdmin ? explanationId : undefined, handlers, t);

  return <li data-account-id={account.userId} className="flex items-center gap-3 py-3">
    <AccountAvatar userId={account.userId} login={account.login} photoVersion={account.photoVersion} />
    <div className="min-w-0 flex-1">
      <p className="min-w-0 break-words text-row-title font-semibold text-ink">
        <span data-account-login>{account.login}</span>
        {self ? <span className="font-normal text-muted"> ({t('members.you')})</span> : null}
      </p>
      <p data-account-meta className="mt-0.5 text-meta leading-snug text-muted">
        <span data-account-role>{t(account.role === 'admin' ? 'members.role.admin' : 'members.role.member')}</span>
        {' '}<span aria-hidden="true" className="select-none">·</span>{' '}
        <span>{t(`admin.signIn.${signInMethod(account)}`)}</span>
      </p>
      {reset
        ? <p data-account-reset className="mt-1 text-small text-muted">{t('admin.reset.active', { date: formatExpiry(reset.expiresAt) })}</p>
        : null}
      {!account.signInMethods.password
        ? <p className="mt-1 max-w-prose text-small text-muted">{t('admin.reset.oidcOnly')}</p>
        : null}
      {soleAdmin ? <p id={explanationId} className="mt-1 max-w-prose text-small text-muted">{t('admin.error.lastAdmin')}</p> : null}
    </div>
    <ActionMenu compact align="end" label={t('members.actions.label', { login: account.login })} busy={busy} triggerRef={triggerRef} actions={actions} />
  </li>;
}
