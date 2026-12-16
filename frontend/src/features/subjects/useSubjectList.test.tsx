import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOUSEHOLD_ID, installFakeServer, json, type RecordedRequest } from '../../test/fakeServer';
import { withClient } from '../../test/queryWrapper';
import type { Subject } from './subjectsApi';
import { useSubjectList } from './useSubjectList';

const base = `/api/v1/households/${HOUSEHOLD_ID}`;
const listKey = `GET ${base}/subjects`;
const OTHER_HOUSEHOLD = '0198a2f0-0000-7000-8000-00000000000b';
const USER = 'user-a';

const subject = (id: string, name: string, archived = false): Subject => ({
  id, name, type: 'person', linkedUserId: null, archived, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
});

/** A response the test releases by hand, so a late answer is ordered deterministically (no timers). */
function deferredResponse() {
  let release!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { release = resolve; });
  return { pending, release };
}

const readsOf = (requests: RecordedRequest[]) => requests.filter((request) => request.method === 'GET' && request.path === `${base}/subjects`);

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('useSubjectList scoped reads', () => {
  it('aborts a first read still in flight when the reader leaves, and its late answer never lands', async () => {
    const late = deferredResponse();
    const fake = installFakeServer({ [listKey]: () => late.pending });
    const onSignedOut = vi.fn();
    const { unmount } = renderHook(() => useSubjectList(USER, HOUSEHOLD_ID, onSignedOut), withClient);
    await waitFor(() => expect(readsOf(fake.requests)).toHaveLength(1));

    unmount();
    expect(readsOf(fake.requests)[0]!.signal.aborted).toBe(true);
    await act(async () => { late.release(json(401, { title: 'x' })); await late.pending; });
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it('a fast household switch never applies the previous household\'s page', async () => {
    const slowA = deferredResponse();
    // Household A's read is held; household B's answers at once, so the switch is the only thing that orders them.
    const fake = installFakeServer({
      [listKey]: () => slowA.pending,
      [`GET /api/v1/households/${OTHER_HOUSEHOLD}/subjects`]: json(200, { items: [subject('b-1', 'Household B')], nextCursor: null }),
    });
    const onSignedOut = vi.fn();
    const { result, rerender } = renderHook(({ householdId }) => useSubjectList(USER, householdId, onSignedOut), {
      initialProps: { householdId: HOUSEHOLD_ID }, ...withClient,
    });
    await waitFor(() => expect(readsOf(fake.requests)).toHaveLength(1));

    rerender({ householdId: OTHER_HOUSEHOLD });
    await waitFor(() => expect(result.current.list).toEqual({ kind: 'ready', items: [subject('b-1', 'Household B')], nextCursor: null }));

    await act(async () => { slowA.release(json(200, { items: [subject('a-1', 'Household A')], nextCursor: null })); await slowA.pending; });
    expect(result.current.list).toEqual({ kind: 'ready', items: [subject('b-1', 'Household B')], nextCursor: null });
    expect(readsOf(fake.requests)[0]!.signal.aborted).toBe(true);
  });

  it('an archived-filter switch cancels the read of the previous filter, so its late page never lands', async () => {
    const lateActive = deferredResponse();
    const fake = installFakeServer({
      [listKey]: (req) => req.query.get('archived') === 'true'
        ? json(200, { items: [subject('arch', 'Archived one', true)], nextCursor: null })
        : lateActive.pending,
    });
    const onSignedOut = vi.fn();
    const { result } = renderHook(() => useSubjectList(USER, HOUSEHOLD_ID, onSignedOut), withClient);
    await waitFor(() => expect(readsOf(fake.requests)).toHaveLength(1));

    act(() => { result.current.setShowArchived(true); });
    await waitFor(() => expect(result.current.list).toEqual({ kind: 'ready', items: [subject('arch', 'Archived one', true)], nextCursor: null }));

    await act(async () => { lateActive.release(json(200, { items: [subject('a-1', 'Active one')], nextCursor: null })); await lateActive.pending; });
    expect(result.current.list).toEqual({ kind: 'ready', items: [subject('arch', 'Archived one', true)], nextCursor: null });
    expect(readsOf(fake.requests)[0]!.signal.aborted).toBe(true);
  });
});
