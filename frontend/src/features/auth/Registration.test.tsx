import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { I18nProvider } from '../../i18n';
import en from '../../i18n/locales/en.json' with { type: 'json' };
import { HOUSEHOLD_ID, emptyHome, household, installFakeServer, json, pendingSession, session } from '../../test/fakeServer';
import { itemRoutes } from '../../test/fakeItems';

function renderApp() {
  return render(
    <I18nProvider>
      <App />
    </I18nProvider>,
  );
}

const problem = (status: number, extra: Record<string, unknown> = {}) =>
  json(status, { type: 'about:blank', title: 'x', status, ...extra });
const validation = (field: string) => problem(422, { code: 'invalid', field });

const signedOut = {
  'GET /api/v1/session': problem(401),
  'GET /api/v1/auth/setup': json(200, { required: false }),
  'GET /api/v1/auth/oidc': json(200, { enabled: false }),
};
const open = { 'GET /api/v1/auth/registration': json(200, { enabled: true }) };
const closed = { 'GET /api/v1/auth/registration': json(200, { enabled: false }) };

function stubTimezone(zone: string) {
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
    timeZone: zone,
  } as Intl.ResolvedDateTimeFormatOptions);
}

async function fillRegistration(login = 'anna', password = 'correct horse battery') {
  await userEvent.click(await screen.findByRole('button', { name: en['register.open'] }));
  await userEvent.type(screen.getByLabelText(en['onboarding.login']), login);
  await userEvent.type(screen.getByLabelText(en['onboarding.password']), password);
  await userEvent.click(screen.getByRole('button', { name: en['register.submit'] }));
}

