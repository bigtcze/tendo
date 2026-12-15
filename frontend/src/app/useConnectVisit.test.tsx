import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ReactNode } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import { clearConnectEntry, readConnectEntry, saveConnectHandle } from '../features/mcp/connectEntry';
import { useConnectVisit } from './useConnectVisit';

const handle = 'A'.repeat(43);
const other = 'B'.repeat(43);

function wrapperAt(path: string) {
  return ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>;
}

/** The visit under test plus the router location and navigation, so a fragment arrives the way the router sees it. */
function useConnectHarness() {
  return { visit: useConnectVisit(), location: useLocation(), navigate: useNavigate() };
}

beforeEach(() => {
  sessionStorage.clear();
  clearConnectEntry();
});

afterEach(() => {
  clearConnectEntry();
});

describe('useConnectVisit', () => {
  it('a new valid handle on the page gives a new visit, strips the fragment and replaces the stored entry', () => {
    saveConnectHandle(handle);
    const { result } = renderHook(useConnectHarness, { wrapper: wrapperAt('/connect') });
    const first = result.current.visit.visit;
    act(() => result.current.navigate(`/connect#request=${other}`));
    expect(result.current.visit.visit).toBe(first + 1);
    expect(result.current.visit.outcome).toEqual({ kind: 'request', handle: other });
    expect(result.current.location.hash).toBe('');
    expect(readConnectEntry()?.handle).toBe(other);
  });

  it('a fragment with mixed keys on the page gives invalid and clears the entry', () => {
    saveConnectHandle(handle);
    const { result } = renderHook(useConnectHarness, { wrapper: wrapperAt('/connect') });
    act(() => result.current.navigate(`/connect#request=${other}&error=invalid_client`));
    expect(result.current.visit.outcome).toEqual({ kind: 'invalid' });
    expect(result.current.location.hash).toBe('');
    expect(readConnectEntry()).toBeNull();
  });

  it('a reload with no fragment and a fresh stored entry gives the stored request', () => {
    saveConnectHandle(handle);
    const { result } = renderHook(useConnectHarness, { wrapper: wrapperAt('/connect') });
    expect(result.current.visit.outcome).toEqual({ kind: 'request', handle });
  });

  it('a reload with no fragment and no entry gives none', () => {
    const { result } = renderHook(useConnectHarness, { wrapper: wrapperAt('/connect') });
    expect(result.current.visit.outcome).toEqual({ kind: 'none' });
  });
});
