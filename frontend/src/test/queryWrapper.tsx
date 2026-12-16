import { render } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { SignedInQueryProvider } from '../lib/queryClient';

/** Renders a hook under the signed-in query client, as every screen does. Pass as `renderHook`'s options. */
export const withClient = {
  wrapper: ({ children }: { children: ReactNode }) => createElement(SignedInQueryProvider, null, children),
};

/**
 * Mounts a hook under a provider that stays mounted, so unmounting the hook alone is what has to cancel its reads.
 * `renderHook`'s unmount also unmounts the provider, whose cleanup clears the client, which would hide a missing cancel.
 */
export function renderHookInProvider<R>(use: () => R) {
  const latest: { value?: R } = {};
  const Probe = () => { latest.value = use(); return null; };
  const host = (mounted: boolean) => createElement(SignedInQueryProvider, null, mounted ? createElement(Probe) : null);
  const view = render(host(true));
  return {
    result: { get current(): R { return latest.value as R; } },
    unmount: () => { view.rerender(host(false)); },
  };
}
