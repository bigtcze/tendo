import type { components } from '../../../../api/generated/api';
import { api } from '../../lib/api';

export type AiAppsSettings = components['schemas']['McpInstallationPolicy'];
export type AiAppsAccess = components['schemas']['McpScopeList'][number];
export type AccountAiApps = components['schemas']['McpAccountPolicy'];
export type AccountAiAppsUpdate = components['schemas']['McpAccountPolicyUpdate'];
export type AiAppsDraft = { enabled: boolean; defaultAccountEnabled: boolean; defaultMaxScopes: AiAppsAccess[] };
export type PersonalPermissions = components['schemas']['McpPersonalPermissions'];
export type HouseholdPermissions = components['schemas']['HouseholdMcpPermissions'];
/** The read and change values a person or a household saves; both routes take the same shape. */
export type PermissionsUpdate = components['schemas']['McpPersonalPermissionsUpdate'];

const installationPath = '/api/v1/admin/mcp-policy';
const accountPath = '/api/v1/admin/accounts/{userId}/mcp-policy';
const personalPath = '/api/v1/mcp/permissions';
const householdPath = '/api/v1/households/{householdId}/mcp-permissions';
const adminHouseholdPath = '/api/v1/admin/households/{householdId}/mcp-permissions';

/**
 * Refusals every AI apps read and write can answer; only a missing administrator role makes a 403 the calm refusal.
 * `notFound` is only ever the account a per-account route names: the other routes have no such answer.
 */
type Refusal = { kind: 'unauthenticated' | 'forbidden' | 'rejected' | 'notFound' };

export type VersionedRead<T> =
  | { kind: 'ok'; value: T; version: string }
  | Refusal
  | { kind: 'error' };

export type VersionedSave<T> =
  | { kind: 'ok'; value: T; version: string }
  /** Someone saved in between: nothing was changed and the screen has to read the settings again. */
  | { kind: 'stale' }
  /** Saved, but the answer lacked the version; the screen reads the settings again before another save. */
  | { kind: 'savedUnversioned' }
  /** The server refused the access value itself; the field says what to fix. */
  | { kind: 'invalidAccess' }
  /** Too many saves in a minute; nothing was changed. */
  | { kind: 'rateLimited' }
  | Refusal
  | { kind: 'error' };

type Answer<T> = { data?: T; error?: unknown; response: Response };

function refusal(status: number, error: unknown, account: boolean): Refusal | null {
  if (status === 401) return { kind: 'unauthenticated' };
  if (status === 403) {
    const code = (error as { code?: string } | undefined)?.code;
    return code === 'instance_admin_required' || code === 'admin_required' ? { kind: 'forbidden' } : { kind: 'rejected' };
  }
  if (status === 404 && account) return { kind: 'notFound' };
  return null;
}

/** A 200 without its version is unusable: a save naming no version could only be refused or be blind. */
function readAnswer<T>({ data, error, response }: Answer<T>, account: boolean): VersionedRead<T> {
  const version = response.headers.get('ETag');
  if (data && response.status === 200 && version) return { kind: 'ok', value: data, version };
  const refused = refusal(response.status, error, account);
  if (refused) return refused;
  // 503 is the server's own fault and worth retrying; any other answer is a refusal a retry would only repeat.
  if (response.status >= 400 && response.status < 500) return { kind: 'rejected' };
  return { kind: 'error' };
}

function saveAnswer<T>({ data, error, response }: Answer<T>, account: boolean): VersionedSave<T> {
  const version = response.headers.get('ETag');
  if (data && response.status === 200 && version) return { kind: 'ok', value: data, version };
  // Saved, but without the version the next save needs: reading again shows what is stored and fetches it.
  if (response.status === 200) return { kind: 'savedUnversioned' };
  const refused = refusal(response.status, error, account);
  if (refused) return refused;
  if (response.status === 412) return { kind: 'stale' };
  if (response.status === 422) return { kind: 'invalidAccess' };
  if (response.status === 429) return { kind: 'rateLimited' };
  if (response.status >= 400 && response.status < 500) return { kind: 'rejected' };
  return { kind: 'error' };
}

/**
 * A request that never got an answer is the common unavailable state. An abandoned read is discarded by the query layer
 * before its answer is used, so it needs no case of its own here.
 */
async function answered<R>(call: () => Promise<R>): Promise<R | { kind: 'error' }> {
  try {
    return await call();
  } catch {
    return { kind: 'error' };
  }
}

// Browsers set Origin themselves and ignore the value below; it only satisfies the generated type.
const writeHeaders = (version: string) => ({ Origin: window.location.origin, 'If-Match': version });

/** The installation's AI app settings and the version a save has to name. */
export function readAiAppsSettings(signal?: AbortSignal): Promise<VersionedRead<AiAppsSettings>> {
  return answered(async () => readAnswer(await api.GET(installationPath, { signal }), false));
}

