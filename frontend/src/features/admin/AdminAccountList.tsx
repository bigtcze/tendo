import type { MouseEvent, RefObject } from 'react';
import type { Translate } from '../../i18n';
import { CursorPager } from '../../components/ui/cursor-pager';
import { AdminAccountRow } from './AdminAccountRow';
import type { Account } from './adminApi';
import type { RemovalTarget } from './useAccountRemoval';

export function AdminAccountList({ accounts, viewerId, adminCount, busy, headingRef, stack, nextCursor, onPrevious, onNext, onChange, onReset, onCancelReset, onRemove, formatExpiry, t }: {
  accounts: Account[];
  viewerId: string;
  /** The household's advisory admin count; unknown disables nothing. */
  adminCount: number | undefined;
  busy: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  stack: string[];
  nextCursor: string | null;
  onPrevious: (event: MouseEvent<HTMLButtonElement>) => void;
  onNext: (event: MouseEvent<HTMLButtonElement>) => void;
  onChange: (account: Account, trigger: HTMLElement) => void;
  onReset: (account: Account, trigger: HTMLElement) => void;
  onCancelReset: (account: Account) => void;
  onRemove?: (target: RemovalTarget, trigger: HTMLElement) => void;
  formatExpiry: (iso: string) => string;
  t: Translate;
}) {
  return <section role="region" aria-labelledby="admin-accounts-heading" className="mt-6 sm:mt-8">
    <h2 id="admin-accounts-heading" ref={headingRef} tabIndex={-1} className="text-h2 text-ink outline-none">{t('admin.list.title')}</h2>
    {accounts.length
      ? <ul aria-labelledby="admin-accounts-heading" className="mt-2 divide-y divide-line border-t border-line">
        {accounts.map((account) => (
          <AdminAccountRow key={account.userId} account={account} viewerId={viewerId} adminCount={adminCount} busy={busy} formatExpiry={formatExpiry}
            onChange={onChange} onReset={onReset} onCancelReset={onCancelReset} onRemove={onRemove} t={t} />
        ))}
      </ul>
      : <p className="mt-2 border-t border-line pt-3 text-body text-muted">{t('admin.list.empty')}</p>}
    <p className="mt-3 max-w-prose text-small text-muted">{t('admin.list.explained')}</p>
    {stack.length > 0 || nextCursor
      ? <CursorPager kind="account" stack={stack} cursor={nextCursor} busy={busy} onPrevious={onPrevious} onNext={onNext} t={t} />
      : null}
  </section>;
}
