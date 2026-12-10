import { readFileSync } from 'node:fs';
import { URL as NodeURL, fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { designTokens } from './designTokens';

// The shell's brand assets are plain files: index.html links them, Vite copies public/ to the dist root,
// and the Go handler serves them by extension. These checks keep the declared links, the manifest and the
// drawn colours from drifting apart from each other and from the design tokens.
// Node's URL is used explicitly: in this jsdom environment the global URL resolves relative paths against
// the document origin instead of the module's file: base.
const publicPath = fileURLToPath(new NodeURL('../public/', import.meta.url));
const readPublic = (href: string) => readFileSync(`${publicPath}${href.replace(/^\//, '')}`);
const html = readFileSync(fileURLToPath(new NodeURL('../index.html', import.meta.url)), 'utf8');

function attribute(tag: string, name: string): string | undefined {
  return new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
}
const tag = (name: 'link' | 'meta') => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gi'))].map((match) => match[0]);
const links = tag('link');
const metas = tag('meta');

describe('shell brand assets', () => {
  it('keeps the Tendo document title', () => {
    expect(html).toMatch(/<title>Tendo<\/title>/);
  });

  it('links a raster favicon.ico fallback before the SVG icon, for browsers without SVG favicons', () => {
    const icons = links.filter((candidate) => attribute(candidate, 'rel') === 'icon').map((candidate) => attribute(candidate, 'href'));
    // The ICO declares an exact 32x32 size and comes first; the typed SVG comes last, so browsers that support SVG
    // favicons choose it and the others fall back to the ICO.
    expect(icons).toEqual(['/favicon.ico', '/favicon.svg']);
    const ico = links.find((candidate) => attribute(candidate, 'href') === '/favicon.ico')!;
    expect(attribute(ico, 'sizes')).toBe('32x32');
    const bytes = readPublic('/favicon.ico');
    // ICONDIR: reserved 0, type 1 (icon), then one or more entries; each entry declares its size (0 means 256).
    expect([bytes.readUInt16LE(0), bytes.readUInt16LE(2)]).toEqual([0, 1]);
    const count = bytes.readUInt16LE(4);
    const sizes = Array.from({ length: count }, (_, index) => {
      const entry = 6 + index * 16;
      const [width, height] = [bytes[entry], bytes[entry + 1]].map((value) => value || 256);
      const length = bytes.readUInt32LE(entry + 8);
      const offset = bytes.readUInt32LE(entry + 12);
      expect(offset + length, `entry ${index} lies inside the file`).toBeLessThanOrEqual(bytes.length);
      // Each image is an embedded PNG whose IHDR matches the directory entry.
      const png = bytes.subarray(offset, offset + length);
      expect([...png.subarray(0, 8)], `entry ${index} PNG signature`).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      expect([png.readUInt32BE(16), png.readUInt32BE(20)], `entry ${index} IHDR`).toEqual([width, height]);
      return `${width}x${height}`;
    });
    expect(sizes).toEqual(['16x16', '32x32', '48x48']);
  });

  it('links an SVG icon, an iOS touch icon and the web app manifest to files that exist', () => {
    for (const expected of [
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
      { rel: 'apple-touch-icon', href: '/apple-touch-icon.png', type: undefined },
      { rel: 'manifest', href: '/manifest.webmanifest', type: undefined },
    ]) {
      // Two rel="icon" links exist (ICO fallback, then SVG); the typed one is identified by its type.
      const link = links.find((candidate) => attribute(candidate, 'rel') === expected.rel
        && (!expected.type || attribute(candidate, 'type') === expected.type));
      expect(link, `rel="${expected.rel}"`).toBeDefined();
      expect(attribute(link!, 'href'), `rel="${expected.rel}" href`).toBe(expected.href);
      if (expected.type) expect(attribute(link!, 'type'), `rel="${expected.rel}" type`).toBe(expected.type);
      expect(() => readPublic(expected.href), `public${expected.href}`).not.toThrow();
    }
    // Chromium and WebKit fetch the manifest with credentials omitted unless the link asks for them, so an authenticating
    // reverse proxy would never see its session cookie on this same-origin request.
    const manifestLink = links.find((candidate) => attribute(candidate, 'rel') === 'manifest')!;
    expect(attribute(manifestLink, 'crossorigin'), 'rel="manifest" crossorigin').toBe('use-credentials');
  });

  it('declares light and dark theme colours from the paper token', () => {
    const themeColors = metas
      .filter((meta) => attribute(meta, 'name') === 'theme-color')
      .map((meta) => [attribute(meta, 'data-scheme'), attribute(meta, 'media'), attribute(meta, 'content')]);
    // data-scheme lets the theme code pin one tint for an explicit in-app choice (theme.ts, theme-boot.js).
    expect(themeColors).toEqual([
      ['light', '(prefers-color-scheme: light)', designTokens.light.paper],
      ['dark', '(prefers-color-scheme: dark)', designTokens.dark.paper],
    ]);
    const colorScheme = metas.find((meta) => attribute(meta, 'name') === 'color-scheme');
    expect(attribute(colorScheme!, 'content')).toBe('light dark');
  });

  it('describes an ordinary browser app with matching Tendo icons', () => {
    const manifest = JSON.parse(readPublic('/manifest.webmanifest').toString('utf8')) as {
      name: string; short_name: string; start_url: string; display: string;
      background_color: string; theme_color: string;
      icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
    };
    expect(manifest.name).toBe('Tendo');
    expect(manifest.short_name).toBe('Tendo');
    expect(manifest.start_url).toBe('/');
    expect(manifest.display).toBe('browser');
    expect(manifest.background_color).toBe(designTokens.light.paper);
    // The manifest tint matches the document's theme-color meta tags, which follow the paper token.
    expect(manifest.theme_color).toBe(designTokens.light.paper);
    expect(manifest.icons.map((icon) => icon.sizes)).toEqual(['192x192', '512x512']);
    for (const icon of manifest.icons) {
      const bytes = readPublic(icon.src);
      expect(icon.type, icon.src).toBe('image/png');
      // PNG signature, then the IHDR width/height the manifest declares in `sizes`.
      expect([...bytes.subarray(0, 8)], icon.src).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const [width, height] = icon.sizes.split('x').map(Number);
      expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], `${icon.src} IHDR`).toEqual([width, height]);
    }
  });

  it('draws the brand tile in both browser themes from the accent tokens', () => {
    const svg = readPublic('/favicon.svg').toString('utf8');
    // A 32-unit square tile keeps the glyph crisp at 16 and 32 px without relying on an external font.
    expect(svg).toMatch(/viewBox="0 0 32 32"/);
    expect(svg).not.toContain('<text');
    const darkRule = /@media\s*\(\s*prefers-color-scheme:\s*dark\s*\)\s*\{([\s\S]*)\}/i.exec(svg);
    expect(darkRule, 'a prefers-color-scheme dark rule').not.toBeNull();
    // The default (light) declarations must hold outside the dark override, so a browser without dark support
    // and the raster exports keep the light tile.
    const defaultPart = svg.replace(darkRule![0], '').toLowerCase();
    expect(defaultPart).toContain(designTokens.light.accent.toLowerCase());
    expect(defaultPart).toContain(designTokens.light.onAccent.toLowerCase());
    expect(defaultPart).not.toContain(designTokens.dark.accent.toLowerCase());
    expect(darkRule![1].toLowerCase()).toContain(designTokens.dark.accent.toLowerCase());
    expect(darkRule![1].toLowerCase()).toContain(designTokens.dark.onAccent.toLowerCase());
  });
});
