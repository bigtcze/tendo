import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { Heading, ScreenTransitionContext } from './Heading';

const actGlobal = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previousAct = actGlobal.IS_REACT_ACT_ENVIRONMENT;

afterEach(() => {
  actGlobal.IS_REACT_ACT_ENVIRONMENT = previousAct;
  document.body.replaceChildren();
});

async function activeElementWhenHeadingAppears(transitioned: boolean) {
  // Outside act(), like a real browser: React defers passive effects past the commit, and the
  // MutationObserver records focus at the moment the heading is inserted, before those effects run.
  actGlobal.IS_REACT_ACT_ENVIRONMENT = false;
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const seen = new Promise<{ heading: Element; active: Element | null }>((resolve) => {
    const observer = new MutationObserver(() => {
      const heading = container.querySelector('h1');
      if (!heading) return;
      observer.disconnect();
      resolve({ heading, active: document.activeElement });
    });
    observer.observe(container, { childList: true, subtree: true });
  });
  root.render(
    <ScreenTransitionContext value={{ current: transitioned }}>
      <Heading>Screen</Heading>
    </ScreenTransitionContext>,
  );
  const result = await seen;
  root.unmount();
  return result;
}

it('after a screen transition the heading already has focus when it appears in the DOM', async () => {
  const { heading, active } = await activeElementWhenHeadingAppears(true);
  expect(active).toBe(heading);
});

// A Back or Forward move between entries of one screen changes the transitions object while the heading stays mounted.
// The heading must keep the focus the user has since moved elsewhere, not take it again.
it('does not refocus a mounted heading when the transitions object changes identity', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const { act } = await import('react');
  actGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  const screen = (transitioned: { current: boolean }) => (
    <ScreenTransitionContext value={transitioned}>
      <Heading>All items</Heading>
      <button type="button">Other control</button>
    </ScreenTransitionContext>
  );
  await act(async () => root.render(screen({ current: true })));
  const button = container.querySelector('button')!;
  act(() => button.focus());
  await act(async () => root.render(screen({ current: true })));
  expect(button).toHaveFocus();
  await act(async () => root.unmount());
});

it('on the first screen the heading appears without taking focus', async () => {
  const { active } = await activeElementWhenHeadingAppears(false);
  expect(active).toBe(document.body);
});

it('names the document after the current heading and resets the title when the heading goes', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const { act } = await import('react');
  actGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  document.title = 'Tendo';
  await act(async () => root.render(<Heading>All items</Heading>));
  expect(document.title).toBe('All items — Tendo');
  await act(async () => root.render(<Heading>Renew passport soon</Heading>));
  expect(document.title).toBe('Renew passport soon — Tendo');
  await act(async () => root.render(<p>Loading…</p>));
  expect(document.title).toBe('Tendo');
  await act(async () => root.unmount());
});
