import { defineConfig, type Project } from '@playwright/test';
import { ENGLISH_BROWSER_ENV } from './e2e/visual/dateOrder';

// Runs against a production-built Tendo with real PostgreSQL (see scripts/e2e-smoke.sh).
const baseURL = process.env.E2E_BASE_URL;
if (!baseURL) throw new Error('E2E_BASE_URL is required; run scripts/e2e-smoke.sh');

const projects: Project[] = [
  // Onboarding is the one genuine global precondition: setup is single-shot, so it runs first, alone, and only then
  // do the signed-in specs (which seed their own households) start.
  { name: 'onboarding', testMatch: ['onboarding.spec.ts'] },
  // testMatch lists this project's files; the order of the list is not the order they run in. The config sets no
  // ordering between files, and `dependencies` is the only ordering it sets between projects.
  {
    name: 'e2e-items',
    testMatch: ['all-items.spec.ts', 'app-shell.spec.ts', 'completion-history.spec.ts', 'create-recovery.spec.ts', 'home-groups.spec.ts', 'home-subject-labels.spec.ts', 'item-assignment.spec.ts', 'item-detail.spec.ts', 'large-collections.spec.ts', 'loading-recovery.spec.ts', 'network-recovery.spec.ts', 'recurrence-cadence.spec.ts', 'residual-controls.spec.ts', 'self-registration.spec.ts', 'subject-archive.spec.ts', 'subject-create.spec.ts', 'subject-edit.spec.ts'],
    dependencies: ['onboarding'],
  },
  // Routes, accessibility, responsive, keyboard and theme checks on signed-in households. Its own invocation (and CI
  // leg), so it gets a new app process and its own watchdog. The dependency documents the order; the runner passes
  // --no-deps because onboarding is single-shot and runs once per group first.
  {
    name: 'e2e-layout',
    testMatch: ['household-accessibility.spec.ts', 'keyboard-item.spec.ts', 'keyboard-navigation.spec.ts', 'native-zoom.spec.ts', 'primitives-browser.spec.ts', 'route-accessibility.spec.ts', 'responsive-routes.spec.ts', 'shell-keyboard-focus.spec.ts', 'theme.spec.ts'],
    dependencies: ['onboarding'],
  },
  // Sign-in, the serial journey (n9/n31), invitation acceptance, membership removal, account deletion, MCP consent,
  // personal AI apps and email notifications. Each identity project is its own Playwright invocation and CI leg (see GROUPS in
  // scripts/e2e-native-runner.py), so it gets a new app process, fresh per-IP limiters and its own watchdog.
  {
    name: 'e2e-identity-accounts',
    testMatch: ['account-ai-apps.spec.ts', 'admin-account-deletion.spec.ts', 'admin-household-roles.spec.ts', 'admin-membership-removal.spec.ts', 'admin-password-reset.spec.ts', 'connect-errors.spec.ts', 'email-notifications.spec.ts', 'invitation-existing-accounts.spec.ts', 'journey.spec.ts', 'mcp-consent-journey.spec.ts', 'mcp-consent-scopes.spec.ts', 'mcp-done-undo.spec.ts', 'member-invitation.spec.ts', 'member-profile.spec.ts', 'own-ai-apps.spec.ts', 'sign-in.spec.ts'],
    dependencies: ['onboarding'],
  },
  // Installation administration, household directory, creation and lifecycle, membership and connected apps.
  {
    name: 'e2e-identity-admin',
    testMatch: ['admin-connected-apps.spec.ts', 'admin-household-create.spec.ts', 'admin-household-directory.spec.ts', 'admin-household-membership.spec.ts', 'household-lifecycle.spec.ts', 'installation-ai-apps.spec.ts', 'tenancy.spec.ts'],
    dependencies: ['onboarding'],
  },
  { name: 'cross-browser-firefox', testMatch: ['cross-browser.spec.ts'], use: { browserName: 'firefox' } },
  { name: 'cross-browser-webkit', testMatch: ['cross-browser.spec.ts'], use: { browserName: 'webkit' } },
  { name: 'clock', testMatch: ['attention-clock.spec.ts'] },
  // The committed README images live in docs/images, outside the frontend tree, so this project maps capture names
  // there. Playwright compares the decoded pixels and size (PNG metadata is ignored); on a failure it writes the
  // actual and diff images only to the output directory. Pinned like the visual project: Chromium, English browser UI.
  {
    name: 'readme-screenshot', testMatch: ['readme-screenshot.spec.ts'], snapshotPathTemplate: '../docs/images/{arg}{ext}',
    use: { browserName: 'chromium' as const, launchOptions: { env: { ...process.env, ...ENGLISH_BROWSER_ENV } } },
  },
  { name: 'ux-audit', testMatch: ['ux-audit.spec.ts'] },
  // Both assert native date fields, whose layout follows the browser's UI language rather than the page's.
  { name: 'design-capture', testMatch: ['design-capture.spec.ts'], use: { launchOptions: { env: { ...process.env, ...ENGLISH_BROWSER_ENV } } } },
  ...(process.env.TENDO_VISUAL_MODE ? [{
    name: 'visual', testMatch: ['visual/**/*.spec.ts'],
    use: { browserName: 'chromium' as const, launchOptions: { env: { ...process.env, ...ENGLISH_BROWSER_ENV } } },
  }] : []),
  {
    name: 'screen-reader',
    testMatch: ['screen-reader.spec.ts'],
    use: { headless: false, launchOptions: { args: ['--force-renderer-accessibility', '--window-size=1200,850'] } },
  },
];

