import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { I18nProvider } from '../../i18n';
import cs from '../../i18n/locales/cs.json' with { type: 'json' };
import en from '../../i18n/locales/en.json' with { type: 'json' };
import { SignedInQueryProvider } from '../../lib/queryClient';
import { emailSettings, HOUSEHOLD_ID, household, installFakeServer, json, session, type RecordedRequest } from '../../test/fakeServer';
import { LocaleProbe, type LocaleSetterRef } from '../../test/localeProbe';
import { EmailNotificationSection } from './EmailNotificationSection';
import type { EmailSettings } from './notificationsApi';

const ANNA = 'anna@example.com';
const CODE = 'ABCD2345';
const EXPIRES = '2030-01-01T10:15:00Z';
const base = `/api/v1/households/${HOUSEHOLD_ID}`;
const EMAIL = '/api/v1/notifications/email';
const READ = `GET ${EMAIL}`;
const SAVE = `PUT ${EMAIL}`;
const VERIFY = `POST ${EMAIL}/verification`;
const CONFIRM = `POST ${EMAIL}/address`;
const TEST = `POST ${EMAIL}/test-messages`;

type Routes = Record<string, (req: RecordedRequest) => Response | Promise<Response>>;

const problem = (status: number, code?: string, field?: string) =>
  json(status, { type: 'about:blank', title: 'x', status, ...(code ? { code } : {}), ...(field ? { field } : {}) });

/**
 * A stateful stand-in for the email contract. It keeps the settings and their version, refuses a save whose If-Match is
 * stale (412), and moves a pending address to the destination when the code matches. `overrides` replace single routes;
 * `holdRead` keeps the first read on its way until the test releases it; `expireOnBadCode` ends the pending code on a
 * wrong entry, as the server does after too many.
 */
function emailServer(
  start: Partial<EmailSettings> = {},
  options: {
    overrides?: Routes;
    holdRead?: Promise<void>;
    /** Holds the second read (a re-read) until released, so a test can land a stale answer after a save. */
    holdSecondRead?: Promise<void>;
    expireOnBadCode?: boolean;
    /** A confirm that fails after the server may have applied it: a 503 or no answer, with the change applied or not. */
    confirmFault?: { network: boolean; applied: boolean };
  } = {},
) {
  const store = { settings: emailSettings(start), version: 1 };
  let reads = 0;
  const etag = () => `"${store.version}"`;
  const reply = (status: number, body?: unknown) => json(status, body, { ETag: etag() });
  const routes: Routes = {
    'GET /api/v1/session': () => json(200, session()),
    [`GET ${base}`]: () => json(200, household),
    [READ]: async () => {
      reads += 1;
      // The body is taken when the request starts, as a real server would answer it.
      const snapshot = store.settings;
      const version = store.version;
      if (reads === 1) await options.holdRead;
      if (reads === 2 && options.holdSecondRead) await options.holdSecondRead;
      return json(200, snapshot, { ETag: `"${version}"` });
    },
    [SAVE]: (req) => {
      if (req.headers.get('If-Match') !== etag()) return problem(412);
      store.settings = { ...store.settings, ...(JSON.parse(req.body) as Partial<EmailSettings>) };
      store.version += 1;
      return reply(200, store.settings);
    },
    [VERIFY]: (req) => {
      const { address } = JSON.parse(req.body) as { address: string };
      store.settings = { ...store.settings, pendingVerification: { address, expiresAt: EXPIRES } };
      store.version += 1;
      return reply(202, store.settings);
    },
    [CONFIRM]: (req) => {
      const { code } = JSON.parse(req.body) as { code: string };
      const pending = store.settings.pendingVerification;
      const fault = options.confirmFault;
      if (fault) {
        if (fault.applied && pending && code === CODE) {
          store.settings = { ...store.settings, destination: { address: pending.address, source: 'own' } };
          delete store.settings.pendingVerification;
          store.version += 1;
        }
        if (fault.network) throw new TypeError('Failed to fetch');
        return problem(503, 'unavailable');
      }
      if (!pending || code !== CODE) {
        if (options.expireOnBadCode) delete store.settings.pendingVerification;
        return problem(422, 'invalid_or_expired', 'code');
      }
      store.settings = { ...store.settings, destination: { address: pending.address, source: 'own' } };
      delete store.settings.pendingVerification;
      store.version += 1;
      return reply(200, store.settings);
    },
    [TEST]: () => (store.settings.destination ? json(204) : problem(409, 'verified_address_required')),
    ...options.overrides,
  };
  const fake = installFakeServer(routes);
  return { fake, store };
}

