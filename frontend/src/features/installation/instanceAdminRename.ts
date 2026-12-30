import { api } from '../../lib/api';
import { problemCode, refusal } from './instanceAdminApi';

const renamePath = '/api/v1/admin/accounts/{userId}';

/** The outcome of renaming an account's login (ADR 0028). `ok` carries the login the server now stores. */
export type AdminAccountRename =
  | { kind: 'ok'; login: string }
  /** The stored login is no longer the one the reader saw: the list must be read again, nothing changed. */
  | { kind: 'changed' }
  /** A local password exists, so the account is not renameable here. */
  | { kind: 'notRenameable' }
  /** The new login is held by another live account: the login field answers it. */
  | { kind: 'unavailable' }
  /** The new login does not match the login pattern: the login field answers it. */
  | { kind: 'invalid'; code: 'invalid_format' }
  | { kind: 'unauthenticated' | 'forbidden' | 'notFound' | 'rejected' | 'error' };

const renameConflicts: Readonly<Record<string, AdminAccountRename>> = {
  login_changed: { kind: 'changed' },
  login_not_renameable: { kind: 'notRenameable' },
  login_unavailable: { kind: 'unavailable' },
};

/**
 * Renames an installation account's login. Only the login changes: the account, its sign-ins, memberships and data
 * stay. `currentLogin` is the precondition: the server compares it exactly and changes nothing when the stored login
 * has moved on, so a stale list cannot rename the wrong thing.
 */
export async function renameAdminAccount(userId: string, login: string, currentLogin: string): Promise<AdminAccountRename> {
  try {
    const { data, error, response } = await api.PATCH(renamePath, {
      params: { path: { userId } },
      body: { login, currentLogin },
    });
    if (data && response.status === 200) return { kind: 'ok', login: data.login };
    if (response.status === 422) {
      const { field, code } = (error ?? {}) as { field?: unknown; code?: unknown };
      if (field === 'login' && code === 'invalid_format') return { kind: 'invalid', code };
      return { kind: 'rejected' };
    }
    if (response.status === 409) return renameConflicts[problemCode(error) ?? ''] ?? { kind: 'rejected' };
    return refusal(response.status, problemCode(error)) ?? { kind: 'error' };
  } catch {
    /* the common unavailable state */
  }
  return { kind: 'error' };
}
