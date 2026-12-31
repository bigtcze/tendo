import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Plugin, ProxyOptions } from 'vite';
import { defineConfig } from 'vitest/config';

const backend = 'http://localhost:8080';

// The backend enforces Origin == TENDO_PUBLIC_URL, so dev requests present the backend's origin.
const proxyOptions: ProxyOptions = {
  target: backend,
  changeOrigin: true,
  configure: (proxy) => {
    proxy.on('proxyReq', (proxyReq) => {
      proxyReq.setHeader('Origin', backend);
    });
  },
};

const outDir = fileURLToPath(new URL('../backend/internal/platform/webui/dist', import.meta.url));

// emptyOutDir removes the committed placeholder that lets Go embed dist without a frontend build.
const keepEmbedPlaceholder: Plugin = {
  name: 'tendo-keep-embed-placeholder',
  apply: 'build',
  closeBundle() {
    writeFileSync(`${outDir}/.gitkeep`, '');
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), keepEmbedPlaceholder],
  // Dev dependency discovery crawls only these pages. Without `entries`, Vite globs every **/*.html under the root,
  // which would include generated Playwright reports under test-results/.
  optimizeDeps: {
    entries: ['index.html', 'e2e/harness/index.html'],
  },
  server: {
    proxy: {
      '/api': proxyOptions,
      '/health': proxyOptions,
    },
  },
  build: {
    outDir,
    emptyOutDir: true,
    assetsDir: 'assets',
    // The Dockerfile web stage sets TENDO_BUNDLE_LICENSES to write Vite's list of the packages in the bundle
    // (licenses.json) for the release SBOM, and moves that file out of dist. Unset, the build output is unchanged.
    ...(process.env.TENDO_BUNDLE_LICENSES === 'true' ? { license: { fileName: 'licenses.json' } } : {}),
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['src/test/setup.ts'],
    // Whole-App journeys take ~1 s on a normal runner; a 5 s default failed run 39868344136 when every test ran 3–6x slower.
    // 20 s still fails a genuine hang while tolerating slow shared CI runners.
    testTimeout: 20_000,
    // `npm run test:coverage` measures statement coverage of authored src code, held to the 90% floor
    // (docs/development/testing.md "Test coverage").
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/test/**'],
      reporter: ['text-summary'],
    },
  },
});