/** Replaces the installation's settings, naming the version they were read at. */
export function saveAiAppsSettings(draft: AiAppsDraft, version: string): Promise<VersionedSave<AiAppsSettings>> {
  return answered(async () => saveAnswer(
    await api.PUT(installationPath, { params: { header: writeHeaders(version) }, body: draft }),
    false,
  ));
}

/** One account's AI apps: the administrator's choice, the owner's own and what apps may do now. */
export function readAccountAiApps(userId: string, signal?: AbortSignal): Promise<VersionedRead<AccountAiApps>> {
  return answered(async () => readAnswer(await api.GET(accountPath, { params: { path: { userId } }, signal }), true));
}

/** Replaces the administrator's choice for one account; the owner's own choice is never changed here. */
export function saveAccountAiApps(userId: string, update: AccountAiAppsUpdate, version: string): Promise<VersionedSave<AccountAiApps>> {
  return answered(async () => saveAnswer(
    await api.PUT(accountPath, { params: { path: { userId }, header: writeHeaders(version) }, body: update }),
    true,
  ));
}

/** A permission form offers only values the server takes, so a refused value is a refused save like any other. */
function savePermissionsAnswer<T>(answer: Answer<T>): VersionedSave<T> {
  const result = saveAnswer(answer, false);
  return result.kind === 'invalidAccess' ? { kind: 'rejected' } : result;
}

const inHousehold = (householdId: string | null) => (householdId === null ? {} : { householdId });

/** The signed-in person's own permissions, with what applies in the household named (or in none). */
export function readPersonalPermissions(householdId: string | null, signal?: AbortSignal): Promise<VersionedRead<PersonalPermissions>> {
  return answered(async () => readAnswer(
    await api.GET(personalPath, { params: { query: inHousehold(householdId) }, signal }),
    false,
  ));
}

/** Replaces the person's own values, which apply in every household; the household only selects the answer. */
export function savePersonalPermissions(householdId: string | null, update: PermissionsUpdate, version: string): Promise<VersionedSave<PersonalPermissions>> {
  return answered(async () => savePermissionsAnswer(await api.PUT(personalPath, {
    params: { query: inHousehold(householdId), header: writeHeaders(version) }, body: update,
  })));
}

/** One household's permissions, readable by its members. */
export function readHouseholdPermissions(householdId: string, signal?: AbortSignal): Promise<VersionedRead<HouseholdPermissions>> {
  return answered(async () => readAnswer(await api.GET(householdPath, { params: { path: { householdId } }, signal }), false));
}

/** Replaces the household's values; only its administrators may. */
export function saveHouseholdPermissions(householdId: string, update: PermissionsUpdate, version: string): Promise<VersionedSave<HouseholdPermissions>> {
  return answered(async () => savePermissionsAnswer(await api.PUT(householdPath, {
    params: { path: { householdId }, header: writeHeaders(version) }, body: update,
  })));
}

/** The same household values for an instance administrator, who needs no membership in that household. */
export function readAdminHouseholdPermissions(householdId: string, signal?: AbortSignal): Promise<VersionedRead<HouseholdPermissions>> {
  return answered(async () => readAnswer(await api.GET(adminHouseholdPath, { params: { path: { householdId } }, signal }), false));
}

export function saveAdminHouseholdPermissions(householdId: string, update: PermissionsUpdate, version: string): Promise<VersionedSave<HouseholdPermissions>> {
  return answered(async () => savePermissionsAnswer(await api.PUT(adminHouseholdPath, {
    params: { path: { householdId }, header: writeHeaders(version) }, body: update,
  })));
}

export type AiAppsChange = components['schemas']['McpPolicyEvent'];

/** `forbidden` is only the installation grant; any other failure is worth a retry, and nothing else is refused here. */
export type AiAppsChangesPage =
  | { kind: 'ok'; items: AiAppsChange[]; nextCursor: string | null }
  | { kind: 'unauthenticated' | 'forbidden' | 'unavailable' };

const CHANGES_PAGE_SIZE = 20;

/** One newest-first page of every change to AI apps: installation, account, household and personal. */
export async function listAiAppsChanges(cursor?: string, signal?: AbortSignal): Promise<AiAppsChangesPage> {
  try {
    const { data, error, response } = await api.GET('/api/v1/admin/mcp-policy-events', {
      params: { query: { limit: CHANGES_PAGE_SIZE, ...(cursor ? { cursor } : {}) } },
      signal,
    });
    if (data && response.status === 200) return { kind: 'ok', items: data.items, nextCursor: data.nextCursor ?? null };
    const refused = refusal(response.status, error, false);
    if (refused?.kind === 'unauthenticated' || refused?.kind === 'forbidden') return { kind: refused.kind };
  } catch {
    // An abandoned read is discarded by the query layer before its answer is used.
  }
  return { kind: 'unavailable' };
}
