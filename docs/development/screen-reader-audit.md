# Orca screen-reader check

This is an opt-in check of the production build under Chromium on Linux, driven
by the Orca screen reader. It records what Orca speaks for selected controls.
It is automated evidence for those controls only.

## Run

Run one Orca session per host user at a time. `orca --replace` kills every
same-user Orca process, whatever its display.

With `TENDO_TEST_POSTGRES_ADMIN_URL` exported (see [testing](testing.md#set-up-the-dedicated-postgresql-test-service)):

```bash
TENDO_SR_AUDIT_DIR=/tmp/tendo-orca-audit mise exec -- bash scripts/e2e-smoke.sh
```

`TENDO_SR_AUDIT_DIR` is mutually exclusive with `TENDO_VISUAL_MODE`,
`TENDO_UX_AUDIT_DIR` and `TENDO_DESIGN_CAPTURE_DIR`. Required PR CI and the
default E2E run do not select it. Release qualification runs it as the
`screen-reader` job in `.github/workflows/release-qualification.yml`.

The harness starts the production-built app on the dedicated PostgreSQL test
service. It then starts a private Xvfb, D-Bus, AT-SPI and Orca session, and a
headful Chromium with renderer accessibility enabled. It:

- makes a real `xdotool` click in web content, correcting for browser-chrome
  offsets, and rejects a click that lands in browser chrome;
- focuses the intended DOM control;
- sends real `xdotool` keys, so Orca observes keyboard events and AT-SPI changes.

It checks Orca's startup and speech output before the run. It fails unless
Chromium registers with AT-SPI within 15 seconds of the first page load.

## Outputs

The audit directory receives:

- `transcript.json` and `transcript.md`: per-step expected and spoken text;
- `manifest.json`: the run manifest, including the versions of the tools used and the command that repeats the audit from a clean checkout, given the PostgreSQL service and host prerequisites on this page.

Only these three files are sanitized. The following are unsanitized,
owner-only local outputs and may contain sensitive data: `orca-debug.out`, the
`runtime/` logs and `runtime/logs/audio.raw`. Do not upload or commit them.
Keep the audit directory private and review sanitized files before sharing them.

On failure, release qualification uploads four allowlisted startup logs as
restricted, unredacted diagnostics: `xvfb.log`, `openbox.log`, `atspi.log` and
`orca.log`. It never uploads Orca debug output, audio or the D-Bus address.

## Host prerequisites

Linux packages: `orca`, `at-spi2-core`, `speech-dispatcher`, `espeak-ng`,
`xdotool`, `openbox`, `dbus-x11`, `xvfb`, the Chromium runtime libraries, and
the Chromium build for the locked `@playwright/test`. Install the browser with
`npx --no-install playwright install chromium` from `frontend/`. The
release-qualification job lists the exact package set.

## What it proves and limits

It shows that Orca speaks the selected localized controls in a production build
under Chromium on Linux. It does not prove complete keyboard accessibility,
user comprehension, or every screen and state.

- It is synthesized speech, not testing by a human screen-reader user.
- It does not test NVDA, JAWS, VoiceOver or TalkBack.
- It is not WCAG certification.
- A passing run does not replace a manual keyboard and screen-reader review.

The harness does not cover these flows: item form, switch state, completion and Undo
live-region updates, filters and results, pagination, network retry, onboarding
completion, or invitation acceptance. Do not treat a passing transcript as
evidence for an uncovered flow.

## Open gap

No human assistive-technology pass has been carried out for the English or Czech
interface. This is a stated gap, not a passed check. Extending the automated
harness to more flows does not replace that review.
