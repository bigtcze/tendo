import type { components } from '../../../../api/generated/api';
import { api } from '../../lib/api';

export type Account = components['schemas']['Account'];
export type AccountRole = components['schemas']['AccountRole'];
export type PasswordResetCreated = components['schemas']['PasswordResetCreated'];

const PAGE_SIZE = 50;
const householdPath = '/api/v1/households/{householdId}';
const accountsPath = '/api/v1/households/{householdId}/accounts';
const accountPath = '/api/v1/households/{householdId}/accounts/{userId}';
const passwordResetPath = '/api/v1/households/{householdId}/accounts/{userId}/password-reset';

function problemCode(error: unknown): string | undefined {
  return (error as { code?: string } | undefined)?.code;
}
/** The account routes answer `admin_required` for a member; the legacy `owner_required` belongs to invitations only. */
function isAdminRequired(code: string | undefined): boolean {
  return code === 'admin_required';
}

export type AccountPage = { kind: 'ok'; items: Account[]; nextCursor: string | null } | { kind: 'unauthenticated' | 'forbidden' | 'rejected' | 'notFound' | 'error' };

export async function listAccounts(householdId: string, cursor?: string, signal?: AbortSignal): Promise<AccountPage> {
  try {
    const { data, error, response } = await api.GET(accountsPath, {
      params: { path: { householdId }, query: { limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) } },
      signal,
    });
    if (data && response.status === 200) return { kind: 'ok', items: data.items, nextCursor: data.nextCursor };
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 403) return isAdminRequired(problemCode(error)) ? { kind: 'forbidden' } : { kind: 'rejected' };
    if (response.status === 404) return { kind: 'notFound' };
  } catch {
    // An abandoned read is discarded by the query layer; it must not show as the unavailable state.
  }
  return { kind: 'error' };
}

export type AccountRead = { kind: 'ok'; account: Account; etag: string } | { kind: 'unauthenticated' | 'forbidden' | 'notFound' | 'rejected' | 'error' };

/**
 * Reads the household the caller already belongs to for their own membership
 * version. The account read is admin-only, so this is the only tag a plain
 * member can obtain before leaving; it is re-read immediately before the DELETE
 * rather than reused from a stale screen.
 */
export type ViewerMembershipRead = { kind: 'ok'; etag: string } | { kind: 'unauthenticated' | 'forbidden' | 'notFound' | 'rejected' | 'error' };

export async function readViewerMembership(householdId: string): Promise<ViewerMembershipRead> {
  try {
    const { data, response } = await api.GET(householdPath, { params: { path: { householdId } } });
    if (data && response.status === 200) return { kind: 'ok', etag: `"${data.viewerMembershipVersion}"` };
    if (response.status === 401) return { kind: 'unauthenticated' };
    // The household read never answers 403: a non-member gets the uniform 404.
    if (response.status === 403) return { kind: 'rejected' };
    if (response.status === 404) return { kind: 'notFound' };
  } catch { /* fall through */ }
  return { kind: 'error' };
}

/** Reads one account for a fresh membership version; the role change must quote that exact strong tag. */
export async function readAccount(householdId: string, userId: string): Promise<AccountRead> {
  try {
    const { data, error, response } = await api.GET(accountPath, { params: { path: { householdId, userId } } });
    const etag = response.headers.get('ETag');
    if (data && response.status === 200 && etag) return { kind: 'ok', account: data, etag };
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 403) return isAdminRequired(problemCode(error)) ? { kind: 'forbidden' } : { kind: 'rejected' };
    if (response.status === 404) return { kind: 'notFound' };
  } catch { /* fall through */ }
  return { kind: 'error' };
}

export type RoleChange =
  | { kind: 'ok'; account: Account }
  | { kind: 'lastAdmin' }
  | { kind: 'stale' }
  | { kind: 'unauthenticated' | 'forbidden' | 'notFound' | 'rejected' | 'error' };

export async function changeAccountRole(householdId: string, userId: string, role: AccountRole, etag: string): Promise<RoleChange> {
  try {
    const { data, error, response } = await api.PATCH(accountPath, {
      params: { path: { householdId, userId }, header: { 'If-Match': etag } },
      body: { role },
    });
    if (data && response.status === 200) return { kind: 'ok', account: data };
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 403) return isAdminRequired(problemCode(error)) ? { kind: 'forbidden' } : { kind: 'rejected' };
    if (response.status === 404) return { kind: 'notFound' };
    if (response.status === 409 && problemCode(error) === 'last_admin') return { kind: 'lastAdmin' };
    if (response.status === 409) return { kind: 'rejected' };
    if (response.status === 412) return { kind: 'stale' };
  } catch { /* fall through */ }
  return { kind: 'error' };
}