type Fake = ReturnType<typeof installFakeServer>;
const sent = (fake: Fake, key: string) =>
  fake.requests.filter((request) => `${request.method} ${request.path}` === key);

function openAccount() {
  window.history.replaceState(null, '', '/account');
  return render(<I18nProvider><App /></I18nProvider>);
}

/**
 * The section once its settings have loaded: the heading alone also appears while the read is still on its way, so the
 * wait is for the reminders switch. Found by its heading, so the same test works in either language.
 */
async function emailSection(title: string = en['email.title'], switchLabel: string = en['email.enabled.label']) {
  const section = await screen.findByRole('region', { name: title });
  await within(section).findByRole('switch', { name: switchLabel });
  return section;
}
/** Lets queued effects and any request they start run before the test looks at the requests. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

beforeEach(() => {
  localStorage.setItem('tendo.locale', 'en');
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Email notifications on Account', () => {
  it('starts with reminders off, the 3-day choice disabled, and the address field offered', async () => {
    emailServer();
    openAccount();
    const section = within(await emailSection());

    expect(section.getByRole('switch', { name: en['email.enabled.label'] })).not.toBeChecked();
    const advance = section.getByRole('switch', { name: en['email.advance.label'] });
    expect(advance).not.toBeChecked();
    expect(advance).toBeDisabled();
    expect(section.getByText(en['email.body.none'])).toBeVisible();
    expect(section.getByText(en['email.destination.missing'])).toBeVisible();
    expect(section.getByLabelText(en['email.address.label'])).toBeVisible();
  });

  it('turning reminders on saves against the version it was read at, with the interface language', async () => {
    const { fake } = emailServer({ destination: { address: ANNA, source: 'own' } });
    openAccount();
    const section = within(await emailSection());

    await userEvent.click(section.getByRole('switch', { name: en['email.enabled.label'] }));
    await waitFor(() => expect(section.getByRole('switch', { name: en['email.enabled.label'] })).toBeChecked());
    const [save] = sent(fake, SAVE);
    expect(JSON.parse(save.body)).toEqual({ enabled: true, advanceReminder: false, language: 'en' });
    expect(save.headers.get('If-Match')).toBe('"1"');

    const advance = section.getByRole('switch', { name: en['email.advance.label'] });
    expect(advance).toBeEnabled();
    await userEvent.click(advance);
    await waitFor(() => expect(section.getByRole('switch', { name: en['email.advance.label'] })).toBeChecked());
    expect(JSON.parse(sent(fake, SAVE)[1].body)).toEqual({ enabled: true, advanceReminder: true, language: 'en' });
  });

  it('keeps a saved 3-day choice while reminders are off, shown checked and disabled', async () => {
    emailServer({ enabled: false, advanceReminder: true, destination: { address: ANNA, source: 'own' } });
    openAccount();
    const section = within(await emailSection());

    const advance = section.getByRole('switch', { name: en['email.advance.label'] });
    expect(advance).toBeChecked();
    expect(advance).toBeDisabled();
  });

  it('says reminders come from single sign-on and offers a different address', async () => {
    emailServer({ enabled: true, destination: { address: ANNA, source: 'sign_in' } });
    openAccount();
    const section = within(await emailSection());

    expect(section.getByText(ANNA)).toBeVisible();
    expect(section.getByText(en['email.destination.signIn'])).toBeVisible();
    expect(section.getByRole('button', { name: en['email.address.change'] })).toBeVisible();
  });

  it('confirms a first address with a code and moves focus to the confirmed address', async () => {
    const { fake } = emailServer();
    openAccount();
    const section = within(await emailSection());

    await userEvent.type(section.getByLabelText(en['email.address.label']), ANNA);
    await userEvent.click(section.getByRole('button', { name: en['email.address.send'] }));
    const code = await section.findByLabelText(en['email.code.label']);
    expect(JSON.parse(sent(fake, VERIFY)[0].body)).toEqual({ address: ANNA, language: 'en' });
    expect(code).toHaveFocus();
    expect(section.getByText(`We sent an 8-character code to ${ANNA}.`)).toBeVisible();

    await userEvent.type(code, CODE);
    await userEvent.click(section.getByRole('button', { name: en['email.code.confirm'] }));
    expect(await section.findByText(en['email.address.confirmed'])).toBeVisible();
    expect(section.getByText(ANNA)).toBeVisible();
    expect(JSON.parse(sent(fake, CONFIRM)[0].body)).toEqual({ code: CODE });
    expect(section.getByRole('heading', { name: en['email.destination.title'] })).toHaveFocus();
  });

  it('resumes a pending code after a reload', async () => {
    emailServer({ pendingVerification: { address: ANNA, expiresAt: EXPIRES } });
    openAccount();
    const section = within(await emailSection());

    expect(section.getByLabelText(en['email.code.label'])).toHaveAttribute('autocomplete', 'one-time-code');
    expect(section.getByText(`We sent an 8-character code to ${ANNA}.`)).toBeVisible();
    expect(section.getByRole('button', { name: en['email.code.resend'] })).toBeVisible();
  });

  it('says the current address stays in use until a new one is confirmed', async () => {
    emailServer({ enabled: true, destination: { address: ANNA, source: 'own' } });
    openAccount();
    const section = within(await emailSection());

    await userEvent.click(section.getByRole('button', { name: en['email.address.change'] }));
    expect(section.getByText(en['email.address.current'])).toBeVisible();
    expect(section.getByRole('heading', { name: en['email.address.changeTitle'] })).toBeVisible();
    expect(section.getByRole('button', { name: en['email.address.cancel'] })).toBeVisible();
  });

  it('sends a new code for a pending address, says so, and keeps focus on the code field', async () => {
    const { fake } = emailServer({ pendingVerification: { address: ANNA, expiresAt: EXPIRES } });
    openAccount();
    const section = within(await emailSection());

    await userEvent.click(section.getByRole('button', { name: en['email.code.resend'] }));
    expect(await section.findByText(`A new code is on its way to ${ANNA}. The earlier code no longer works.`)).toBeVisible();
    expect(sent(fake, VERIFY)).toHaveLength(1);
    expect(section.getByLabelText(en['email.code.label'])).toHaveFocus();
  });

  it('keeps the code step and explains a wrong code on the code field', async () => {
    emailServer({ pendingVerification: { address: ANNA, expiresAt: EXPIRES } });
    openAccount();
    const section = within(await emailSection());

    await userEvent.type(section.getByLabelText(en['email.code.label']), 'WRONG123');
    await userEvent.click(section.getByRole('button', { name: en['email.code.confirm'] }));
    expect(await section.findByText(en['email.error.invalidCode'])).toBeVisible();
    expect(section.getByLabelText(en['email.code.label'])).toHaveAttribute('aria-invalid', 'true');
  });

  it('returns an ended code to the address field with the address filled in', async () => {
    emailServer({ pendingVerification: { address: ANNA, expiresAt: EXPIRES } }, { expireOnBadCode: true });
    openAccount();
    const section = within(await emailSection());

    await userEvent.type(section.getByLabelText(en['email.code.label']), 'WRONG123');
    await userEvent.click(section.getByRole('button', { name: en['email.code.confirm'] }));
    expect(await section.findByText(en['email.error.noPending'])).toBeVisible();
    expect(section.getByLabelText(en['email.address.label'])).toHaveValue(ANNA);
  });

  it('shows the rate limit for sending a code next to the address field', async () => {
    emailServer({}, { overrides: { [VERIFY]: () => problem(429) } });
    openAccount();
    const section = within(await emailSection());

    await userEvent.type(section.getByLabelText(en['email.address.label']), ANNA);
    await userEvent.click(section.getByRole('button', { name: en['email.address.send'] }));
    expect(await section.findByText(en['email.error.sendRateLimited'])).toBeVisible();
  });

  it('explains a delivery failure and reads the settings again', async () => {
    const { fake } = emailServer({}, { overrides: { [VERIFY]: () => problem(503, 'email_delivery_failed') } });
    openAccount();
    const section = within(await emailSection());

    await userEvent.type(section.getByLabelText(en['email.address.label']), ANNA);
    await userEvent.click(section.getByRole('button', { name: en['email.address.send'] }));
    expect(await section.findByText(en['email.error.delivery'])).toBeVisible();
    expect(sent(fake, READ).length).toBeGreaterThan(1);
  });

  it('sends a test email to the confirmed address and says where it went', async () => {
    emailServer({ enabled: true, destination: { address: ANNA, source: 'own' } });
    openAccount();
    const section = within(await emailSection());

    await userEvent.click(section.getByRole('button', { name: en['email.test.send'] }));
    expect(await section.findByText(`A test email is on its way to ${ANNA}. Check your inbox.`)).toBeVisible();
  });

  it('shows an unavailable state with choices kept and no controls that cannot work', async () => {
    emailServer({ available: false, enabled: true, advanceReminder: true, destination: { address: ANNA, source: 'own' } });
    openAccount();
    const section = within(await emailSection());

    expect(section.getByText(en['email.unavailable'])).toBeVisible();
    expect(section.getByRole('switch', { name: en['email.enabled.label'] })).toBeChecked();
    expect(section.getByRole('switch', { name: en['email.enabled.label'] })).toBeDisabled();
    expect(section.getByRole('switch', { name: en['email.advance.label'] })).toBeChecked();
    expect(section.queryByRole('button', { name: en['email.test.send'] })).not.toBeInTheDocument();
    expect(section.queryByRole('button', { name: en['email.address.change'] })).not.toBeInTheDocument();
    expect(section.queryByLabelText(en['email.address.label'])).not.toBeInTheDocument();
  });

  it('saves the email language when the Account language switch changes, and states it', async () => {
    const { fake } = emailServer();
    openAccount();
    const section = within(await emailSection());
    expect(section.getByText(en['email.language.en'])).toBeVisible();

    const language = within(screen.getByRole('group', { name: 'Language' }));
    await userEvent.click(language.getByRole('button', { name: 'Čeština' }));

    expect(await within(await emailSection(cs['email.title'], cs['email.enabled.label'])).findByText(cs['email.language.cs'])).toBeVisible();
    expect(sent(fake, SAVE)).toHaveLength(1);
    expect(JSON.parse(sent(fake, SAVE)[0].body)).toEqual({ enabled: false, advanceReminder: false, language: 'cs' });
  });

  it('opening Account in Czech sends no request to change the email language', async () => {
    localStorage.setItem('tendo.locale', 'cs');
    const { fake } = emailServer({ language: 'en' });
    openAccount();
    const section = within(await emailSection(cs['email.title'], cs['email.enabled.label']));

    expect(await section.findByText(cs['email.language.en'])).toBeVisible();
    await settle();
    expect(sent(fake, SAVE)).toHaveLength(0);
  });

  it('sends a language change made before the settings load once, after they arrive', async () => {
    let release!: () => void;
    const holdRead = new Promise<void>((resolve) => { release = resolve; });
    const { fake } = emailServer({}, { holdRead });
    openAccount();
    // The read is held, so the section is still loading while the person changes language.
    await screen.findByText(en['email.loading']);

    const language = within(screen.getByRole('group', { name: 'Language' }));
    await userEvent.click(language.getByRole('button', { name: 'Čeština' }));
    await settle();
    expect(sent(fake, SAVE)).toHaveLength(0);

    release();
    await waitFor(() => expect(sent(fake, SAVE)).toHaveLength(1));
    await emailSection(cs['email.title'], cs['email.enabled.label']);
    expect(JSON.parse(sent(fake, SAVE)[0].body).language).toBe('cs');
  });

  it('a failed language save is sent once and not repeated by itself', async () => {
    const { fake } = emailServer({}, { overrides: { [SAVE]: () => problem(503) } });
    openAccount();
    await emailSection();

    const language = within(screen.getByRole('group', { name: 'Language' }));
    await userEvent.click(language.getByRole('button', { name: 'Čeština' }));
    expect(await screen.findByText(cs['email.error.save'])).toBeVisible();
    await settle();
    expect(sent(fake, SAVE)).toHaveLength(1);
  });

  it('a repeated 412 on a language-only save replays once and then stops with a message', async () => {
    const { fake } = emailServer({}, { overrides: { [SAVE]: () => problem(412) } });
    openAccount();
    await emailSection();

    const language = within(screen.getByRole('group', { name: 'Language' }));
    await userEvent.click(language.getByRole('button', { name: 'Čeština' }));
    expect(await screen.findByText(cs['email.notice.stale'])).toBeVisible();
    await settle();
    expect(sent(fake, SAVE)).toHaveLength(2);
  });

  it('a failed load has its own retry and leaves the rest of Account working', async () => {
    let reads = 0;
    emailServer({}, {
      overrides: {
        [READ]: () => {
          reads += 1;
          return reads === 1 ? problem(500) : json(200, emailSettings(), { ETag: '"1"' });
        },
      },
    });
    openAccount();

    const failed = within(await screen.findByRole('region', { name: en['email.title'] }));
    expect(await failed.findByText(en['email.error.load'])).toBeVisible();
    expect(screen.getByRole('heading', { level: 3, name: 'Password' })).toBeVisible();
    await userEvent.click(failed.getByRole('button', { name: en['app.error.retry'] }));
    const loaded = within(await emailSection());
    expect(await loaded.findByRole('switch', { name: en['email.enabled.label'] })).toBeVisible();
  });

  it('shows the section in Czech', async () => {
    localStorage.setItem('tendo.locale', 'cs');
    emailServer();
    openAccount();
    const section = within(await emailSection(cs['email.title'], cs['email.enabled.label']));

    expect(section.getByText(cs['email.body.none'])).toBeVisible();
    expect(section.getByText(cs['email.destination.missing'])).toBeVisible();
  });
});

describe('Email notifications on Account: failures and write rules', () => {
  it('a switch save that loses a race is never replayed, and says so', async () => {
    const { fake } = emailServer({ destination: { address: ANNA, source: 'own' } }, { overrides: { [SAVE]: () => problem(412) } });
    openAccount();
    const section = within(await emailSection());

    await userEvent.click(section.getByRole('switch', { name: en['email.enabled.label'] }));
    expect(await section.findByText(en['email.notice.stale'])).toBeVisible();
    await settle();
    expect(sent(fake, SAVE)).toHaveLength(1);
    expect(section.getByRole('switch', { name: en['email.enabled.label'] })).not.toBeChecked();
  });

  it('a network failure on save says the change was not saved and reads the settings again', async () => {
    const { fake } = emailServer({ destination: { address: ANNA, source: 'own' } }, {
      overrides: { [SAVE]: () => { throw new TypeError('Failed to fetch'); } },
    });
    openAccount();
    const section = within(await emailSection());

    await userEvent.click(section.getByRole('switch', { name: en['email.enabled.label'] }));
    expect(await section.findByText(en['email.error.save'])).toBeVisible();
    expect(sent(fake, READ).length).toBeGreaterThan(1);
  });

  it('a 503 on save says the change was not saved and does not repeat the save', async () => {
    const { fake } = emailServer({ destination: { address: ANNA, source: 'own' } }, { overrides: { [SAVE]: () => problem(503) } });
    openAccount();
    const section = within(await emailSection());

    await userEvent.click(section.getByRole('switch', { name: en['email.enabled.label'] }));
    expect(await section.findByText(en['email.error.save'])).toBeVisible();
    await settle();
    expect(sent(fake, SAVE)).toHaveLength(1);
  });

  it('a 429 on save names the preference limit, not a code limit', async () => {
    emailServer({ destination: { address: ANNA, source: 'own' } }, { overrides: { [SAVE]: () => problem(429) } });
    openAccount();
    const section = within(await emailSection());

    await userEvent.click(section.getByRole('switch', { name: en['email.enabled.label'] }));
    expect(await section.findByText(en['email.error.preferenceRateLimited'])).toBeVisible();
  });

  it('a signed-out answer to a language save stops, and no save is sent again', async () => {
    const { fake } = emailServer({}, { overrides: { [SAVE]: () => problem(401) } });
    openAccount();
    await emailSection();

    const language = within(screen.getByRole('group', { name: 'Language' }));
    await userEvent.click(language.getByRole('button', { name: 'Čeština' }));
    await settle();
    await settle();
    expect(sent(fake, SAVE)).toHaveLength(1);
  });

  it('a 409 email_unavailable on sending a code shows the unavailable notice, not a field error', async () => {
    emailServer({}, { overrides: { [VERIFY]: () => problem(409, 'email_unavailable') } });
    openAccount();
    const section = within(await emailSection());

    await userEvent.type(section.getByLabelText(en['email.address.label']), ANNA);
    await userEvent.click(section.getByRole('button', { name: en['email.address.send'] }));
    expect(await section.findByText(en['email.unavailable'])).toBeVisible();
    expect(section.queryByText(en['email.error.sendUnknown'])).not.toBeInTheDocument();
  });

  it('a test email that fails says so and offers to try again later', async () => {
    emailServer({ destination: { address: ANNA, source: 'own' } }, { overrides: { [TEST]: () => problem(503, 'email_delivery_failed') } });
    openAccount();
    const section = within(await emailSection());

    await userEvent.click(section.getByRole('button', { name: en['email.test.send'] }));
    expect(await section.findByText(en['email.test.failed'])).toBeVisible();
  });

  it('a test email without a confirmed address explains that one is needed', async () => {
    emailServer({ enabled: true }, { overrides: { [TEST]: () => problem(409, 'verified_address_required') } });
    openAccount();
    const section = within(await emailSection());

    // With no confirmed address the test button is not offered, so the section says what is missing instead.
    expect(section.queryByRole('button', { name: en['email.test.send'] })).not.toBeInTheDocument();
    expect(section.getByText(en['email.destination.waiting'])).toBeVisible();
  });

  it('a busy switch keeps keyboard focus and refuses a second change while the save is out', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { fake } = emailServer({ destination: { address: ANNA, source: 'own' } }, {
      overrides: { [SAVE]: async (req) => { await gate; return json(200, { ...emailSettings({ enabled: true, destination: { address: ANNA, source: 'own' } }), ...(JSON.parse(req.body) as object) }, { ETag: '"2"' }); } },
    });
    openAccount();
    const section = within(await emailSection());
    const toggle = section.getByRole('switch', { name: en['email.enabled.label'] });

    toggle.focus();
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-disabled', 'true');
    expect(toggle).toHaveFocus();
    await userEvent.click(toggle);
    expect(sent(fake, SAVE)).toHaveLength(1);
    release();
    await waitFor(() => expect(toggle).not.toHaveAttribute('aria-disabled'));
  });

  it('a busy send shows its own label and no other control claims it', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    emailServer({}, {
      overrides: { [VERIFY]: async (req) => { await gate; return json(202, { ...emailSettings(), pendingVerification: { address: (JSON.parse(req.body) as { address: string }).address, expiresAt: EXPIRES } }, { ETag: '"2"' }); } },
    });
    openAccount();
    const section = within(await emailSection());

    await userEvent.type(section.getByLabelText(en['email.address.label']), ANNA);
    await userEvent.click(section.getByRole('button', { name: en['email.address.send'] }));
    expect(await section.findByRole('button', { name: en['email.address.sending'] })).toBeVisible();
    expect(section.queryByRole('button', { name: en['email.test.send'] })).not.toBeInTheDocument();
    release();
    expect(await section.findByLabelText(en['email.code.label'])).toBeVisible();
  });
});

type ClientRef = { current: QueryClient | null };

function ClientProbe({ clientRef }: { clientRef: ClientRef }) {
  const client = useQueryClient();
  useEffect(() => { clientRef.current = client; }, [client, clientRef]);
  return null;
}

/** The section alone, under the signed-in query provider, with a spy for sign-out and a handle on the language and cache. */
function renderSection() {
  const onSignedOut = vi.fn();
  const locale: LocaleSetterRef = { current: null };
  const clientRef: ClientRef = { current: null };
  render(<I18nProvider><SignedInQueryProvider>
    <EmailNotificationSection viewerId="user-1" onSignedOut={onSignedOut} />
    <ClientProbe clientRef={clientRef} />
    <LocaleProbe setterRef={locale} />
  </SignedInQueryProvider></I18nProvider>);
  return { onSignedOut, clientRef, setLocale: (next: 'en' | 'cs') => act(() => { locale.current?.(next); }) };
}

