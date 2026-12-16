import { act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installFakeServer, json } from '../../test/fakeServer';
import { renderHookInProvider } from '../../test/queryWrapper';
import { useAiAppsSettings } from './useAiAppsSettings';

const VIEWER = '0198a2f0-0000-7000-8000-000000000001';
const readPath = 'GET /api/v1/admin/mcp-policy';
const settings = { enabled: true, operatorEnabled: true, defaultAccountEnabled: true, defaultMaxScopes: ['tendo:read'] };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useAiAppsSettings', () => {
  // The provider stays mounted and only the hook is unmounted, so a late answer can only be stopped by the read's own
  // cancel. Unmounting the provider would clear the client and abort the request whatever the form did.
  it('leaving the form aborts the settings read, and its late answer is neither adopted nor reported', async () => {
    let release!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => { release = resolve; });
    const fake = installFakeServer({ [readPath]: () => held });
    const onSignedOut = vi.fn();
    const onForbidden = vi.fn();
    const view = renderHookInProvider(() => useAiAppsSettings({ viewerId: VIEWER, onSignedOut, onForbidden }));
    await vi.waitFor(() => expect(fake.requests.some((request) => request.path === '/api/v1/admin/mcp-policy')).toBe(true));
    const read = fake.requests.find((request) => request.path === '/api/v1/admin/mcp-policy')!;

    view.unmount();
    expect(read.signal.aborted, 'the settings read is aborted when the form leaves').toBe(true);
    await act(async () => { release(json(401, { type: 'about:blank', title: 'x', status: 401 })); await held; });
    expect(onSignedOut).not.toHaveBeenCalled();
    expect(onForbidden).not.toHaveBeenCalled();
  });

  it('a late 200 after leaving is not adopted into the form', async () => {
    let release!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => { release = resolve; });
    const fake = installFakeServer({ [readPath]: () => held });
    const onSignedOut = vi.fn();
    const onForbidden = vi.fn();
    const view = renderHookInProvider(() => useAiAppsSettings({ viewerId: VIEWER, onSignedOut, onForbidden }));
    await vi.waitFor(() => expect(fake.requests.some((request) => request.path === '/api/v1/admin/mcp-policy')).toBe(true));

    view.unmount();
    await act(async () => { release(json(200, settings, { ETag: '"4"' })); await held; });
    expect(onSignedOut).not.toHaveBeenCalled();
    expect(onForbidden).not.toHaveBeenCalled();
  });
});
