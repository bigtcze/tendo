import type { MouseEvent, ReactNode, RefObject } from 'react';
import type { Translate } from '../../i18n';
import { MemberListShell } from '../members/MemberListShell';
import { AdminAccountRow } from './AdminAccountRow';
import type { Account } from './adminApi';
import type { RemovalTarget } from './useAccountRemoval';

/**
 * The household's members for an administrator: one flat divided list headed as the Members list, with the roles
 * explanation under it. Each row carries its own actions menu.
 */
export function AdminAccountList({ accounts, viewerId, adminCount, busy, headingRef, stack, nextCursor, onPrevious, onNext, onChange, onReset, onCancelReset, onRemove, formatExpiry, action, t }: {
  accounts: Account[];
  /** The list's own action, beside its heading. */
  action: ReactNode;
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
  return <MemberListShell headingRef={headingRef} stack={stack} cursor={nextCursor} busy={busy} onPrevious={onPrevious} onNext={onNext}
    hasRows={accounts.length > 0} emptyKey="admin.list.empty" action={action} t={t}>
    {accounts.map((account) => (
      <AdminAccountRow key={account.userId} account={account} viewerId={viewerId} adminCount={adminCount} busy={busy} formatExpiry={formatExpiry}
        onChange={onChange} onReset={onReset} onCancelReset={onCancelReset} onRemove={onRemove} t={t} />
    ))}
  </MemberListShell>;
}
