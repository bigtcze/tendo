import type { AccountRole } from './adminApi';

/**
 * Whether this membership is the household's only administrator, as the last household read says. It is advisory:
 * the server still refuses a demotion, removal or leave that would leave no administrator (`409 last_admin`). An
 * unknown count (absent from the response) never disables anything.
 */
export function isSoleAdmin(role: AccountRole, adminCount: number | undefined): boolean {
  return role === 'admin' && adminCount === 1;
}
