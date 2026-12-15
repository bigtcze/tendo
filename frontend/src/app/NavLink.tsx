import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from 'react';

/**
 * A real link (so it can be opened in a new tab) whose plain click is handled in the app: the caller's `onNavigate`
 * performs the move through the router, so the link itself never navigates a second time. While `disabled` it stays a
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
} & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href' | 'onClick' | 'onAuxClick' | 'children' | 'className'>) {
  function onClick(event: MouseEvent<HTMLAnchorElement>) {
    if (disabled) {
      event.preventDefault();
      return;
    }
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate();
  }
  function onAuxClick(event: MouseEvent<HTMLAnchorElement>) {
    if (disabled) event.preventDefault();
  }
  return (
    <a {...anchorProps} href={href} aria-disabled={disabled || undefined} onClick={onClick} onAuxClick={onAuxClick}
      className={className}>
      {children}
    </a>
  );
}
