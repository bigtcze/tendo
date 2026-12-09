import { render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { describe, expect, it } from 'vitest';

// A response that arrives after Testing Library's 1 s default must still be awaited. Otherwise a correct screen fails
// on a host that is merely slow (#625: ItemsScreen's batched subject labels took ~1.75 s with a 1/7 CPU share).
function LateText({ afterMs }: { afterMs: number }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), afterMs);
    return () => clearTimeout(timer);
  }, [afterMs]);
  return <p>{ready ? 'Answered late' : 'Waiting'}</p>;
}

describe('shared async wait budget', () => {
  it('waits for content that appears after more than one second', async () => {
    render(<LateText afterMs={1500} />);
    expect(await screen.findByText('Answered late')).toBeInTheDocument();
  });
});
