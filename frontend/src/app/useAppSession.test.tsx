import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import { installFakeServer, json, session } from '../test/fakeServer';
import { useAppSession } from './useAppSession';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); window.history.replaceState(null, '', '/'); });

describe('useAppSession', () => {
  const stableEntry = { clearContinue: vi.fn(), requestContinue: vi.fn(), clearNotice: vi.fn(), showNotice: vi.fn() };

  it('a stale sessionEnded callback is inert once the session it belongs to has ended', async () => {
    installFakeServer({ 'GET /api/v1/session': json(200, session()) });
    const setOidcOutcome = vi.fn();
    const transitionedRef = { current: false };
    const { result } = renderHook(() => ({
      session: useAppSession({ transitionedRef, setOidcOutcome, entry: stableEntry }),
      location: useLocation(),
      navigate: useNavigate(),
    }), { wrapper: ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={['/']}>{children}</MemoryRouter> });
    await waitFor(() => expect(result.current.session.state.kind).toBe('signedIn'));
    const staleSessionEnded = result.current.session.sessionEnded;

    act(() => staleSessionEnded());
    expect(result.current.session.state.kind).toBe('signedOut');
    expect(result.current.session.sessionEndedNotice).toBe(true);

    // The stale callback is inert: an address the user moved on to since is not overwritten by it.
    act(() => result.current.navigate('/invite'));
    act(() => staleSessionEnded());
    expect(result.current.location.pathname).toBe('/invite');
  });
});
