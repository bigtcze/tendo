import type { components } from '../../../../api/generated/api';
import { api } from '../../lib/api';

export type Session = components['schemas']['Session'];

export type SessionResult = { kind: 'signedIn'; session: Session } | { kind: 'signedOut' } | { kind: 'error' };

export async function fetchSession(): Promise<SessionResult> {
  try {
    const { data, response } = await api.GET('/api/v1/session');
    if (data && response.status === 200) return { kind: 'signedIn', session: data };
    if (response.status === 401) return { kind: 'signedOut' };
  } catch {
    // Network failure falls through to the error state.
  }
  return { kind: 'error' };
}

export type SetupResult = 'required' | 'complete' | 'error';

export async function fetchSetupRequired(): Promise<SetupResult> {
  try {
    const { data } = await api.GET('/api/v1/auth/setup');
    if (data) return data.required ? 'required' : 'complete';
  } catch {
    // fall through
  }
  return 'error';
}

export type SetupField = components['schemas']['ValidationProblem']['field'];

export type SetupInput = components['schemas']['SetupRequest'] & { token: string };

export type CreateOwnerResult =
  | { kind: 'ok' }
  | { kind: 'badToken' }
  | { kind: 'invalidField'; field: SetupField }
  | { kind: 'alreadySetUp' }
  | { kind: 'setupDisabled' }
  | { kind: 'rateLimited' }
  | { kind: 'unavailable' };

const setupFields: readonly string[] = ['login', 'password', 'householdName', 'timezone'];

async function problemBody(response: Response): Promise<{ code?: unknown; field?: unknown }> {
  try {
    const body: unknown = await response.json();
    return typeof body === 'object' && body !== null ? body : {};
  } catch {
    return {};
  }
}

export async function createOwner(input: SetupInput): Promise<CreateOwnerResult> {
  try {
    const { token, ...body } = input;
    // The setup token header is a security scheme, so the generated types don't list it.
    // Browsers set Origin themselves and ignore this value; it only satisfies the generated type.
    const header = { Origin: window.location.origin, 'X-Tendo-Setup-Token': token };
    const { response, error } = await api.PUT('/api/v1/auth/setup', {
      body,
      params: { header },
    });
    if (response.status === 201) return { kind: 'ok' };
    if (response.status === 401) return { kind: 'badToken' };
    if (response.status === 409) return { kind: 'alreadySetUp' };
    if (response.status === 429) return { kind: 'rateLimited' };
    if (response.status === 422) {
      const { field } = (error ?? {}) as { field?: unknown };
      if (typeof field === 'string' && setupFields.includes(field)) {
        return { kind: 'invalidField', field: field as SetupField };
      }
    }
    if (response.status === 503) {
      const { code } = (error ?? (await problemBody(response))) as { code?: unknown };
      if (code === 'setup_unavailable') return { kind: 'setupDisabled' };
    }
  } catch {
    // fall through
  }
  return { kind: 'unavailable' };
}

export type LoginResult =
  | { kind: 'ok'; session: Session }
  | { kind: 'invalid' }
  | { kind: 'rateLimited' }
  | { kind: 'unavailable' };

export async function login(loginName: string, password: string): Promise<LoginResult> {
  try {
    const { data, response } = await api.POST('/api/v1/session', {
      body: { login: loginName, password },
      // Browsers set Origin themselves and ignore this value; it only satisfies the generated type.
      params: { header: { Origin: window.location.origin } },
    });
    if (data && response.status === 201) return { kind: 'ok', session: data };
    if (response.status === 401) return { kind: 'invalid' };
    if (response.status === 429) return { kind: 'rateLimited' };
  } catch {
    // fall through
  }
  return { kind: 'unavailable' };
}

/**
 * Whether this installation accepts new accounts. `unknown` when the read failed (network or non-200): the server did
 * not say, so it must not read as closed. Sign-in itself never depends on this answer.
 */
export type RegistrationAvailability = 'enabled' | 'disabled' | 'unknown';

export async function fetchRegistrationEnabled(): Promise<RegistrationAvailability> {
  try {
    const { data, response } = await api.GET('/api/v1/auth/registration');
    if (data && response.status === 200) return data.enabled ? 'enabled' : 'disabled';
  } catch {
    // Network failure falls through to unknown.
  }
  return 'unknown';
}

export type RegistrationField = 'login' | 'password';

export type RegistrationResult =
  | { kind: 'ok'; session: Session }
  | { kind: 'invalidField'; field: RegistrationField }
  | { kind: 'loginTaken' }
  | { kind: 'disabled' }
  | { kind: 'rateLimited' }
  | { kind: 'unavailable' };

/** Creates a self-registered account and signs it in; the session reports onboardingRequired until a household exists. */
export async function registerAccount(loginName: string, password: string): Promise<RegistrationResult> {
  try {
    const { data, error, response } = await api.POST('/api/v1/auth/registration', {
      body: { login: loginName, password },
      // Browsers set Origin themselves and ignore this value; it only satisfies the generated type.
      params: { header: { Origin: window.location.origin } },
    });
    if (data && response.status === 201) return { kind: 'ok', session: data };
    if (response.status === 404) return { kind: 'disabled' };
    if (response.status === 409) return { kind: 'loginTaken' };
    if (response.status === 429) return { kind: 'rateLimited' };
    if (response.status === 422) {
      const { field } = (error ?? {}) as { field?: unknown };
      if (field === 'login' || field === 'password') return { kind: 'invalidField', field };
    }
  } catch {
    // fall through
  }
  return { kind: 'unavailable' };
}

export type HouseholdField = 'householdName' | 'timezone';

export type HouseholdResult =
  | { kind: 'ok'; session: Session }
  | { kind: 'invalidField'; field: HouseholdField }
  | { kind: 'alreadyComplete' }
  | { kind: 'unauthenticated' }
  | { kind: 'unavailable' };

/** Creates the first household of a pending account; the answer is the session that now reports onboarding complete. */
export async function completeRegistrationHousehold(householdName: string, timezone: string): Promise<HouseholdResult> {
  try {
    const { data, error, response } = await api.PUT('/api/v1/auth/registration/household', {
      body: { householdName, timezone },
      // Browsers set Origin themselves and ignore this value; it only satisfies the generated type.
      params: { header: { Origin: window.location.origin } },
    });
    if (data && response.status === 200) return { kind: 'ok', session: data };
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status === 409) return { kind: 'alreadyComplete' };
    if (response.status === 422) {
      const { field } = (error ?? {}) as { field?: unknown };
      if (field === 'householdName' || field === 'timezone') return { kind: 'invalidField', field };
    }
  } catch {
    // fall through
  }
  return { kind: 'unavailable' };
}

export type LogoutResult = 'ok' | 'error';

export async function logout(): Promise<LogoutResult> {
  try {
    const { response } = await api.DELETE('/api/v1/session', {
      // Browsers set Origin themselves and ignore this value; it only satisfies the generated type.
      params: { header: { Origin: window.location.origin } },
    });
    if (response.status === 204 || response.status === 401) return 'ok';
  } catch {
    // fall through
  }
  return 'error';
}
