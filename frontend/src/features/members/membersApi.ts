import type { components } from '../../../../api/generated/api';
import { api } from '../../lib/api';

export type Member = components['schemas']['Member'];
export type Invitation = components['schemas']['Invitation'];
export type InvitationCreated = components['schemas']['InvitationCreated'];
const PAGE_SIZE = 50;
const membersPath = '/api/v1/households/{householdId}/members';
const invitationsPath = '/api/v1/households/{householdId}/invitations';

export type PageResult<T> = { kind: 'ok'; items: T[]; nextCursor: string | null } | { kind: 'unauthenticated' | 'forbidden' | 'rejected' | 'notFound' | 'error' };

function problemCode(error: unknown): string | undefined { return (error as { code?: string } | undefined)?.code; }
/** Invitation routes use the legacy `owner_required`; newer admin-only routes use `admin_required`. */
function isAdminRequired(code: string | undefined): boolean { return code === 'owner_required' || code === 'admin_required'; }

export async function listMembers(householdId: string, cursor?: string, signal?: AbortSignal): Promise<PageResult<Member>> {
  try {
    const { data, error, response } = await api.GET(membersPath, { params: { path: { householdId }, query: { limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) } }, signal });
    if (data && response.status === 200) return { kind: 'ok', items: data.items, nextCursor: data.nextCursor };
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 403) return isAdminRequired(problemCode(error)) ? { kind: 'forbidden' } : { kind: 'rejected' };
    if (response.status === 404) return { kind: 'notFound' };
  } catch (error) {
    // An abandoned read is discarded by the query layer; it must not show as the unavailable state.
    if (signal?.aborted) throw error;
  }
  return { kind: 'error' };
}

/** Lists invitations an administrator can still act on or needs as history; expired pending links are hidden server-side before paging. */
export async function listInvitations(householdId: string, cursor?: string, signal?: AbortSignal): Promise<PageResult<Invitation>> {
  try {
    const { data, error, response } = await api.GET(invitationsPath, { params: { path: { householdId }, query: { limit: PAGE_SIZE, includeExpired: false, ...(cursor ? { cursor } : {}) } }, signal });
    if (data && response.status === 200) return { kind: 'ok', items: data.items, nextCursor: data.nextCursor };
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 403) return isAdminRequired(problemCode(error)) ? { kind: 'forbidden' } : { kind: 'rejected' };
    if (response.status === 404) return { kind: 'notFound' };
  } catch (error) {
    // An abandoned read is discarded by the query layer; it must not show as the unavailable state.
    if (signal?.aborted) throw error;
  }
  return { kind: 'error' };
}

export type CreateInvitationResult = { kind: 'created'; invitation: InvitationCreated } | { kind: 'existing'; invitation: Invitation } | { kind: 'unauthenticated' | 'forbidden' | 'rejected' | 'notFound' | 'error' };
export async function createInvitation(householdId: string, idempotencyKey: string): Promise<CreateInvitationResult> {
  try {
    const { data, error, response } = await api.POST(invitationsPath, {
      params: { path: { householdId }, header: { 'Idempotency-Key': idempotencyKey } }, body: {},
    });
    if (response.status === 201 && data && 'token' in data) return { kind: 'created', invitation: data };
    if (response.status === 200 && data) return { kind: 'existing', invitation: data };
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 403) return isAdminRequired(problemCode(error)) ? { kind: 'forbidden' } : { kind: 'rejected' };
    if (response.status === 404) return { kind: 'notFound' };
  } catch { /* key can be replayed to recover an uncertain outcome */ }
  return { kind: 'error' };
}

export async function revokeInvitation(householdId: string, invitationId: string): Promise<'ok' | 'unauthenticated' | 'forbidden' | 'rejected' | 'notFound' | 'error'> {
  try {
    const { error, response } = await api.DELETE('/api/v1/households/{householdId}/invitations/{invitationId}', { params: { path: { householdId, invitationId } } });
    if (response.status === 204) return 'ok';
    if (response.status === 401) return 'unauthenticated';
    if (response.status === 403) return isAdminRequired(problemCode(error)) ? 'forbidden' : 'rejected';
    if (response.status === 404) return 'notFound';
  } catch { /* fall through */ }
  return 'error';
}

/** `already_member` is the only invitation conflict: joining a second household is an ordinary success. */
export type AcceptResult = 'ok' | 'invalid' | 'alreadyMember' | 'unauthenticated' | 'rateLimited' | 'error';
function conflictCode(error: unknown): string | undefined { return (error as { code?: string } | undefined)?.code; }
export async function acceptInvitationAsCurrentUser(token: string): Promise<AcceptResult> {
  try {
    const { error, response } = await api.POST('/api/v1/invitations/accept', { body: { token } });
    if (response.status === 201) return 'ok';
    if (response.status === 404) return 'invalid';
    if (response.status === 401) return 'unauthenticated';
    if (response.status === 429) return 'rateLimited';
    if (response.status === 409 && conflictCode(error) === 'already_member') return 'alreadyMember';
  } catch { /* fall through */ }
  return 'error';
}

export async function acceptNewAccount(token: string, login: string, password: string): Promise<{ kind: 'ok' | 'invalid' | 'loginTaken' | 'invalidField' | 'rateLimited' | 'unavailable' | 'error'; field?: 'login' | 'password' }> {
  try {
    const { data, error, response } = await api.POST('/api/v1/auth/invitations/accept', { body: { token, login, password } });
    if (data && response.status === 201) return { kind: 'ok' };
    if (response.status === 404) return { kind: 'invalid' };
    if (response.status === 409 && conflictCode(error) === 'login_unavailable') return { kind: 'loginTaken' };
    if (response.status === 422) {
      const field = (error as { field?: unknown } | undefined)?.field;
      if (field === 'login' || field === 'password') return { kind: 'invalidField', field };
      return { kind: 'error' };
    }
    if (response.status === 429) return { kind: 'rateLimited' };
    return { kind: 'unavailable' };
  } catch { return { kind: 'unavailable' }; }
}