// Playwright merges webServer.env over its own environment, which also carries browser-only credentials
// (owner passwords, setup token copies, fixture logins). Each server instead receives exactly the base process
// variables plus its own configuration; every other inherited key is unset (Node omits undefined values).
const BASE_KEYS = ['PATH', 'HOME', 'TMPDIR', 'LANG'];
function serverEnv(own: Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string | undefined> = Object.fromEntries(Object.keys(process.env).map((key) => [key, undefined]));
  for (const key of BASE_KEYS) env[key] = process.env[key];
  return { ...env, ...own } as Record<string, string>;
}
const APP_KEYS = [
  'DATABASE_URL', 'TENDO_LISTEN_ADDR', 'TENDO_PUBLIC_URL', 'TENDO_TRUSTED_PROXY_CIDRS', 'TENDO_DB_TIMEOUT',
  'TENDO_SHUTDOWN_TIMEOUT', 'TENDO_SETUP_TOKEN', 'TENDO_TEST_CLOCK_ACK', 'TENDO_TEST_CLOCK_NOW', 'TENDO_OIDC_ISSUER',
  'TENDO_OIDC_CLIENT_ID', 'TENDO_OIDC_CLIENT_SECRET', 'TENDO_OIDC_CLIENT_SECRET_FILE', 'TENDO_OIDC_DISPLAY_NAME',
  'TENDO_MCP_ENABLED', 'TENDO_REGISTRATION_ENABLED', 'TENDO_SMTP_ENABLED', 'TENDO_SMTP_HOST', 'TENDO_SMTP_PORT', 'TENDO_SMTP_SECURITY', 'TENDO_SMTP_FROM_ADDRESS',
];
const appConfig = Object.fromEntries(APP_KEYS.map((key) => [key, process.env[key]]));

const webServer = process.env.E2E_APP_BINARY ? [
  ...(process.env.E2E_OIDC_PROVIDER_BINARY ? [{
    command: `"${process.env.E2E_OIDC_PROVIDER_BINARY}"`,
    url: `${process.env.E2E_OIDC_ISSUER}/healthz`,
    env: serverEnv({
      LISTEN_ADDR: process.env.E2E_OIDC_LISTEN_ADDR,
      ISSUER_URL: process.env.E2E_OIDC_ISSUER,
      CLIENT_ID: process.env.E2E_OIDC_CLIENT_ID,
      CLIENT_SECRET: process.env.E2E_OIDC_CLIENT_SECRET,
      REDIRECT_URI: process.env.E2E_OIDC_REDIRECT_URI,
      SUBJECTS: process.env.E2E_OIDC_SUBJECTS,
      SUBJECT_EMAILS: process.env.E2E_OIDC_SUBJECT_EMAILS,
    }),
    reuseExistingServer: false,
    stdout: 'pipe' as const,
    stderr: 'pipe' as const,
    gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 10_000 },
    timeout: 60_000,
  }] : []),
  {
    command: `"${process.env.E2E_APP_BINARY}"`,
    url: `http://127.0.0.1:${process.env.E2E_APP_PORT}/health/ready`,
    env: serverEnv(appConfig),
    reuseExistingServer: false,
    stdout: 'pipe' as const,
    stderr: 'pipe' as const,
    gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 10_000 },
    timeout: 60_000,
  },
] : undefined;

export default defineConfig({
  testDir: 'e2e',
  outputDir: process.env.PLAYWRIGHT_OUTPUT_DIR ?? 'test-results/artifacts',
  projects,
  webServer,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  reporter: [
    ['list'],
    ['html', { outputFolder: process.env.PLAYWRIGHT_HTML_OUTPUT_DIR ?? 'test-results/html-report', open: 'never' }],
    ['json', { outputFile: process.env.PLAYWRIGHT_JSON_OUTPUT_FILE ?? 'test-results/report.json' }],
  ],
  // The opt-in TENDO_E2E_READ_DELAY_MS stress mode slows every household read, so read-heavy tests get a
  // larger default budget there; required runs keep 30 s. Tests that set their own timeout keep it.
  timeout: process.env.TENDO_E2E_READ_DELAY_MS ? 90_000 : 30_000,
  expect: { timeout: 10_000 },
  snapshotPathTemplate: '{testDir}/{testFilePath}-snapshots/{arg}{ext}',
  // 'changed' rewrites only mismatching or missing baselines, so prerequisite captures stay untouched.
  updateSnapshots: process.env.TENDO_VISUAL_UPDATE === '1' ? 'changed' : 'none',
  use: {
    baseURL,
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'en-US',
  },
});