export type DirectAdd =
  | { kind: 'added' | 'unchanged'; account: Account }
  /** The account already belongs here as a household administrator, so nothing changed. */
  | { kind: 'alreadyAdmin' }
  /** No account with exactly this username can be added. */
  | { kind: 'accountNotFound' }
  /** Open registration is on, which turns direct adding off (ADR 0029). */
  | { kind: 'unavailable' }
  | { kind: 'unauthenticated' | 'forbidden' | 'notFound' | 'rateLimited' | 'rejected' | 'error' };

function directAddRefusal(status: number, code: string | undefined): DirectAdd {
  if (status === 401) return { kind: 'unauthenticated' };
  if (status === 403) return { kind: isAdminRequired(code) ? 'forbidden' : 'rejected' };
  if (status === 404) return { kind: code === 'account_not_found' ? 'accountNotFound' : 'notFound' };
  if (status === 409 && code === 'already_member') return { kind: 'alreadyAdmin' };
  if (status === 409 && code === 'direct_assignment_unavailable') return { kind: 'unavailable' };
  if (status === 429) return { kind: 'rateLimited' };
  return { kind: 'error' };
}

/** Adds an existing account to the household as a member. The username must match exactly; there is no search. */
export async function addAccount(householdId: string, login: string): Promise<DirectAdd> {
  try {
    const { data, error, response } = await api.POST(accountsPath, {
      // Browsers set Origin themselves and ignore the value; it only satisfies the generated type.
      params: { path: { householdId }, header: { Origin: window.location.origin } },
      body: { login },
    });
    if (data && response.status === 201) return { kind: 'added', account: data };
    if (data && response.status === 200) return { kind: 'unchanged', account: data };
    return directAddRefusal(response.status, problemCode(error));
  } catch { /* fall through */ }
  return { kind: 'error' };
}

export type AccountRemoval =
  | { kind: 'ok' }
  | { kind: 'lastAdmin' }
  | { kind: 'stale' }
  | { kind: 'unauthenticated' | 'forbidden' | 'notFound' | 'rejected' | 'error' };

/**
 * Removes one membership (the account's own is "leave"). Nothing comes back but the status, and the required
 * If-Match quotes the same strong membership version a role change would: a stale tag changes nothing.
 */
export async function removeAccount(householdId: string, userId: string, etag: string): Promise<AccountRemoval> {
  try {
    const { error, response } = await api.DELETE(accountPath, {
      params: { path: { householdId, userId }, header: { 'If-Match': etag } },
    });
    if (response.status === 204) return { kind: 'ok' };
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 403) return isAdminRequired(problemCode(error)) ? { kind: 'forbidden' } : { kind: 'rejected' };
    if (response.status === 404) return { kind: 'notFound' };
    if (response.status === 409 && problemCode(error) === 'last_admin') return { kind: 'lastAdmin' };
    if (response.status === 409) return { kind: 'rejected' };
    if (response.status === 412) return { kind: 'stale' };
  } catch { /* fall through */ }
  return { kind: 'error' };
}

export type PasswordResetIssue =
  | { kind: 'issued'; reset: PasswordResetCreated }
  | { kind: 'self' | 'noLocalPassword' | 'notPermitted' }
  | { kind: 'unauthenticated' | 'forbidden' | 'notFound' | 'rateLimited' | 'unavailable' | 'rejected' };

/** Issues a single-use link; the raw token appears only in this 201 response and is never stored by the client. */
export async function issuePasswordReset(householdId: string, userId: string): Promise<PasswordResetIssue> {
  try {
    const { data, error, response } = await api.POST(passwordResetPath, {
      params: { path: { householdId, userId } },
      body: {},
    });
    if (data && response.status === 201) return { kind: 'issued', reset: data };
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 403) return isAdminRequired(problemCode(error)) ? { kind: 'forbidden' } : { kind: 'rejected' };
    if (response.status === 404) return { kind: 'notFound' };
    if (response.status === 409) {
      const code = problemCode(error);
      if (code === 'cannot_reset_self') return { kind: 'self' };
      if (code === 'no_local_password') return { kind: 'noLocalPassword' };
      if (code === 'password_reset_not_permitted') return { kind: 'notPermitted' };
      return { kind: 'rejected' };
    }
    if (response.status === 429) return { kind: 'rateLimited' };
  } catch { /* fall through */ }
  return { kind: 'unavailable' };
}

export type PasswordResetCancel =
  | { kind: 'ok' }
  | { kind: 'self' | 'notPermitted' }
  | { kind: 'unauthenticated' | 'forbidden' | 'notFound' | 'rateLimited' | 'unavailable' | 'rejected' };

