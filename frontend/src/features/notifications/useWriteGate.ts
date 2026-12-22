import { useCallback, useMemo, useRef, useState } from 'react';

/**
 * One write at a time for the whole Email notifications section. A preferences save and an address request both change
 * the stored settings and bump their version, so a second write started meanwhile could put older settings back or
 * cause a needless 412. `begin` refuses while another write holds the gate. `action` names the request that holds it,
 * so only that control shows a busy label; `busy` is what every control checks.
 */
export type WriteAction = 'save' | 'send' | 'confirm' | 'test';
export type WriteGate = {
  begin: (action: WriteAction) => boolean;
  end: () => void;
  busy: boolean;
  action: WriteAction | null;
};

export function useWriteGate(): WriteGate {
  const heldRef = useRef(false);
  const [action, setAction] = useState<WriteAction | null>(null);
  const begin = useCallback((next: WriteAction) => {
    if (heldRef.current) return false;
    heldRef.current = true;
    setAction(next);
    return true;
  }, []);
  const end = useCallback(() => {
    heldRef.current = false;
    setAction(null);
  }, []);
  return useMemo(() => ({ begin, end, busy: action !== null, action }), [begin, end, action]);
}
