import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionMenu, type ActionMenuAction } from '../../app/ActionMenu';
import { adminAccountAiAppsPath } from '../../app/routes';
import type { Translate } from '../../i18n';
import type { DirectoryAccount } from './instanceAdminApi';

export type AccountRowHandlers = {
  onDelete: (account: DirectoryAccount, trigger: HTMLElement) => void;
  onRename: (account: DirectoryAccount, trigger: HTMLElement) => void;
  onOpenAiApps: (userId: string, login: string) => void;
};

type ActivityFormat = { date: Intl.DateTimeFormat; time: Intl.DateTimeFormat };

const HEAD = 'py-2 text-left align-bottom text-label font-semibold text-muted';

/**
 * The account directory as a table: login, last activity and one actions menu per account. The column widths are
 * fixed, so the menus stay in one column whatever the logins are and whether a row offers deletion; a long login
 * wraps inside its own cell. Nothing here clips or scrolls, so an open menu can reach past the table.
 */
export function InstallationAccountsTable({
  accounts,
  viewerId,
  deleteBusy,
  t,
  ...handlers
}: AccountRowHandlers & {
  accounts: DirectoryAccount[];
  viewerId: string;
  /** Only the deletion's own request disables a row's delete action; the quiet reload never does. */
  deleteBusy: boolean;
  t: Translate;
}) {
  const { i18n } = useTranslation();
  const locale = i18n.language;
  const format = useMemo<ActivityFormat>(
    () => ({
      date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }),
      time: new Intl.DateTimeFormat(locale, { timeStyle: 'short' }),
    }),
    [locale],
  );

  return (
    <table aria-labelledby="install-directory-heading" className="mt-3 w-full table-fixed border-collapse border-t border-line">
      <thead>
        <tr className="border-b border-line">
          <th scope="col" className={`${HEAD} pr-3`}>
            {t('install.accounts.column.login')}
          </th>
          <th scope="col" className={`${HEAD} w-26 pr-3 sm:w-56`}>
            {t('install.accounts.column.lastActivity')}
          </th>
          <th scope="col" className={`${HEAD} w-11`}>
            <span className="sr-only">{t('install.accounts.column.actions')}</span>
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {accounts.map((account) => (
          <AccountRow
            key={account.userId}
            account={account}
            self={account.userId === viewerId}
            deleteBusy={deleteBusy}
            format={format}
            t={t}
            {...handlers}
          />
        ))}
      </tbody>
    </table>
  );
}

/**
 * The menu's actions for one account. Each runs with the menu's own trigger, so a dialog returns focus to it. The
 * viewer's own row offers no delete — no account deletes itself, and the server refuses it too.
 */
function rowActions(
  account: DirectoryAccount,
  self: boolean,
  deleteBusy: boolean,
  { onDelete, onRename, onOpenAiApps }: AccountRowHandlers,
  t: Translate,
) {
  const actions: ActionMenuAction[] = [
    {
      key: 'ai-apps',
      label: t('accountAiApps.open'),
      href: adminAccountAiAppsPath(account.userId),
      run: () => onOpenAiApps(account.userId, account.login),
    },
  ];
  if (account.loginRenameable) {
    actions.push({ key: 'rename', label: t('install.accounts.rename.action'), run: (trigger) => onRename(account, trigger) });
  }
  if (!self) {
    actions.push({
      key: 'delete',
      label: t('install.accounts.delete.action'),
      separated: true,
      disabled: deleteBusy,
      run: (trigger) => onDelete(account, trigger),
    });
  }
  return actions;
}

/** One account: the login names the row, with "you" and the instance-administrator grant beside and under it. */
function AccountRow({
  account,
  self,
  deleteBusy,
  format,
  t,
  ...handlers
}: AccountRowHandlers & {
  account: DirectoryAccount;
  self: boolean;
  deleteBusy: boolean;
  format: ActivityFormat;
  t: Translate;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <tr data-install-directory-id={account.userId}>
      <th scope="row" className="py-2 pr-3 text-left align-middle [overflow-wrap:anywhere]">
        <p className="text-row-title font-semibold text-ink">
          <span data-install-login>{account.login}</span>
          {self ? <span className="font-normal text-muted"> ({t('members.you')})</span> : null}
        </p>
        {account.instanceAdmin ? <p className="mt-0.5 text-meta font-normal leading-snug text-muted">{t('instanceAdmin.label')}</p> : null}
      </th>
      <td data-install-activity className="py-2 pr-3 align-middle text-meta tabular-nums text-ink sm:text-small">
        <LastActivity value={account.lastActivityAt} format={format} t={t} />
      </td>
      <td className="py-2 align-middle">
        <ActionMenu
          compact
          vertical
          align="end"
          label={t('members.actions.label', { login: account.login })}
          busy={false}
          triggerRef={triggerRef}
          actions={rowActions(account, self, deleteBusy, handlers, t)}
        />
      </td>
    </tr>
  );
}

/**
 * Date and time in the reader's language and time zone. The two halves wrap between each other in a narrow column,
 * never inside themselves. No value means the server does not know, which is not the same as never.
 */
function LastActivity({ value, format, t }: { value: string | null; format: ActivityFormat; t: Translate }) {
  if (value === null) return <span className="text-muted">{t('install.accounts.lastActivity.unknown')}</span>;
  const at = new Date(value);
  return (
    <time dateTime={value}>
      <span className="whitespace-nowrap">{format.date.format(at)}</span>{' '}
      <span className="whitespace-nowrap">{format.time.format(at)}</span>
    </time>
  );
}
