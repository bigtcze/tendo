import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { useQueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOUSEHOLD_ID, installFakeServer, json, session } from '../../test/fakeServer';
import type { Subject } from './itemsApi';
import { useAllItemsFacets } from './useAllItemsFacets';
import { withClient } from '../../test/queryWrapper';

const base = `/api/v1/households/${HOUSEHOLD_ID}`;
const subject: Subject = { id: 's-1', name: 'Café', type: 'person', linkedUserId: null, archived: false, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
const member = { userId: session().userId, login: 'anna', role: 'admin' as const };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('useAllItemsFacets', () => {
  it('keeps previously loaded subject and member values when a refetch fails', async () => {
    let fail = false;
    installFakeServer({
      [`GET ${base}/subjects`]: () => fail ? json(500, {}) : json(200, { items: [subject], nextCursor: null }),
      [`GET ${base}/members`]: () => fail ? json(500, {}) : json(200, { items: [member], nextCursor: null }),
    });
    const { result } = renderHook(() => ({ facets: useAllItemsFacets(session().userId, HOUSEHOLD_ID, () => {}, () => {}), client: useQueryClient() }),
      withClient);
    await waitFor(() => expect(result.current.facets.subjects.state).toBe('ready'));
    await waitFor(() => expect(result.current.facets.members.state).toBe('ready'));

    // A later read of the same facets is a refetch of each query; it fails, and the values already shown stay.
    fail = true;
    await act(async () => { await result.current.client.refetchQueries({ queryKey: ['account', session().userId, 'household', HOUSEHOLD_ID, 'items', 'facets'] }); });

    await waitFor(() => expect(result.current.facets.subjects.state).toBe('failed'));
    await waitFor(() => expect(result.current.facets.members.state).toBe('failed'));
    expect(result.current.facets.subjects.values).toEqual([subject]);
    expect(result.current.facets.members.values).toEqual([member]);
  });

  it('ends the session once when the subject facet is refused by the session', async () => {
    installFakeServer({
      [`GET ${base}/subjects`]: json(401, {}),
      [`GET ${base}/members`]: json(200, { items: [member], nextCursor: null }),
    });
    const onSignedOut = vi.fn();
    const onNoHousehold = vi.fn();
    const { result } = renderHook(() => useAllItemsFacets(session().userId, HOUSEHOLD_ID, onSignedOut, onNoHousehold), withClient);
    await waitFor(() => expect(result.current.subjects.state).toBe('failed'));
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    expect(onNoHousehold).not.toHaveBeenCalled();
  });

  it('reports the household as missing once when the subject facet says so', async () => {
    installFakeServer({
      [`GET ${base}/subjects`]: json(404, {}),
      [`GET ${base}/members`]: json(200, { items: [member], nextCursor: null }),
    });
    const onSignedOut = vi.fn();
    const onNoHousehold = vi.fn();
    const { result } = renderHook(() => useAllItemsFacets(session().userId, HOUSEHOLD_ID, onSignedOut, onNoHousehold), withClient);
    await waitFor(() => expect(result.current.subjects.state).toBe('failed'));
    expect(onNoHousehold).toHaveBeenCalledTimes(1);
    expect(onSignedOut).not.toHaveBeenCalled();
  });
});
