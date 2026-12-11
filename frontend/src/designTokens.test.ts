import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrastRatio } from '../e2e/contrast';
import { designTokens } from './designTokens';

// Rendered theme behavior (color-scheme per preference and device, first paint, live switching) and measured contrast
// of real pages are proven in the production browser (e2e/theme.spec.ts, journey contrast audits). This file keeps
// the source-level guarantees a browser cannot see: the TS mirror equals the CSS, the no-light-dark() fallback equals
// the light theme, and every designed foreground/background pair meets its WCAG minimum in both themes.
const css = readFileSync('src/index.css', 'utf8');
const colorsIn = (block: string) => Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map(([, key, value]) => [key, value.toLowerCase()]));
// Light values are the plain :root fallback; every token also has one light-dark(light, dark) declaration that the browser resolves per color-scheme.
const fallbackRoot = css.match(/:root\s*\{([^}]+)\}/)?.[1] ?? '';
const fallbackLight = colorsIn(fallbackRoot);
const lightDarkPairs = Object.fromEntries(
  [...css.matchAll(/(--[\w-]+):\s*light-dark\((#[0-9a-fA-F]{6}),\s*(#[0-9a-fA-F]{6})\)/g)].map(([, key, light, dark]) => [key, { light: light.toLowerCase(), dark: dark.toLowerCase() }]),
);
const cssColors = (theme: 'light' | 'dark') => theme === 'light'
  ? fallbackLight
  : Object.fromEntries(Object.entries(lightDarkPairs).map(([key, pair]) => [key, pair.dark]));
function hex(value: string) {
  const match = value.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
  if (!match) throw new Error(`Invalid token hex: ${value}`);
  return { r: Number.parseInt(match[1], 16), g: Number.parseInt(match[2], 16), b: Number.parseInt(match[3], 16), a: 1 };
}
const cssNames = {
  paper: '--surface-paper', raised: '--surface-raised', sand: '--surface-sunken', ink: '--text-ink', muted: '--text-muted',
  line: '--border-line', field: '--border-field', accent: '--accent', accentStrong: '--accent-strong', onAccent: '--on-accent', focus: '--focus-ring',
  navSelected: '--nav-selected', needsAttention: '--state-needs-attention', needsAttentionBg: '--state-needs-attention-bg', inProgress: '--state-in-progress', inProgressBg: '--state-in-progress-bg',
  waiting: '--state-waiting', waitingBg: '--state-waiting-bg', upcoming: '--state-upcoming', upcomingBg: '--state-upcoming-bg', paused: '--state-paused', pausedBg: '--state-paused-bg',
  done: '--state-done', doneBg: '--state-done-bg', danger: '--state-danger', dangerBg: '--state-danger-bg', success: '--state-success', successBg: '--state-success-bg',
} as const;
type TokenName = keyof typeof designTokens.light;
// WCAG 2.2 AA: 4.5:1 for normal text, 3:1 for non-text UI boundaries and focus indicators.
type Pair = { label: string; foreground: TokenName; background: TokenName; minimum: number };
const designedPairs: Pair[] = [
  { label: 'Ink / paper', foreground: 'ink', background: 'paper', minimum: 4.5 },
  { label: 'Muted / paper', foreground: 'muted', background: 'paper', minimum: 4.5 },
  { label: 'Ink / raised', foreground: 'ink', background: 'raised', minimum: 4.5 },
  { label: 'Muted / raised', foreground: 'muted', background: 'raised', minimum: 4.5 },
  { label: 'Ink / sunken', foreground: 'ink', background: 'sand', minimum: 4.5 },
  { label: 'Muted / sunken', foreground: 'muted', background: 'sand', minimum: 4.5 },
  { label: 'On-accent / accent', foreground: 'onAccent', background: 'accent', minimum: 4.5 },
  { label: 'On-accent / accent-strong', foreground: 'onAccent', background: 'accentStrong', minimum: 4.5 },
  { label: 'Accent / paper', foreground: 'accent', background: 'paper', minimum: 4.5 },
  { label: 'Accent / raised', foreground: 'accent', background: 'raised', minimum: 4.5 },
  { label: 'Focus / paper', foreground: 'focus', background: 'paper', minimum: 3 },
  { label: 'Focus / raised', foreground: 'focus', background: 'raised', minimum: 3 },
  { label: 'Field border / paper', foreground: 'field', background: 'paper', minimum: 3 },
  // Also the unchecked switch track on its raised thumb.
  { label: 'Control border / raised', foreground: 'field', background: 'raised', minimum: 3 },
  { label: 'Nav text / selected', foreground: 'ink', background: 'navSelected', minimum: 4.5 },
  { label: 'Accent / selected nav', foreground: 'accent', background: 'navSelected', minimum: 3 },
  { label: 'Needs attention / subtle', foreground: 'needsAttention', background: 'needsAttentionBg', minimum: 4.5 },
  { label: 'In progress / subtle', foreground: 'inProgress', background: 'inProgressBg', minimum: 4.5 },
  { label: 'Waiting / subtle', foreground: 'waiting', background: 'waitingBg', minimum: 4.5 },
  { label: 'Coming up / subtle', foreground: 'upcoming', background: 'upcomingBg', minimum: 4.5 },
  { label: 'Ink / coming up subtle', foreground: 'ink', background: 'upcomingBg', minimum: 4.5 },
  { label: 'Paused / subtle', foreground: 'paused', background: 'pausedBg', minimum: 5 },
  { label: 'Done / subtle', foreground: 'done', background: 'doneBg', minimum: 4.5 },
  { label: 'Error / subtle', foreground: 'danger', background: 'dangerBg', minimum: 4.5 },
  // The danger button's resting face: outlined in the danger token on the raised dialog surface.
  { label: 'Error / raised', foreground: 'danger', background: 'raised', minimum: 4.5 },
  { label: 'Success / subtle', foreground: 'success', background: 'successBg', minimum: 4.5 },
  // Flat member/invitation rows print status as plain toned text directly on paper, without a subtle chip.
  { label: 'Waiting / paper', foreground: 'waiting', background: 'paper', minimum: 4.5 },
  { label: 'Done / paper', foreground: 'done', background: 'paper', minimum: 4.5 },
  { label: 'Paused / paper', foreground: 'paused', background: 'paper', minimum: 4.5 },
];

describe('CSS theme declarations', () => {
  it('pairs every token light-dark() with a light fallback that cannot drift', () => {
    expect(Object.keys(lightDarkPairs).sort()).toEqual(Object.keys(fallbackLight).sort());
    for (const [key, pair] of Object.entries(lightDarkPairs)) expect(pair.light, key).toBe(fallbackLight[key]);
  });

  // No required browser project lacks light-dark(), so only this source check protects those browsers.
  it('keeps browsers without light-dark() on the light scheme their fallback colors belong to', () => {
    expect(fallbackRoot).toMatch(/color-scheme:\s*light;/);
    const lightDarkGate = css.indexOf('@supports (color: light-dark(');
    expect(lightDarkGate).toBeGreaterThan(-1);
    expect(css.slice(0, lightDarkGate)).not.toMatch(/color-scheme:\s*dark/);
  });
});

for (const theme of ['light', 'dark'] as const) {
  describe(`${theme} design tokens`, () => {
    it('mirror the CSS source', () => {
      const cssValues = cssColors(theme);
      for (const [key, cssKey] of Object.entries(cssNames)) expect(cssValues[cssKey], cssKey).toBe(designTokens[theme][key as TokenName]);
    });

    it.each(designedPairs)('$label meets its WCAG minimum', ({ foreground, background, minimum }) => {
      const tokens = designTokens[theme];
      expect(contrastRatio(hex(tokens[foreground]), hex(tokens[background]))).toBeGreaterThanOrEqual(minimum);
    });
  });
}
