import { expect, test, type Page } from '@playwright/test';
import cs from '../src/i18n/locales/cs.json' with { type: 'json' };
import en from '../src/i18n/locales/en.json' with { type: 'json' };
import { expectNoAxeViolations } from './a11y';
import { chooseLocale, required, signInSession } from './appPage';
import { pageLedger } from './pageLedger';
import { SmtpSink, type Mail } from './smtpSink';

// n34: a person sets up their own email notifications on Account. Two dedicated runner-seeded accounts: one with only a
// local password, one linked to the test issuer with an email that issuer verified. The spec runs its own SMTP server,
// so every message is read as its recipient would read it. Limits, expiry, isolation and deletion are the Go tests'.
const baseURL = required('E2E_BASE_URL');
const password = required('E2E_EXISTING_PASSWORD');
const localLogin = required('E2E_EMAIL_SETTINGS_OWNER_LOGIN');
const signInLogin = required('E2E_EMAIL_SIGN_IN_OWNER_LOGIN');
const signInAddress = required('E2E_EMAIL_SIGN_IN_ADDRESS');
const settingsPath = '/api/v1/notifications/email';
const addressPath = `${settingsPath}/address`;

type Settings = {
  available: boolean;
  enabled: boolean;
  advanceReminder: boolean;
  language: string;
  destination?: { address: string; source: string };
  pendingVerification?: { address: string };
};

let sink: SmtpSink;

test.use({ locale: 'en-US', timezoneId: 'Europe/Prague' });
test.beforeEach(async () => {
  sink = new SmtpSink();
  await sink.start(Number(required('TENDO_SMTP_PORT')));
});
test.afterEach(async () => { await sink.stop(); });

const emailSection = (page: Page, locale: Record<string, string> = en) => page.getByRole('region', { name: locale['email.title'], exact: true });

async function storedSettings(page: Page): Promise<Settings> {
  const response = await page.request.get(settingsPath);
  expect(response.status()).toBe(200);
  return await response.json() as Settings;
}

function codeIn(mail: Mail): string {
  const code = mail.text.match(/^[2-9A-HJKMNP-Z]{8}\r?$/m)?.[0].trim();
  if (!code) throw new Error('the message carries no code on its own line');
  return code;
}

/** Types an address and sends the code; the message is the `count`-th one the server got. */
async function requestCode(page: Page, address: string, count: number): Promise<string> {
  const section = emailSection(page);
  await section.getByLabel(en['email.address.label'], { exact: true }).fill(address);
  await section.getByRole('button', { name: en['email.address.send'], exact: true }).click();
  await expect(section.getByText(en['email.pending.sent'].replace('{{address}}', address), { exact: true })).toBeVisible();
  await expect(section.getByLabel(en['email.code.label'], { exact: true })).toBeFocused();
  const mail = await sink.waitForMail(count);
  expect(mail.to).toEqual([address]);
  return codeIn(mail);
}

async function confirmCode(page: Page, code: string) {
  const section = emailSection(page);
  await section.getByLabel(en['email.code.label'], { exact: true }).fill(code);
  await section.getByRole('button', { name: en['email.code.confirm'], exact: true }).click();
}

