import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router';
import { NavLink } from './NavLink';

/** A middle click is an `auxclick` (`fireEvent` has no helper for it); cancelable, so a prevented result is visible. */
function middleClick(element: Element) {
  return element.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
}

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>;
}

function renderLink(props: Partial<Parameters<typeof NavLink>[0]> = {}) {
  const onNavigate = vi.fn();
  render(
    <MemoryRouter initialEntries={['/']}>
      <NavLink href="/people" onNavigate={onNavigate} {...props}>People</NavLink>
      <Where />
    </MemoryRouter>,
  );
  return { onNavigate, link: screen.getByRole('link', { name: 'People' }) };
}

describe('NavLink', () => {
  it('a plain click calls onNavigate once and the router does not move by itself', () => {
    const { onNavigate, link } = renderLink();
    const notPrevented = fireEvent.click(link, { button: 0 });
    expect(notPrevented).toBe(false);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    // The caller's onNavigate performs the move; Link adds none of its own, so the location is still the start.
    expect(screen.getByTestId('where')).toHaveTextContent('/');
  });

  it.each([
    ['a modifier click', { metaKey: true }],
    ['a ctrl click', { ctrlKey: true }],
    ['a shift click', { shiftKey: true }],
    ['an alt click', { altKey: true }],
  ])('%s is left to the browser and does not navigate in the app', (_, modifiers) => {
    const { onNavigate, link } = renderLink();
    expect(fireEvent.click(link, { button: 0, ...modifiers })).toBe(true);
    expect(onNavigate).not.toHaveBeenCalled();
    expect(screen.getByTestId('where')).toHaveTextContent('/');
  });

  it('a middle click is left to the browser and does not navigate in the app', () => {
    const { onNavigate, link } = renderLink();
    expect(middleClick(link)).toBe(true);
    expect(fireEvent.click(link, { button: 1 })).toBe(true);
    expect(onNavigate).not.toHaveBeenCalled();
    expect(screen.getByTestId('where')).toHaveTextContent('/');
  });

  it('a disabled link is aria-disabled and cancels plain and middle clicks without navigating', () => {
    const { onNavigate, link } = renderLink({ disabled: true });
    expect(link).toHaveAttribute('aria-disabled', 'true');
    expect(fireEvent.click(link, { button: 0 })).toBe(false);
    expect(middleClick(link)).toBe(false);
    expect(onNavigate).not.toHaveBeenCalled();
    expect(screen.getByTestId('where')).toHaveTextContent('/');
  });
});