/** Cancels the outstanding link; the server also answers 204 when there was nothing left to cancel. */
export async function cancelPasswordReset(householdId: string, userId: string): Promise<PasswordResetCancel> {
  try {
    const { error, response } = await api.DELETE(passwordResetPath, { params: { path: { householdId, userId } } });
    if (response.status === 204) return { kind: 'ok' };
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 403) return isAdminRequired(problemCode(error)) ? { kind: 'forbidden' } : { kind: 'rejected' };
    if (response.status === 404) return { kind: 'notFound' };
    if (response.status === 409 && problemCode(error) === 'cannot_reset_self') return { kind: 'self' };
    if (response.status === 409 && problemCode(error) === 'password_reset_not_permitted') return { kind: 'notPermitted' };
    if (response.status === 409) return { kind: 'rejected' };
    if (response.status === 429) return { kind: 'rateLimited' };
  } catch { /* fall through */ }
  return { kind: 'unavailable' };
}

export type HouseholdEtagRead =
  | { kind: 'ok'; household: components['schemas']['Household']; etag: string }
  | { kind: 'unauthenticated' | 'forbidden' | 'notFound' | 'rejected' | 'error' };

/** Reads the household for its strong resource version; an update or delete quotes exactly that tag in If-Match. */
export async function readHouseholdEtag(householdId: string): Promise<HouseholdEtagRead> {
  try {
    const { data, error, response } = await api.GET(householdPath, { params: { path: { householdId } } });
    const etag = response.headers.get('ETag');
    if (data && response.status === 200 && etag) return { kind: 'ok', household: data, etag };
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 403) return isAdminRequired(problemCode(error)) ? { kind: 'forbidden' } : { kind: 'rejected' };
    if (response.status === 404) return { kind: 'notFound' };
  } catch { /* fall through */ }
  return { kind: 'error' };
}

export type HouseholdUpdate =
  | { kind: 'ok'; household: components['schemas']['Household'] }
  | { kind: 'invalid'; field: 'name'; code: 'invalid_length' | 'invalid_characters' }
  | { kind: 'invalid'; field: 'timezone'; code: 'invalid_iana_timezone' }
  | { kind: 'stale' }
  | { kind: 'unauthenticated' | 'forbidden' | 'notFound' | 'rejected' | 'error' };

/** Exactly one field is sent: a rename sends the name, a zone change sends the timezone. The one declaration both screens share. */
export type HouseholdChange = { name: string } | { timezone: string };

/** A 422 that names a field and a code the field allows; anything else is a rejection that changed nothing. */
function updateInvalid(error: unknown): HouseholdUpdate {
  const field = (error as { field?: string } | undefined)?.field;
  const code = problemCode(error);
  if (field === 'name' && (code === 'invalid_length' || code === 'invalid_characters')) return { kind: 'invalid', field, code };
  if (field === 'timezone' && code === 'invalid_iana_timezone') return { kind: 'invalid', field, code };
  return { kind: 'rejected' };
}

/**
 * Changes a household's name or timezone with the server's rules. A 422 names the field and its code, so the caller
 * can answer on that field; any other 422 is a rejection that changed nothing.
 */
export async function updateHousehold(householdId: string, change: HouseholdChange, etag: string): Promise<HouseholdUpdate> {
  try {
    const { data, error, response } = await api.PATCH(householdPath, {
      params: { path: { householdId }, header: { 'If-Match': etag } },
      body: change,
    });
    if (data && response.status === 200) return { kind: 'ok', household: data };
    if (response.status === 422) return updateInvalid(error);
    if (response.status === 412) return { kind: 'stale' };
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 403) return isAdminRequired(problemCode(error)) ? { kind: 'forbidden' } : { kind: 'rejected' };
    if (response.status === 404) return { kind: 'notFound' };
  } catch { /* fall through */ }
  return { kind: 'error' };
}

export type HouseholdDeletion =
  | { kind: 'ok' }
  /** The last remaining household cannot be deleted; nothing changed. */
  | { kind: 'lastHousehold' }
  | { kind: 'stale' }
  | { kind: 'unauthenticated' | 'forbidden' | 'notFound' | 'rejected' | 'error' };

/** Permanently deletes a household. Only the status comes back; a stale tag or the last household changes nothing. */
export async function deleteHousehold(householdId: string, etag: string): Promise<HouseholdDeletion> {
  try {
    const { error, response } = await api.DELETE(householdPath, {
      params: { path: { householdId }, header: { 'If-Match': etag } },
    });
    if (response.status === 204) return { kind: 'ok' };
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 403) return isAdminRequired(problemCode(error)) ? { kind: 'forbidden' } : { kind: 'rejected' };
    if (response.status === 404) return { kind: 'notFound' };
    if (response.status === 409 && problemCode(error) === 'last_household') return { kind: 'lastHousehold' };
    if (response.status === 409) return { kind: 'rejected' };
    if (response.status === 412) return { kind: 'stale' };
  } catch { /* fall through */ }
  return { kind: 'error' };
}

/** The one sign-in word a row states; both the household and the installation account shapes carry the facts. */
export function signInMethod(account: Pick<Account, 'signInMethods'>): 'password' | 'oidc' | 'both' | 'none' {
  const { password, oidc } = account.signInMethods;
  if (password && oidc) return 'both';
  if (password) return 'password';
  if (oidc) return 'oidc';
  return 'none';
}