/** Every request the section makes, so a test can prove that nothing was sent after the session ended. */
const emailCalls = (fake: Fake) => fake.requests.filter((request) => request.path.startsWith(EMAIL)).length;

describe('Email notifications: refused sessions, confirmation outcomes and focus', () => {
  it('a refused session on the first read ends the section once and sends nothing more', async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const { fake } = emailServer({}, { overrides: { [READ]: async () => { await hold; return problem(401); } } });
    const { onSignedOut, setLocale } = renderSection();
    await waitFor(() => expect(sent(fake, READ)).toHaveLength(1));

    setLocale('cs');
    release();
    await waitFor(() => expect(onSignedOut).toHaveBeenCalledTimes(1));
    await settle();
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    expect(sent(fake, SAVE)).toHaveLength(0);
    expect(emailCalls(fake)).toBe(1);
  });

  it.each([
    {
      name: 'sending a code',
      start: {} as Partial<EmailSettings>,
      route: VERIFY,
      act: async (section: ReturnType<typeof within>) => {
        await userEvent.type(section.getByLabelText(en['email.address.label']), ANNA);
        await userEvent.click(section.getByRole('button', { name: en['email.address.send'] }));
      },
    },
    {
      name: 'confirming a code',
      start: { pendingVerification: { address: ANNA, expiresAt: EXPIRES } } as Partial<EmailSettings>,
      route: CONFIRM,
      act: async (section: ReturnType<typeof within>) => {
        await userEvent.type(section.getByLabelText(en['email.code.label']), CODE);
        await userEvent.click(section.getByRole('button', { name: en['email.code.confirm'] }));
      },
    },
    {
      name: 'sending a test email',
      start: { enabled: true, destination: { address: ANNA, source: 'own' } } as Partial<EmailSettings>,
      route: TEST,
      act: async (section: ReturnType<typeof within>) => {
        await userEvent.click(section.getByRole('button', { name: en['email.test.send'] }));
      },
    },
  ])('a refused session while $name ends the section once, with a language change owed', async ({ start, route, act: run }) => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const { fake } = emailServer(start, { overrides: { [route]: async () => { await hold; return problem(401); } } });
    const { onSignedOut, setLocale } = renderSection();
    const section = within(await emailSection());

    await run(section);
    await waitFor(() => expect(sent(fake, route)).toHaveLength(1));
    setLocale('cs');
    release();
    await waitFor(() => expect(onSignedOut).toHaveBeenCalledTimes(1));
    await settle();
    const calls = emailCalls(fake);
    await settle();
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    expect(sent(fake, SAVE)).toHaveLength(0);
    expect(emailCalls(fake)).toBe(calls);
  });

  it.each([
    { outcome: 'a 503 where the change was applied', fault: { network: false, applied: true }, confirmed: true },
    { outcome: 'a 503 where the change was not applied', fault: { network: false, applied: false }, confirmed: false },
    { outcome: 'a network failure where the change was applied', fault: { network: true, applied: true }, confirmed: true },
    { outcome: 'a network failure where the change was not applied', fault: { network: true, applied: false }, confirmed: false },
  ])('confirming after $outcome reads the settings and says what is true', async ({ fault, confirmed }) => {
    const { fake } = emailServer({ pendingVerification: { address: ANNA, expiresAt: EXPIRES } }, { confirmFault: fault });
    renderSection();
    const section = within(await emailSection());

    const code = section.getByLabelText(en['email.code.label']);
    await userEvent.type(code, CODE);
    await userEvent.click(section.getByRole('button', { name: en['email.code.confirm'] }));

    if (confirmed) {
      expect(await section.findByText(en['email.address.confirmed'])).toBeVisible();
      expect(section.queryByText(en['email.error.confirmFailed'])).not.toBeInTheDocument();
      expect(section.getByRole('heading', { name: en['email.destination.title'] })).toHaveFocus();
    } else {
      expect(await section.findByText(en['email.error.confirmFailed'])).toBeVisible();
      expect(section.queryByText(en['email.address.confirmed'])).not.toBeInTheDocument();
      expect(code).toHaveFocus();
    }
    expect(sent(fake, READ).length).toBeGreaterThan(1);
  });

  it('a confirm rate limit says to wait a minute, not that codes were asked for too often', async () => {
    emailServer({ pendingVerification: { address: ANNA, expiresAt: EXPIRES } }, { overrides: { [CONFIRM]: () => problem(429) } });
    renderSection();
    const section = within(await emailSection());

    await userEvent.type(section.getByLabelText(en['email.code.label']), CODE);
    await userEvent.click(section.getByRole('button', { name: en['email.code.confirm'] }));
    expect(await section.findByText(en['email.error.confirmRateLimited'])).toBeVisible();
    expect(section.queryByText(en['email.error.sendRateLimited'])).not.toBeInTheDocument();
  });

  it('after a wrong code, focus returns to the code field', async () => {
    emailServer({ pendingVerification: { address: ANNA, expiresAt: EXPIRES } });
    renderSection();
    const section = within(await emailSection());

    const code = section.getByLabelText(en['email.code.label']);
    await userEvent.type(code, 'WRONG123');
    await userEvent.click(section.getByRole('button', { name: en['email.code.confirm'] }));
    expect(await section.findByText(en['email.error.invalidCode'])).toBeVisible();
    expect(code).toHaveFocus();
  });

  it('a read still in flight cannot put back older settings after a save', async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const { fake } = emailServer({ destination: { address: ANNA, source: 'own' } }, { holdSecondRead: hold });
    const { clientRef } = renderSection();
    const section = within(await emailSection());

    // Another reader of the same settings starts a fetch; its answer is the settings as they are now (reminders off).
    void clientRef.current?.refetchQueries({ queryKey: ['account', 'user-1', 'notifications', 'email'] });
    await waitFor(() => expect(sent(fake, READ)).toHaveLength(2));

    await userEvent.click(section.getByRole('switch', { name: en['email.enabled.label'] }));
    await waitFor(() => expect(section.getByRole('switch', { name: en['email.enabled.label'] })).toBeChecked());
    release();
    await settle();
    expect(section.getByRole('switch', { name: en['email.enabled.label'] })).toBeChecked();
  });

  it('with email unavailable and a code pending, only confirming the code is offered', async () => {
    emailServer({ available: false, pendingVerification: { address: ANNA, expiresAt: EXPIRES } });
    renderSection();
    const section = within(await emailSection());

    expect(section.getByLabelText(en['email.code.label'])).toBeVisible();
    expect(section.getByRole('button', { name: en['email.code.confirm'] })).toBeVisible();
    expect(section.queryByRole('button', { name: en['email.code.resend'] })).not.toBeInTheDocument();
    expect(section.queryByRole('button', { name: en['email.code.otherAddress'] })).not.toBeInTheDocument();
    expect(section.queryByLabelText(en['email.address.label'])).not.toBeInTheDocument();
  });

  it('cancelling "Enter a different address" from a pending code returns to the code step', async () => {
    emailServer({ pendingVerification: { address: ANNA, expiresAt: EXPIRES } });
    renderSection();
    const section = within(await emailSection());

    await userEvent.click(section.getByRole('button', { name: en['email.code.otherAddress'] }));
    expect(section.getByLabelText(en['email.address.label'])).toBeVisible();
    expect(section.queryByLabelText(en['email.code.label'])).not.toBeInTheDocument();

    await userEvent.click(section.getByRole('button', { name: en['email.address.cancel'] }));
    expect(await section.findByLabelText(en['email.code.label'])).toBeVisible();
    expect(section.getByText(`We sent an 8-character code to ${ANNA}.`)).toBeVisible();
  });
});
