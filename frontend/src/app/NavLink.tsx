import type { MouseEvent, ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router';

/**
 * A router link whose plain click is handled in the app: the caller's `onNavigate` performs the move through the
 * router. `Link` skips its own navigation once the click is default-prevented, so the move happens once. Modifier
 * and non-primary clicks are left to the browser (a new tab or window), as for any link. While `disabled` it stays a
 * link for assistive technology but is `aria-disabled`, and every click, including a middle click that would open a
 * new tab, is cancelled.
 */
export function NavLink({
  href,
  onNavigate,
  disabled = false,
  className,
  children,
  ...anchorProps
}: {
  href: string;
  onNavigate: () => void;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
} & Omit<LinkProps, 'to' | 'onClick' | 'onAuxClick' | 'children' | 'className' | 'reloadDocument'>) {
  function onClick(event: MouseEvent<HTMLAnchorElement>) {
    if (disabled) {
      event.preventDefault();
      return;
    }
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate();
  }
  function onAuxClick(event: MouseEvent<HTMLAnchorElement>) {
    if (disabled) event.preventDefault();
  }
  return (
    <Link {...anchorProps} to={href} aria-disabled={disabled || undefined} onClick={onClick} onAuxClick={onAuxClick}
      className={className}>
      {children}
    </Link>
  );
}