beforeEach(() => {
  stubTimezone('Europe/Prague');
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('create-account entry on the sign-in screen', () => {
  it('appears only when the availability read says registration is enabled', async () => {
    installFakeServer({ ...signedOut, ...open });
    renderApp();
    expect(await screen.findByRole('button', { name: en['register.open'] })).toBeVisible();
  });

  it('stays hidden when registration is disabled, leaving the sign-in screen as it was', async () => {
    installFakeServer({ ...signedOut, ...closed });
    renderApp();
    await screen.findByLabelText('Username');
    await waitFor(() => expect(screen.queryByRole('button', { name: en['register.open'] })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  it('a failed availability read hides the entry and never blocks sign-in', async () => {
    installFakeServer({
      ...signedOut,
      'GET /api/v1/auth/registration': () => {
        throw new TypeError('network failure');
      },
    });
    renderApp();
    await screen.findByLabelText('Username');
    expect(screen.queryByRole('button', { name: en['register.open'] })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  it('a server error on the availability read also hides the entry', async () => {
    installFakeServer({ ...signedOut, 'GET /api/v1/auth/registration': problem(503) });
    renderApp();
    await screen.findByLabelText('Username');
    expect(screen.queryByRole('button', { name: en['register.open'] })).not.toBeInTheDocument();
  });
});

describe('direct registration address', () => {
  it('opens the create-account form when registration is enabled', async () => {
    window.history.replaceState(null, '', '/register');
    installFakeServer({ ...signedOut, ...open });
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: en['register.heading'] })).toBeVisible();
    await waitFor(() => expect(screen.getByLabelText(en['onboarding.login'])).toHaveFocus());
  });

  it('shows the ordinary sign-in screen with a closed notice when registration is disabled', async () => {
    window.history.replaceState(null, '', '/register');
    installFakeServer({ ...signedOut, ...closed });
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: en['login.welcome'] })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent(en['registration.closed.notice']);
    // The sign-in form's own Username field is the page; the create-account form's field must not be.
    expect(document.getElementById('onboarding-login')).toBeNull();
    expect(screen.queryByRole('button', { name: en['register.open'] })).not.toBeInTheDocument();
  });

  it.each([
    [
      'a network failure',
      () => {
        throw new TypeError('network failure');
      },
    ],
    ['a server error', () => problem(503)],
  ])(
    'a failed availability read (%s) says availability could not be checked, never that the installation is closed',
    async (_name, answer) => {
      window.history.replaceState(null, '', '/register');
      installFakeServer({ ...signedOut, 'GET /api/v1/auth/registration': answer });
      renderApp();
      expect(await screen.findByRole('heading', { level: 1, name: en['login.welcome'] })).toBeVisible();
      expect(screen.getByRole('status')).toHaveTextContent(en['registration.unknown.notice']);
      expect(screen.getByRole('status')).not.toHaveTextContent(en['registration.closed.notice']);
      expect(screen.getByLabelText('Username')).toBeVisible();
      expect(screen.queryByRole('button', { name: en['register.open'] })).not.toBeInTheDocument();
    },
  );

  it('shows the loading line, not a form or the sign-in screen, while the availability read is in flight', async () => {
    window.history.replaceState(null, '', '/register');
    let answer!: (response: Response) => void;
    installFakeServer({
      ...signedOut,
      'GET /api/v1/auth/registration': () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    const { container } = renderApp();
    await waitFor(() => expect(answer).toBeDefined());
    expect(screen.getByRole('status')).toHaveTextContent(en['app.loading']);
    expect(container.querySelector('h1')).toBeNull();
    expect(screen.queryByLabelText('Username')).not.toBeInTheDocument();
    expect(document.getElementById('onboarding-login')).toBeNull();
    await act(async () => answer(json(200, { enabled: true })));
    expect(await screen.findByRole('heading', { level: 1, name: en['register.heading'] })).toBeVisible();
    await waitFor(() => expect(screen.getByLabelText(en['onboarding.login'])).toHaveFocus());
  });

  it('after the loading line, a closed answer shows the sign-in heading and the closed notice', async () => {
    window.history.replaceState(null, '', '/register');
    let answer!: (response: Response) => void;
    installFakeServer({
      ...signedOut,
      'GET /api/v1/auth/registration': () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    renderApp();
    await waitFor(() => expect(answer).toBeDefined());
    expect(screen.getByRole('status')).toHaveTextContent(en['app.loading']);
    await act(async () => answer(json(200, { enabled: false })));
    const heading = await screen.findByRole('heading', { level: 1, name: en['login.welcome'] });
    expect(heading).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent(en['registration.closed.notice']);
  });

  it('Back from a direct form leaves /register for the sign-in screen at the root', async () => {
    window.history.replaceState(null, '', '/register');
    installFakeServer({ ...signedOut, ...open });
    renderApp();
    await userEvent.click(await screen.findByRole('button', { name: en['register.back'] }));
    expect(await screen.findByRole('heading', { level: 1, name: en['login.welcome'] })).toBeVisible();
    await waitFor(() => expect(window.location.pathname).toBe('/'));
  });

  it('a signed-in visitor at /register is sent Home, as /login does', async () => {
    window.history.replaceState(null, '', '/register');
    installFakeServer({
      'GET /api/v1/session': json(200, session()),
      'GET /api/v1/auth/setup': json(200, { required: false }),
      ...emptyHome,
      ...itemRoutes(`/api/v1/households/${HOUSEHOLD_ID}`, []),
      [`GET /api/v1/households/${HOUSEHOLD_ID}`]: json(200, household),
    });
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    await waitFor(() => expect(window.location.pathname).toBe('/'));
  });
});

describe('registration form', () => {
  it('posts login and password with the canonical Origin and signs in onto the household step', async () => {
    const fake = installFakeServer({
      ...signedOut,
      ...open,
      'POST /api/v1/auth/registration': json(201, pendingSession()),
    });
    renderApp();
    await fillRegistration();
    expect(await screen.findByRole('heading', { level: 1, name: en['registration.household.title'] })).toBeVisible();
    const post = fake.requests.find((r) => r.method === 'POST')!;
    expect(post.path).toBe('/api/v1/auth/registration');
    expect(JSON.parse(post.body)).toEqual({ login: 'anna', password: 'correct horse battery' });
    expect(post.headers.get('Origin')).toBe(window.location.origin);
  });

  it('asks for missing fields without calling the server', async () => {
    const fake = installFakeServer({ ...signedOut, ...open });
    renderApp();
    await userEvent.click(await screen.findByRole('button', { name: en['register.open'] }));
    await userEvent.click(screen.getByRole('button', { name: en['register.submit'] }));
    expect(await screen.findByRole('alert')).toHaveTextContent(en['onboarding.error.loginEmpty']);
    expect(fake.requests.some((r) => r.method === 'POST')).toBe(false);
  });

  it.each([
    ['login_unavailable 409', problem(409, { code: 'login_unavailable' }), en['invite.error.loginTaken']],
    ['rate_limited 429', problem(429, { code: 'rate_limited' }), en['onboarding.error.rateLimited']],
    ['other failure 503', problem(503, { code: 'unavailable' }), en['onboarding.error.unavailable']],
  ])('%s shows its own message and keeps the entered username', async (_name, response, message) => {
    installFakeServer({ ...signedOut, ...open, 'POST /api/v1/auth/registration': response });
    renderApp();
    await fillRegistration();
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByLabelText(en['onboarding.login'])).toHaveValue('anna');
  });

  it('a 422 on the password focuses the password field with the length message', async () => {
    installFakeServer({ ...signedOut, ...open, 'POST /api/v1/auth/registration': validation('password') });
    renderApp();
    await fillRegistration('anna', 'short');
    expect(await screen.findByRole('alert')).toHaveTextContent(en['onboarding.error.password']);
    expect(screen.getByLabelText(en['onboarding.password'])).toHaveFocus();
  });

  it('a 422 on the login focuses the username field with its validation message', async () => {
    installFakeServer({ ...signedOut, ...open, 'POST /api/v1/auth/registration': validation('login') });
    renderApp();
    await fillRegistration('An');
    expect(await screen.findByRole('alert')).toHaveTextContent(en['onboarding.error.login']);
    expect(screen.getByLabelText(en['onboarding.login'])).toHaveFocus();
  });

  it('registration switched off while the form is open shows the closed message, and Back offers no entry', async () => {
    installFakeServer({
      ...signedOut,
      ...open,
      'POST /api/v1/auth/registration': problem(404, { code: 'registration_disabled' }),
    });
    renderApp();
    await fillRegistration();
    expect(await screen.findByRole('alert')).toHaveTextContent(en['registration.error.closed']);
    expect(screen.getByLabelText(en['onboarding.login'])).toHaveValue('anna');
    await userEvent.click(screen.getByRole('button', { name: en['register.back'] }));
    expect(await screen.findByRole('heading', { level: 1, name: en['login.welcome'] })).toBeVisible();
    expect(screen.queryByRole('button', { name: en['register.open'] })).not.toBeInTheDocument();
  });

  it('the back button returns to sign-in and puts the focus back on the create-account button', async () => {
    installFakeServer({ ...signedOut, ...open });
    renderApp();
    await userEvent.click(await screen.findByRole('button', { name: en['register.open'] }));
    await userEvent.click(screen.getByRole('button', { name: en['register.back'] }));
    expect(await screen.findByRole('button', { name: en['register.open'] })).toHaveFocus();
  });
});

describe('pending household step', () => {
  it('a pending session shows only household creation and sign-out, with no household or navigation request', async () => {
    const fake = installFakeServer({
      'GET /api/v1/session': json(200, pendingSession()),
      'GET /api/v1/auth/setup': json(200, { required: false }),
    });
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: en['registration.household.title'] })).toBeVisible();
    expect(screen.getByLabelText(en['onboarding.householdName'])).toBeVisible();
    expect(screen.getByLabelText(en['onboarding.timezone'])).toHaveValue('Europe/Prague');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(fake.requests.some((r) => r.path.startsWith('/api/v1/households'))).toBe(false);
    expect(fake.requests.some((r) => r.path.startsWith('/api/v1/items'))).toBe(false);
  });

  it('the pending step holds at any deep link, not only the home address', async () => {
    window.history.replaceState(null, '', '/people');
    const fake = installFakeServer({
      'GET /api/v1/session': json(200, pendingSession()),
      'GET /api/v1/auth/setup': json(200, { required: false }),
    });
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: en['registration.household.title'] })).toBeVisible();
    expect(fake.requests.some((r) => r.path.startsWith(`/api/v1/households/${HOUSEHOLD_ID}`))).toBe(false);
  });

  it('creating the household enters the app on the new household', async () => {
    const fake = installFakeServer({
      'GET /api/v1/session': json(200, pendingSession()),
      'GET /api/v1/auth/setup': json(200, { required: false }),
      'PUT /api/v1/auth/registration/household': json(200, session()),
      [`GET /api/v1/households/${HOUSEHOLD_ID}`]: json(200, household),
      ...emptyHome,
      ...itemRoutes(`/api/v1/households/${HOUSEHOLD_ID}`, []),
    });
    renderApp();
    await userEvent.type(await screen.findByLabelText(en['onboarding.householdName']), 'Veselí');
    await userEvent.click(screen.getByRole('button', { name: en['onboarding.submit'] }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    const put = fake.requests.find((r) => r.method === 'PUT')!;
    expect(JSON.parse(put.body)).toEqual({ householdName: 'Veselí', timezone: 'Europe/Prague' });
  });

  it('409 onboarding_complete refreshes the session and continues into the app', async () => {
    // The household was created elsewhere: the refreshed session no longer reports onboarding as pending.
    let completed = false;
    installFakeServer({
      'GET /api/v1/session': () => json(200, completed ? session() : pendingSession()),
      'GET /api/v1/auth/setup': json(200, { required: false }),
      'PUT /api/v1/auth/registration/household': () => {
        completed = true;
        return problem(409, { code: 'onboarding_complete' });
      },
      [`GET /api/v1/households/${HOUSEHOLD_ID}`]: json(200, household),
      ...emptyHome,
      ...itemRoutes(`/api/v1/households/${HOUSEHOLD_ID}`, []),
    });
    renderApp();
    await userEvent.type(await screen.findByLabelText(en['onboarding.householdName']), 'Veselí');
    await userEvent.click(screen.getByRole('button', { name: en['onboarding.submit'] }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
  });

  it('a validation failure names the household field and keeps the entered name', async () => {
    installFakeServer({
      'GET /api/v1/session': json(200, pendingSession()),
      'GET /api/v1/auth/setup': json(200, { required: false }),
      'PUT /api/v1/auth/registration/household': validation('householdName'),
    });
    renderApp();
    await userEvent.type(await screen.findByLabelText(en['onboarding.householdName']), 'Veselí');
    await userEvent.click(screen.getByRole('button', { name: en['onboarding.submit'] }));
    expect(await screen.findByRole('alert')).toHaveTextContent(en['onboarding.error.householdName']);
    expect(screen.getByLabelText(en['onboarding.householdName'])).toHaveFocus();
    expect(screen.getByLabelText(en['onboarding.householdName'])).toHaveValue('Veselí');
  });

  it('sign-out from the pending step ends the session and returns to sign-in', async () => {
    const fake = installFakeServer({
      'GET /api/v1/session': json(200, pendingSession()),
      'GET /api/v1/auth/setup': json(200, { required: false }),
      'DELETE /api/v1/session': json(204),
      'GET /api/v1/auth/oidc': json(200, { enabled: false }),
    });
    renderApp();
    await userEvent.click(await screen.findByRole('button', { name: en['header.menu'].replace('{{login}}', session().login) }));
    await userEvent.click(await screen.findByRole('button', { name: en['header.signOut'] }));
    expect(await screen.findByLabelText('Username')).toBeVisible();
    expect(fake.requests.some((r) => r.method === 'DELETE' && r.path === '/api/v1/session')).toBe(true);
  });

  it('completing the household from another address opens Home, not the address it was opened on', async () => {
    window.history.replaceState(null, '', '/items');
    installFakeServer({
      'GET /api/v1/session': json(200, pendingSession()),
      'GET /api/v1/auth/setup': json(200, { required: false }),
      'PUT /api/v1/auth/registration/household': json(200, session()),
      [`GET /api/v1/households/${HOUSEHOLD_ID}`]: json(200, household),
      ...emptyHome,
      ...itemRoutes(`/api/v1/households/${HOUSEHOLD_ID}`, []),
    });
    renderApp();
    await userEvent.type(await screen.findByLabelText(en['onboarding.householdName']), 'Veselí');
    await userEvent.click(screen.getByRole('button', { name: en['onboarding.submit'] }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    await waitFor(() => expect(window.location.pathname).toBe('/'));
  });

  it('a pending account reached through an invitation finishes the household first and keeps the invitation route', async () => {
    window.history.replaceState(null, '', '/invite?token=invitation-token');
    installFakeServer({
      'GET /api/v1/session': json(200, pendingSession()),
      'GET /api/v1/auth/setup': json(200, { required: false }),
      'PUT /api/v1/auth/registration/household': json(200, session()),
      [`GET /api/v1/households/${HOUSEHOLD_ID}`]: json(200, household),
      ...emptyHome,
      ...itemRoutes(`/api/v1/households/${HOUSEHOLD_ID}`, []),
    });
    renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: en['registration.household.title'] })).toBeVisible();
    expect(screen.queryByText(en['invite.title'])).not.toBeInTheDocument();
  });

  it('a pending account that opens a real invitation fragment completes the household, then accepts that invitation', async () => {
    const token = 'b'.repeat(43);
    window.history.replaceState(null, '', `/invite#${token}`);
    const fake = installFakeServer({
      'GET /api/v1/session': json(200, pendingSession()),
      'GET /api/v1/auth/setup': json(200, { required: false }),
      'PUT /api/v1/auth/registration/household': json(200, session()),
      'POST /api/v1/invitations/accept': json(201, {}),
      [`GET /api/v1/households/${HOUSEHOLD_ID}`]: json(200, household),
      [`GET /api/v1/households/${HOUSEHOLD_ID}/members`]: json(200, { items: [], nextCursor: null }),
      ...emptyHome,
      ...itemRoutes(`/api/v1/households/${HOUSEHOLD_ID}`, []),
    });
    renderApp();
    await userEvent.type(await screen.findByLabelText(en['onboarding.householdName']), 'Veselí');
    await userEvent.click(screen.getByRole('button', { name: en['onboarding.submit'] }));
    await userEvent.click(await screen.findByRole('button', { name: 'Join household' }));
    await waitFor(() => expect(fake.requests.some((r) => r.method === 'POST' && r.path === '/api/v1/invitations/accept')).toBe(true));
    const accept = fake.requests.find((r) => r.method === 'POST' && r.path === '/api/v1/invitations/accept')!;
    expect(JSON.parse(accept.body)).toEqual({ token });
    expect(fake.requests.filter((r) => r.method === 'POST' && r.path === '/api/v1/invitations/accept')).toHaveLength(1);
  });

  it('a network failure on the account POST shows the form again and a resubmit creates the account', async () => {
    let attempts = 0;
    const fake = installFakeServer({
      ...signedOut,
      ...open,
      'POST /api/v1/auth/registration': () => {
        attempts += 1;
        if (attempts === 1) throw new TypeError('network failure');
        return json(201, pendingSession());
      },
    });
    renderApp();
    await fillRegistration();
    expect(await screen.findByRole('alert')).toHaveTextContent(en['onboarding.error.unavailable']);
    expect(screen.getByLabelText(en['onboarding.login'])).toHaveValue('anna');
    expect(screen.getByRole('button', { name: en['register.submit'] })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: en['register.submit'] }));
    expect(await screen.findByRole('heading', { level: 1, name: en['registration.household.title'] })).toBeVisible();
    expect(fake.requests.filter((r) => r.method === 'POST' && r.path === '/api/v1/auth/registration')).toHaveLength(2);
  });

  it('a network failure on the household PUT keeps the name and the form recovers on resubmit', async () => {
    let attempts = 0;
    installFakeServer({
      'GET /api/v1/session': json(200, pendingSession()),
      'GET /api/v1/auth/setup': json(200, { required: false }),
      'PUT /api/v1/auth/registration/household': () => {
        attempts += 1;
        if (attempts === 1) throw new TypeError('network failure');
        return json(200, session());
      },
      [`GET /api/v1/households/${HOUSEHOLD_ID}`]: json(200, household),
      ...emptyHome,
      ...itemRoutes(`/api/v1/households/${HOUSEHOLD_ID}`, []),
    });
    renderApp();
    await userEvent.type(await screen.findByLabelText(en['onboarding.householdName']), 'Veselí');
    await userEvent.click(screen.getByRole('button', { name: en['onboarding.submit'] }));
    expect(await screen.findByRole('alert')).toHaveTextContent(en['onboarding.error.unavailable']);
    expect(screen.getByLabelText(en['onboarding.householdName'])).toHaveValue('Veselí');
    expect(screen.getByRole('button', { name: en['onboarding.submit'] })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: en['onboarding.submit'] }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeVisible();
    expect(attempts).toBe(2);
  });
});