test('n34a. a local account confirms its own address, opts in, and changes the address', async ({ page, browser }) => {
  // Two API sign-ins, each of which may wait out the shared sign-in throttle.
  test.setTimeout(210_000);
  const first = 'reader@example.test';
  // Long unbroken parts, so the 320 px check below also covers an address that has to wrap.
  const second = `reader.${'n'.repeat(50)}@${'mail'.repeat(12)}.example.test`;
  const ledger = pageLedger(page, 'email settings page');
  await signInSession(page.request, baseURL, localLogin, password);

  await page.goto('/account');
  const section = emailSection(page);
  const reminders = section.getByRole('switch', { name: en['email.enabled.label'], exact: true });
  const advance = section.getByRole('switch', { name: en['email.advance.label'], exact: true });
  await expect(reminders).not.toBeChecked();
  await expect(advance).toBeDisabled();
  expect(await storedSettings(page)).toMatchObject({ available: true, enabled: false, advanceReminder: false });

  // A wrong code confirms nothing; the code from the message does, once.
  const firstCode = await requestCode(page, first, 1);
  await expectNoAxeViolations(page, 'account-email-code');
  ledger.allow(addressPath, 422);
  await confirmCode(page, firstCode === '22222222' ? '33333333' : '22222222');
  await expect(section.getByText(en['email.error.invalidCode'], { exact: true })).toBeVisible();
  expect((await storedSettings(page)).destination).toBeUndefined();
  await confirmCode(page, firstCode);
  await expect(section.locator('[data-email-destination]')).toHaveText(first);
  expect(await storedSettings(page)).toMatchObject({ enabled: false, destination: { address: first, source: 'own' } });
  const replay = await page.request.post(addressPath, { headers: { Origin: baseURL }, data: { code: firstCode } });
  expect(replay.status(), 'a used code is refused').toBe(422);

  // Opting in, and the 3-day reminder that depends on it, survive a new browser session.
  await reminders.click();
  await expect(reminders).toBeChecked();
  await expect(advance).toBeEnabled();
  await advance.click();
  await expect(advance).toBeChecked();
  await expect.poll(() => storedSettings(page)).toMatchObject({ enabled: true, advanceReminder: true });
  const otherContext = await browser.newContext({ baseURL, locale: 'en-US' });
  try {
    const otherPage = await otherContext.newPage();
    await signInSession(otherPage.request, baseURL, localLogin, password);
    await otherPage.goto('/account');
    await expect(emailSection(otherPage).getByRole('switch', { name: en['email.enabled.label'], exact: true })).toBeChecked();
    await expect(emailSection(otherPage).getByRole('switch', { name: en['email.advance.label'], exact: true })).toBeChecked();
    await expect(emailSection(otherPage).locator('[data-email-destination]')).toHaveText(first);
  } finally {
    await otherContext.close();
  }

  // Until the new address is confirmed, the old one stays the destination and gets the test email.
  await section.getByRole('button', { name: en['email.address.change'], exact: true }).click();
  const secondCode = await requestCode(page, second, 2);
  expect(await storedSettings(page)).toMatchObject({ destination: { address: first }, pendingVerification: { address: second } });
  await section.getByRole('button', { name: en['email.test.send'], exact: true }).click();
  await expect(section.getByText(en['email.test.sent'].replace('{{address}}', first), { exact: true })).toBeVisible();
  const testMail = await sink.waitForMail(3);
  expect(testMail.to).toEqual([first]);
  expect(testMail.text, 'the test email names no household').not.toContain(localLogin);
  await confirmCode(page, secondCode);
  await expect(section.locator('[data-email-destination]')).toHaveText(second);
  await expectNoAxeViolations(page, 'account-email-settings');

  // Emails follow the interface language once the person changes it.
  await chooseLocale(page, 'cs');
  await expect.poll(async () => (await storedSettings(page)).language).toBe('cs');
  await emailSection(page, cs).getByRole('button', { name: cs['email.test.send'], exact: true }).click();
  const czechMail = await sink.waitForMail(4);
  expect(czechMail.to).toEqual([second]);
  expect(czechMail.html).toContain('lang="cs"');
  await chooseLocale(page, 'en');
  // Leaving Account before the save commits aborts it, and a commit that lands late makes the next switch save stale.
  await expect.poll(async () => (await storedSettings(page)).language).toBe('en');

  // At 320 px nothing overflows, and opting out keeps the address and the 3-day choice.
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/account');
  await expect(reminders).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '320px Account overflow').toBeLessThanOrEqual(0);
  await reminders.click();
  await expect(reminders).not.toBeChecked();
  await expect(advance).toBeDisabled();
  await expect.poll(() => storedSettings(page)).toMatchObject({ enabled: false, advanceReminder: true, destination: { address: second } });
  expect(sink.recipients()).toEqual([first, second, first, second]);
  ledger.assertClean([`POST ${addressPath} 422`]);
});

test('n34b. a verified sign-in address is used without a second confirmation', async ({ page }) => {
  test.setTimeout(120_000);
  const ledger = pageLedger(page, 'sign-in address page');
  await signInSession(page.request, baseURL, signInLogin, password);
  await page.goto('/account');
  const section = emailSection(page);
  await expect(section.locator('[data-email-destination]')).toHaveText(signInAddress);
  await expect(section.getByText(en['email.destination.signIn'], { exact: true })).toBeVisible();
  // Trusting the address is not consent: reminders stay off until the person turns them on.
  await expect(section.getByRole('switch', { name: en['email.enabled.label'], exact: true })).not.toBeChecked();
  expect(await storedSettings(page)).toMatchObject({ enabled: false, destination: { address: signInAddress, source: 'sign_in' } });

  await section.getByRole('button', { name: en['email.test.send'], exact: true }).click();
  await expect(section.getByText(en['email.test.sent'].replace('{{address}}', signInAddress), { exact: true })).toBeVisible();
  expect((await sink.waitForMail(1)).to).toEqual([signInAddress]);
  ledger.assertClean([]);
});
