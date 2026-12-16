import { act } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderHookInProvider } from '../test/queryWrapper';
import { answerUnlessCancelled, useScopedReads } from './useScopedReads';

describe('useScopedReads cancel', () => {
  it('cancelling a part leaves a sibling scope under the same parent key running', async () => {
    // The outer scope is a prefix of the sibling's key, as the households list is of an account's household accounts.
    const { result } = renderHookInProvider(() => ({
      outer: useScopedReads(['account', 'u']),
      sibling: useScopedReads(['account', 'u', 'household', 'h']),
    }));
    let releaseSibling!: (value: string) => void;
    let siblingSignal!: AbortSignal;
    const siblingRead = result.current.sibling.read('list', (signal) => {
      siblingSignal = signal;
      return new Promise<string>((resolve) => { releaseSibling = resolve; });
    });
    const ownRead = result.current.outer.read('list', () => new Promise<string>(() => {}));

    // The outer scope's own read is cancelled: the control proves the cancel reaches a read under this part.
    act(() => { void result.current.outer.cancel('list'); });
    await expect(answerUnlessCancelled(ownRead)).resolves.toBeUndefined();

    expect(siblingSignal.aborted, 'the sibling read is not aborted by the outer cancel').toBe(false);
    releaseSibling('sibling answer');
    await expect(answerUnlessCancelled(siblingRead)).resolves.toBe('sibling answer');
  });
});
