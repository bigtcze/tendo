import { expect, type Page } from '@playwright/test';

export type PageLedger = {
  /**
   * Excuses one expected browser-side failure. `status` omitted excuses a network failure without an HTTP status
   * (an aborted or blocked request). Returns a revoke function so a window can close again.
   */
  allow(path: string, status?: number): () => void;
  /** Excuses one exact full-URL console network failure with the named browser error, until revoked. */
  allowNetworkFailure(url: string | RegExp, error: string): () => void;
  /** Fails unless the page produced no console errors or page errors, and its failed responses equal `expected` exactly. */
  assertClean(expected: string[]): void;
};

/**
 * Judges one page exactly: every console error, page error and HTTP response of 400 or more is recorded, and only
 * the failures a step announced with `allow` may stay out of the ledger. Each spec states the complete failed-response
 * set it expects, so an unexpected refusal fails the spec instead of being silently tolerated.
 */
export function pageLedger(page: Page, label: string): PageLedger {
  const issues: string[] = [];
  const failures: string[] = [];
  const allowed = new Set<string>();
  const networkAllowed = new Set<string>();
  const scopedNetworkAllowed = new Set<{ url: string | RegExp; error: string }>();
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const path = new URL(message.location().url || 'about:blank').pathname;
    const status = message.text().match(/status of (\d{3})/)?.[1];
    if (status && allowed.has(`${path} ${status}`)) return;
    if (!status && message.text().includes('net::ERR_') && networkAllowed.has(path)) return;
    const networkError = message.text().match(/net::ERR_[A-Z_]+/)?.[0];
    if (!status && message.text().includes('Failed to load resource') && networkError && [...scopedNetworkAllowed].some(({ url, error }) =>
      error === networkError && (typeof url === 'string' ? url === message.location().url : url.test(message.location().url)),
    )) return;
    issues.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => issues.push(`pageerror: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() < 400) return;
    failures.push(`${response.request().method()} ${new URL(response.url()).pathname} ${response.status()}`);
  });
  return {
    allow(path, status) {
      if (status === undefined) {
        networkAllowed.add(path);
        return () => { networkAllowed.delete(path); };
      }
      const key = `${path} ${status}`;
      allowed.add(key);
      return () => { allowed.delete(key); };
    },
    allowNetworkFailure(url, error) {
      const allowance = { url, error };
      scopedNetworkAllowed.add(allowance);
      return () => { scopedNetworkAllowed.delete(allowance); };
    },
    assertClean(expected) {
      expect(issues, `${label} console and page errors`).toEqual([]);
      expect([...failures].sort(), `${label} failed responses`).toEqual([...expected].sort());
    },
  };
}
